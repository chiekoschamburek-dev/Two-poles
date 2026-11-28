"""数据集、切分与数据增强。

两条路线共用同一个 Dataset 接口：
- `Food101Dataset`：读官方 `meta/*.json`，从官方 train 里按类确定性留出验证集。
- `ImageFolder`：自建菜品目录（`train/val/test/<中文类名>/`），中文类名可直用。

注意：`ImageFolder` 用 `os.scandir` + `sorted` 发现类目录，所以类序 = Unicode 码点序，
这个顺序必须原样存进 checkpoint（`classes` 字段），推理时不能重排。
"""

from __future__ import annotations

import json
import random
from collections import defaultdict
from pathlib import Path
from typing import Sequence

import torch
from PIL import Image, ImageOps
from torch.utils.data import DataLoader, Dataset, Subset
from torchvision import transforms
from torchvision.datasets import ImageFolder
from torchvision.transforms import InterpolationMode

from .config import (
    DEFAULT_SEED,
    DEFAULT_VAL_FRACTION,
    FOOD101_DIRNAME,
    IMAGENET_MEAN,
    IMAGENET_STD,
)


def load_image(path: str | Path) -> Image.Image:
    """统一入口：按 EXIF 方向纠正并转 RGB（手机照片必需，否则横竖颠倒/灰度/CMYK 会炸）。"""
    with Image.open(path) as image:
        return ImageOps.exif_transpose(image).convert("RGB")


# --------------------------------------------------------------------------- #
# Food-101
# --------------------------------------------------------------------------- #
class Food101Dataset(Dataset):
    """Food-101 官方切分。`meta/train.json` 与 `meta/test.json` 的键是类名，值是该类图片名列表。

    `images_root` 可以指向预缩放缓存（结构与 `images/` 一致），meta 仍从原始目录读。
    """

    def __init__(self, data_dir: Path, split: str, transform=None, images_root: Path | None = None) -> None:
        if split not in ("train", "test"):
            raise ValueError(f"未知切分：{split}")
        self.root = Path(data_dir) / FOOD101_DIRNAME
        self.images_root = Path(images_root) if images_root is not None else self.root / "images"
        self.split = split
        self.transform = transform
        metadata = self.root / "meta" / f"{split}.json"
        if not metadata.is_file():
            raise FileNotFoundError(
                f"缺少 {metadata}。先运行 `python food.py download` 下载并解压 Food-101。"
            )
        images: dict[str, list[str]] = json.loads(metadata.read_text(encoding="utf-8"))
        self.classes: list[str] = sorted(images)
        self.entries: list[tuple[str, int]] = [
            (f"{name}.jpg", index)
            for index, label in enumerate(self.classes)
            for name in images[label]
        ]
        self.targets: list[int] = [target for _, target in self.entries]

    def __len__(self) -> int:
        return len(self.entries)

    def __getitem__(self, index: int):
        relative, target = self.entries[index]
        image = load_image(self.images_root / relative)
        if self.transform is not None:
            image = self.transform(image)
        return image, target

    def describe(self) -> str:
        return f"Food-101[{self.split}] {len(self.classes)} 类 / {len(self.entries)} 张"


def stratified_holdout(targets: Sequence[int], classes: Sequence[str],
                       val_fraction: float = DEFAULT_VAL_FRACTION) -> tuple[list[int], list[int]]:
    """按类确定性留出验证集。

    随机数种子只由类名决定，不含全局 seed —— 这样换 `--seed` 做对比实验时，
    验证集始终是同一批图，指标才可比。每个类至少留 1 张给训练集。
    """
    by_class: dict[int, list[int]] = defaultdict(list)
    for index, target in enumerate(targets):
        by_class[target].append(index)

    train_indices: list[int] = []
    val_indices: list[int] = []
    for target in sorted(by_class):
        indices = by_class[target]
        rng = random.Random(f"holdout-v1:{classes[target]}")
        order = list(indices)
        rng.shuffle(order)
        count = max(1, round(len(order) * val_fraction))
        count = min(count, len(order) - 1) if len(order) > 1 else 0
        val_indices.extend(order[:count])
        train_indices.extend(order[count:])
    return sorted(train_indices), sorted(val_indices)


def boost_indices(indices: Sequence[int], targets: Sequence[int], max_per_class: int | None) -> list[int]:
    """按类截断（冒烟测试用）：每类最多取 max_per_class 张。"""
    if not max_per_class:
        return list(indices)
    counts: dict[int, int] = defaultdict(int)
    selected: list[int] = []
    for index in indices:
        target = targets[index]
        if counts[target] >= max_per_class:
            continue
        counts[target] += 1
        selected.append(index)
    return selected


# --------------------------------------------------------------------------- #
# 数据增强
# --------------------------------------------------------------------------- #
def build_eval_transform(resolution: int) -> transforms.Compose:
    """与 torchvision 预训练权重自带的预处理等价：短边缩放到 256/224 倍，再中心裁剪。"""
    resize = int(round(resolution * 256 / 224))
    return transforms.Compose([
        transforms.Resize(resize, interpolation=InterpolationMode.BICUBIC),
        transforms.CenterCrop(resolution),
        transforms.ToTensor(),
        transforms.Normalize(IMAGENET_MEAN, IMAGENET_STD),
    ])


def build_tensor_transform() -> transforms.Compose:
    """只做 ToTensor：配合 GPU 增强使用（归一化与裁剪都在 GPU 上完成）。"""
    return transforms.Compose([transforms.ToTensor()])


def build_train_transform(resolution: int, aug: str = "light") -> transforms.Compose:
    """训练增强（CPU 侧）。

    实测（缓存图 256 短边、单线程）：RandomResizedCrop(bicubic) + ColorJitter(含 hue) 合计 6.9 ms/张，
    其中 ColorJitter 一项就占 5.5 ms（hue 要转 HSV）。本机 GPU 能吃 605 img/s、而线程载入受 GIL 限制，
    所以 `light` 档只保留最划算的两项：随机缩放裁剪（bilinear）+ 水平翻转，实测降到 2.7 ms/张。
    需要更强的正则时用 `--aug strong`（小数据集才用，此时载入速度不是瓶颈）。
    装了图像缓存并开启 `--gpu-aug` 时，这条链路会被 `build_tensor_transform()` + `GpuAugment` 取代。
    """
    if aug == "none":
        return build_eval_transform(resolution)
    steps: list = [
        transforms.RandomResizedCrop(
            resolution, scale=(0.65, 1.0), ratio=(0.8, 1.25),
            interpolation=InterpolationMode.BILINEAR if aug == "light" else InterpolationMode.BICUBIC,
        ),
        transforms.RandomHorizontalFlip(0.5),
    ]
    if aug == "strong":
        steps.append(transforms.RandAugment(num_ops=2, magnitude=9))
    elif aug != "light":
        raise ValueError(f"未知增强档位：{aug}（可选 none / light / strong）")
    steps.extend([
        transforms.ToTensor(),
        transforms.Normalize(IMAGENET_MEAN, IMAGENET_STD),
    ])
    if aug == "strong":
        steps.append(transforms.RandomErasing(p=0.25, value="random"))
    return transforms.Compose(steps)


# --------------------------------------------------------------------------- #
# DataLoader
# --------------------------------------------------------------------------- #
class ThreadedLoader:
    """线程并行预取的 batch 迭代器。

    为什么需要它：本机沙箱**禁止创建命名管道**，`torch.utils.data.DataLoader` 的进程 worker
    会在 `multiprocessing.Queue()` 处直接 `PermissionError: [WinError 5]`。
    PIL 解码与 torchvision 的 CPU 变换都会释放 GIL，所以用线程池并行解码同样能吃满 GPU。

    另外它天然不经过 pickle，Windows 上也不必担心 spawn 重导入 main 的问题。
    """

    def __init__(self, dataset, batch_size: int = 64, num_threads: int = 4, shuffle: bool = False,
                 device: torch.device | None = None, drop_last: bool = False,
                 prefetch_batches: int = 2, pin_memory: bool | None = None,
                 sampler=None) -> None:
        if batch_size < 2:
            raise ValueError("batch_size 至少为 2")
        self.dataset = dataset
        self.batch_size = batch_size
        self.num_threads = max(1, num_threads)
        self.shuffle = shuffle
        self.sampler = sampler  # 可调用：sampler(总数) -> 索引列表；用于类别平衡采样
        self.drop_last = drop_last
        # 实测：每批重新分配锁页内存（cudaHostAlloc）非常慢，会把载入吞吐从 ~300 拖到 ~190 img/s，
        # 所以默认不开；显式传 pin_memory=True 才启用。
        self.pin_memory = (device is not None and device.type == "cuda") if pin_memory is None else pin_memory
        self.prefetch_batches = max(1, prefetch_batches)

    def __len__(self) -> int:
        total = len(self.dataset)
        batches = total // self.batch_size
        if not self.drop_last and total % self.batch_size:
            batches += 1
        return batches

    def _fetched(self, index: int):
        return self.dataset[index]

    def __iter__(self):
        import queue
        import threading
        from concurrent.futures import ThreadPoolExecutor

        total = len(self.dataset)
        if total == 0:
            return
        if self.sampler is not None:
            order = [int(index) for index in self.sampler(total)]
        elif self.shuffle:
            order = torch.randperm(total).tolist()
        else:
            order = list(range(total))
        chunks = [order[start:start + self.batch_size] for start in range(0, total, self.batch_size)]
        if self.drop_last and chunks and len(chunks[-1]) < self.batch_size:
            chunks.pop()

        channel: queue.Queue = queue.Queue(maxsize=self.prefetch_batches)
        failures: list[BaseException] = []

        def produce() -> None:
            try:
                with ThreadPoolExecutor(max_workers=self.num_threads) as pool:
                    for chunk in chunks:
                        pairs = list(pool.map(self._fetched, chunk))
                        images = torch.stack([pair[0] for pair in pairs])
                        labels = pairs[0][1]
                        if isinstance(labels, torch.Tensor):
                            # 多标签任务返回的是向量标签，要 stack 而不是 tensor(list)
                            labels = torch.stack([pair[1] for pair in pairs])
                        else:
                            labels = torch.tensor([pair[1] for pair in pairs], dtype=torch.long)
                        if self.pin_memory:
                            images = images.pin_memory()
                        channel.put((images, labels))
            except BaseException as error:  # noqa: BLE001 - 传回主线程再抛
                failures.append(error)
            finally:
                channel.put(None)

        worker = threading.Thread(target=produce, name="threaded-loader", daemon=True)
        worker.start()
        try:
            while True:
                item = channel.get()
                if item is None:
                    break
                yield item
        finally:
            worker.join(timeout=5)
        if failures:
            raise failures[0]


_PROCESS_LOADER_SUPPORTED: bool | None = None


def process_loader_supported() -> bool:
    """探测当前环境能否创建 multiprocessing 管道（沙箱里会失败）。结果缓存一次。"""
    global _PROCESS_LOADER_SUPPORTED
    if _PROCESS_LOADER_SUPPORTED is None:
        try:
            import multiprocessing as mp

            context = mp.get_context("spawn")
            probe = context.Queue(1)
            probe.close()
            probe.join_thread()
            _PROCESS_LOADER_SUPPORTED = True
        except Exception:  # noqa: BLE001 - 权限/资源限制都按"不支持"处理
            _PROCESS_LOADER_SUPPORTED = False
    return _PROCESS_LOADER_SUPPORTED


def resolve_loader_mode(mode: str, workers: int) -> str:
    if mode not in ("auto", "threads", "process"):
        raise ValueError(f"未知 loader 模式：{mode}")
    if workers <= 0 or mode == "threads":
        return "threads"
    if mode == "process":
        if not process_loader_supported():
            raise SystemExit(
                "当前环境不允许进程 worker（沙箱禁止命名管道，会报 WinError 5）。\n"
                "  去掉 --loader process 即可自动改用线程并行预取。"
            )
        return "process"
    return "process" if process_loader_supported() else "threads"


def describe_loader(mode: str, workers: int) -> str:
    if mode == "threads":
        return f"threads×{max(1, workers)}" + ("（进程 worker 不可用，已自动回退）" if workers > 0 else "")
    return f"process×{workers}"


def make_loader(dataset: Dataset, batch_size: int, workers: int, device: torch.device,
                shuffle: bool = False, drop_last: bool = False, mode: str = "auto", sampler=None):
    if batch_size < 2:
        raise ValueError("batch_size 至少为 2")
    # 训练集长度恰好比 batch_size 多 1 时，末尾会剩 1 张；单张 batch 会让 BatchNorm 报错。
    if shuffle and not drop_last and len(dataset) % batch_size == 1:
        drop_last = True
    resolved = resolve_loader_mode(mode, workers)
    if resolved == "threads":
        # 预取深度取大一点：主线程每步都在抢 GIL，生产者必须提前跑起来才喂得满 GPU。
        return ThreadedLoader(dataset, batch_size=max(2, batch_size), num_threads=max(1, workers),
                              shuffle=shuffle and sampler is None, device=device, drop_last=drop_last,
                              prefetch_batches=6, sampler=sampler)
    if sampler is not None:
        raise SystemExit("进程 worker 模式暂不支持自定义采样器；改用 --loader threads")
    kwargs = dict(
        batch_size=batch_size,
        shuffle=shuffle,
        num_workers=max(0, workers),
        pin_memory=device.type == "cuda",
        drop_last=drop_last,
        persistent_workers=True,
        prefetch_factor=2,  # 单 worker 实测 218 img/s，4 个就够喂满 GPU；再大只多占几百 MB 内存
    )
    return DataLoader(dataset, **kwargs)


# --------------------------------------------------------------------------- #
# 两种模式的总装
# --------------------------------------------------------------------------- #
def open_folder_split(data_dir: Path, split: str, transform) -> ImageFolder:
    path = Path(data_dir) / split
    if not path.is_dir():
        raise FileNotFoundError(f"缺少目录 {path}（自建数据要求 train/val/test 三个子目录）")
    dataset = ImageFolder(str(path), transform=transform, loader=load_image)
    if not dataset.classes:
        raise RuntimeError(f"{path} 下没有类别目录")
    return dataset


def check_class_consistency(splits: dict[str, Sequence[str]]) -> None:
    names = {split: list(classes) for split, classes in splits.items()}
    reference_split, reference = next(iter(names.items()))
    for split, classes in names.items():
        if classes != reference:
            missing = sorted(set(reference) - set(classes))
            extra = sorted(set(classes) - set(reference))
            raise SystemExit(
                f"类名集合不一致：{split} 与 {reference_split} 不同。"
                f"缺失 {missing[:5]}… 多出 {extra[:5]}…"
            )
    if len(reference) < 2:
        raise SystemExit(f"至少需要 2 个类别，当前 {len(reference)} 个")


def build_food101_datasets(data_dir: Path, batch_size: int, workers: int, device: torch.device,
                           resolution: int, aug: str = "light",
                           val_fraction: float = DEFAULT_VAL_FRACTION,
                           max_per_class: int | None = None,
                           seed: int = DEFAULT_SEED, loader_mode: str = "auto",
                           image_cache: Path | None = None, gpu_aug: bool = False):
    """返回 (train_loader, val_loader, test_dataset, classes, summary)。"""
    images_root = Path(image_cache) / "images" if image_cache else None
    train_transform = build_tensor_transform() if gpu_aug else build_train_transform(resolution, aug)
    train_base = Food101Dataset(data_dir, "train", train_transform, images_root=images_root)
    val_base = Food101Dataset(data_dir, "train", build_eval_transform(resolution),
                              images_root=images_root)
    test_base = Food101Dataset(data_dir, "test", build_eval_transform(resolution),
                               images_root=images_root)
    check_class_consistency({"train": train_base.classes, "test": test_base.classes})

    train_indices, val_indices = stratified_holdout(train_base.targets, train_base.classes, val_fraction)
    train_indices = boost_indices(train_indices, train_base.targets, max_per_class)
    val_indices = boost_indices(val_indices, train_base.targets, max_per_class)
    if len(train_indices) < 2 or not val_indices:
        raise SystemExit("训练集至少要有 2 张图，验证集不能为空")

    train_loader = make_loader(Subset(train_base, train_indices), batch_size, workers, device,
                               shuffle=True, mode=loader_mode)
    val_loader = make_loader(Subset(val_base, val_indices), batch_size, workers, device, mode=loader_mode)
    summary = {
        "classes": len(train_base.classes),
        "train": len(train_indices),
        "val": len(val_indices),
        "test": len(test_base),
        "val_fraction": val_fraction,
        "max_per_class": max_per_class,
        "seed_for_split": "按类名确定性留出（与 --seed 无关）",
        "train_transform": "gpu（缓存图 + GPU 增强）" if gpu_aug else f"cpu/{aug}",
    }
    return train_loader, val_loader, test_base, train_base.classes, summary


def build_folder_datasets(data_dir: Path, batch_size: int, workers: int, device: torch.device,
                          resolution: int, aug: str = "light", loader_mode: str = "auto",
                          image_cache: Path | None = None, gpu_aug: bool = False):
    """返回 (train_loader, val_loader, test_dataset, classes, summary)。

    `image_cache` 指向预缩放缓存时，目录结构与 `data_dir` 一致（split/类/文件），
    因此直接把它当根目录用即可，类名与类序不变。
    """
    root = Path(image_cache) if image_cache else Path(data_dir)
    train_transform = build_tensor_transform() if gpu_aug else build_train_transform(resolution, aug)
    train_set = open_folder_split(root, "train", train_transform)
    val_set = open_folder_split(root, "val", build_eval_transform(resolution))
    test_set = open_folder_split(root, "test", build_eval_transform(resolution))
    check_class_consistency({
        "train": train_set.classes,
        "val": val_set.classes,
        "test": test_set.classes,
    })
    if len(train_set) < 2 or not len(val_set):
        raise SystemExit("训练集至少要有 2 张图，验证集不能为空")
    train_loader = make_loader(train_set, batch_size, workers, device, shuffle=True, mode=loader_mode)
    val_loader = make_loader(val_set, batch_size, workers, device, mode=loader_mode)
    summary = {
        "classes": len(train_set.classes),
        "train": len(train_set),
        "val": len(val_set),
        "test": len(test_set),
        "val_fraction": "由目录划分决定",
        "max_per_class": None,
        "seed_for_split": "不适用（目录已指定切分）",
        "train_transform": "gpu（缓存图 + GPU 增强）" if gpu_aug else f"cpu/{aug}",
    }
    return train_loader, val_loader, test_set, train_set.classes, summary


def holdout_split_for_cli(dataset: Dataset, classes: Sequence[str],
                          val_fraction: float = DEFAULT_VAL_FRACTION) -> tuple[list[int], list[int]]:
    """给自检脚本用：任意带 targets 的数据集做确定性留出。"""
    targets = getattr(dataset, "targets", None)
    if targets is None:
        raise TypeError("数据集没有 targets 字段")
    return stratified_holdout(targets, classes, val_fraction)