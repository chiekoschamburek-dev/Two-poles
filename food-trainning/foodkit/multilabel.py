"""A 臂：多标签分类（一张图 → 有哪些食材）。

与 B 臂（检测）用同一份数据、同一套「存在性」指标比较，见 `foodkit/presence.py`。
"""

from __future__ import annotations

import json
import math
import time
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.utils.data import Dataset
from torchvision import transforms
from torchvision.models import EfficientNet_B0_Weights, efficientnet_b0
from torchvision.transforms import InterpolationMode

from .config import IMAGENET_MEAN, IMAGENET_STD
from .data import load_image, make_loader
from .presence import multi_hot


UNKNOWN_CLASS_ID = 104  # 第 104 类：未收录菜品（训练时用 Food-101 里不在 103 类内的菜喂出来）


def load_class_ids(data_dir: Path, include_unknown: bool = False) -> list[int]:
    """FoodSeg103 的类别 id（排除 0=background），按数值升序，作为两臂共同的列顺序。

    `include_unknown=True` 时追加第 104 类「未收录菜品」——它只用于开集判断，
    不参与食材存在性指标（评测时按已知列切片）。
    """
    meta = json.loads((Path(data_dir) / "meta.json").read_text(encoding="utf-8"))
    ids = sorted(int(key) for key in meta["id2label"] if int(key) != 0)
    return ids + [UNKNOWN_CLASS_ID] if include_unknown else ids


def load_class_names(data_dir: Path, include_unknown: bool = False) -> dict[int, str]:
    meta = json.loads((Path(data_dir) / "meta.json").read_text(encoding="utf-8"))
    names = {int(key): value for key, value in meta["id2label"].items()}
    if include_unknown:
        names[UNKNOWN_CLASS_ID] = "未收录菜品"
    return names


class MultiLabelDataset(Dataset):
    """图片 → 多热标签。`extra_splits` 用来挂合成样本（tools/make_synth.py 的产出）。"""

    def __init__(self, data_dir: Path, split: str, class_ids: list[int], transform=None,
                 extra_splits: tuple[Path, ...] = ()) -> None:
        self.root = Path(data_dir) / split
        sources = [self.root, *(Path(path) for path in extra_splits)]
        paths: list[Path] = []
        identifiers: list[str] = []
        labels_all: list[list[int]] = []
        for source in sources:
            labels_path = source / "labels.json"
            if not labels_path.is_file():
                raise FileNotFoundError(f"缺少 {labels_path}；先运行 tools/fetch_foodseg103.py")
            labels: dict[str, list[int]] = json.loads(labels_path.read_text(encoding="utf-8"))
            # 原始 split 的 id 是数字，合成样本是 synth_ 前缀字符串，两种都要能稳定排序
            order = sorted(labels, key=lambda value: (0, int(value)) if value.isdigit() else (1, value))
            for identifier in order:
                paths.append(source / "images" / f"{identifier}.jpg")
                identifiers.append(identifier)
                labels_all.append(labels[identifier])
        self.identifiers = identifiers
        self.paths = paths
        self.targets = torch.from_numpy(multi_hot(labels_all, class_ids))
        self.transform = transform
        self.extra_splits = tuple(str(path) for path in extra_splits)

    def __len__(self) -> int:
        return len(self.paths)

    def __getitem__(self, index: int):
        image = load_image(self.paths[index])
        if self.transform is not None:
            image = self.transform(image)
        return image, self.targets[index]


def build_transforms(size: int = 256):
    train_transform = transforms.Compose([
        transforms.RandomResizedCrop(size, scale=(0.65, 1.0), ratio=(0.8, 1.25),
                                     interpolation=InterpolationMode.BILINEAR),
        transforms.RandomHorizontalFlip(0.5),
        transforms.ToTensor(),
        transforms.Normalize(IMAGENET_MEAN, IMAGENET_STD),
    ])
    eval_transform = transforms.Compose([
        transforms.Resize(size, interpolation=InterpolationMode.BICUBIC),
        transforms.CenterCrop(size),
        transforms.ToTensor(),
        transforms.Normalize(IMAGENET_MEAN, IMAGENET_STD),
    ])
    return train_transform, eval_transform


def build_model(class_count: int, pretrained: bool = True) -> nn.Module:
    model = efficientnet_b0(weights=EfficientNet_B0_Weights.IMAGENET1K_V1 if pretrained else None)
    in_features = model.classifier[1].in_features
    model.classifier[1] = nn.Linear(in_features, class_count)
    return model


def _config_dict(config: "MultiLabelConfig") -> dict:
    """把配置转成可安全反序列化的字典：Path 等对象统一转字符串。

    否则 torch.load(weights_only=True) 会拒绝加载（WindowsPath 不在白名单里）。
    """
    payload = {}
    for key, value in config.__dict__.items():
        if isinstance(value, Path):
            payload[key] = str(value)
        elif isinstance(value, (dict, list, tuple, str, int, float, bool)) or value is None:
            payload[key] = value
        else:
            payload[key] = str(value)
    return payload


@dataclass
class MultiLabelConfig:
    epochs: int = 15
    batch_size: int = 32
    size: int = 256
    lr_backbone: float = 3e-4
    lr_head: float = 1e-3
    weight_decay: float = 0.01
    warmup_epochs: int = 1
    workers: int = 6  # 线程并行载入；实测 6 个能把 256px 多标签训练喂满
    seed: int = 42
    pos_weight_cap: float = 20.0
    balanced: bool = False          # 类别平衡采样（按各类出现频率的 -1/2 次方加权）
    synth_dir: Path | None = None   # tools/make_synth.py 的产出目录，会并入训练集
    unknown_dir: Path | None = None  # tools/make_unknown_pool.py 的训练池，标签恒为 [104]
    extra: dict = field(default_factory=dict)


def _split_parameters(model: nn.Module):
    head = list(model.classifier.parameters())
    head_ids = {id(parameter) for parameter in head}
    backbone = [p for p in model.parameters() if id(p) not in head_ids]
    return backbone, head


@torch.inference_mode()
def score(model: nn.Module, loader, device: torch.device) -> tuple[np.ndarray, np.ndarray]:
    model.eval()
    use_amp = device.type == "cuda"
    scores: list[np.ndarray] = []
    targets: list[np.ndarray] = []
    for images, labels in loader:
        images = images.to(device, non_blocking=True)
        with torch.autocast(device_type=device.type, dtype=torch.float16, enabled=use_amp):
            logits = model(images)
        scores.append(torch.sigmoid(logits.float()).cpu().numpy())
        targets.append(labels.numpy())
    return np.concatenate(scores), np.concatenate(targets)


def train(data_dir: Path, run_dir: Path, config: MultiLabelConfig, device: torch.device,
          log=print, resume: bool = False) -> dict:
    data_dir, run_dir = Path(data_dir), Path(run_dir)
    run_dir.mkdir(parents=True, exist_ok=True)
    include_unknown = config.unknown_dir is not None
    class_ids = load_class_ids(data_dir, include_unknown=include_unknown)
    known_count = len(class_ids) - (1 if include_unknown else 0)
    train_transform, eval_transform = build_transforms(config.size)

    extra_splits: list[Path] = []
    if config.synth_dir:
        extra_splits.append(Path(config.synth_dir))
    if config.unknown_dir:
        extra_splits.append(Path(config.unknown_dir))
    train_set = MultiLabelDataset(data_dir, "train", class_ids, train_transform,
                                  extra_splits=tuple(extra_splits))
    val_set = MultiLabelDataset(data_dir, "val", class_ids, eval_transform)
    test_set = MultiLabelDataset(data_dir, "test", class_ids, eval_transform)

    sampler = None
    if config.balanced:
        frequency = train_set.targets.sum(dim=0).clamp_min(1.0)
        inverse = (1.0 / frequency).sqrt()
        weights = (train_set.targets * inverse).sum(dim=1).clamp_min(1e-9)
        probabilities = weights / weights.sum()

        def sampler(total: int) -> list[int]:  # noqa: F811 - 有意覆盖成可调用对象
            return torch.multinomial(probabilities, total, replacement=True).tolist()

    train_loader = make_loader(train_set, config.batch_size, config.workers, device,
                               shuffle=True, sampler=sampler)
    val_loader = make_loader(val_set, config.batch_size, config.workers, device)
    test_loader = make_loader(test_set, config.batch_size, config.workers, device)

    positives = train_set.targets.sum(dim=0).clamp_min(1.0)
    negatives = len(train_set) - positives
    pos_weight = (negatives / positives).clamp(1.0, config.pos_weight_cap).to(device)
    source_note = f"（含额外 {len(train_set) - len(MultiLabelDataset(data_dir, 'train', class_ids))} 张）" \
        if extra_splits else ""
    log(f"A 臂｜train {len(train_set)}{source_note} / val {len(val_set)} / test {len(test_set)} | "
        f"{len(class_ids)} 类{'（含未收录）' if include_unknown else ''} | "
        f"每图平均 {float(train_set.targets[:, :known_count].sum() / len(train_set)):.2f} 类 | "
        f"pos_weight 中位数 {float(pos_weight.median()):.1f} | "
        f"平衡采样 {'开' if config.balanced else '关'} | 输入 {config.size}px")

    model = build_model(len(class_ids)).to(device)
    backbone, head = _split_parameters(model)
    optimizer = torch.optim.AdamW([
        {"params": backbone, "lr": config.lr_backbone},
        {"params": head, "lr": config.lr_head},
    ], weight_decay=config.weight_decay)

    def lr_lambda(epoch_index: int) -> float:
        if config.warmup_epochs and epoch_index < config.warmup_epochs:
            return (epoch_index + 1) / config.warmup_epochs
        remaining = max(1, config.epochs - config.warmup_epochs)
        progress = min(1.0, max(0.0, (epoch_index - config.warmup_epochs) / remaining))
        return 0.5 * (1.0 + math.cos(math.pi * progress))

    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda)
    scaler = torch.amp.GradScaler("cuda", enabled=device.type == "cuda")
    loss_function = nn.BCEWithLogitsLoss(pos_weight=pos_weight)

    best_map, history = -1.0, []
    best_path, last_path = run_dir / "best.pt", run_dir / "last.pt"
    start_epoch = 0
    if resume and last_path.is_file():
        state = torch.load(last_path, map_location="cpu", weights_only=True)
        model.load_state_dict(state["model"])
        optimizer.load_state_dict(state["optimizer"])
        scheduler.load_state_dict(state["scheduler"])
        if device.type == "cuda" and state.get("scaler"):
            scaler.load_state_dict(state["scaler"])
        start_epoch = int(state.get("epoch", 0))
        history = list(state.get("history", []))
        best_map = max((row["val_map"] for row in history), default=-1.0)
        log(f"续训：从第 {start_epoch + 1} 轮开始")

    for epoch in range(start_epoch, config.epochs):
        torch.manual_seed(config.seed + epoch)
        model.train()
        started = time.time()
        running, seen = 0.0, 0
        for images, labels in train_loader:
            images = images.to(device, non_blocking=True)
            labels = labels.to(device, non_blocking=True)
            optimizer.zero_grad(set_to_none=True)
            with torch.autocast(device_type=device.type, dtype=torch.float16, enabled=device.type == "cuda"):
                loss = loss_function(model(images), labels)
            scaler.scale(loss).backward()
            scaler.step(optimizer)
            scaler.update()
            running += float(loss.detach()) * images.size(0)
            seen += images.size(0)
        scheduler.step()

        val_scores, val_targets = score(model, val_loader, device)
        from .presence import average_precision_per_class, f1_at_threshold, mean_average_precision, tune_threshold

        # 食材存在性指标只算已知列；第 104 列（未收录）另有开集评测
        known_scores, known_targets = val_scores[:, :known_count], val_targets[:, :known_count]
        val_map = mean_average_precision(average_precision_per_class(known_scores, known_targets,
                                                                     class_ids[:known_count]))
        threshold, _ = tune_threshold(known_scores, known_targets)
        val_at = f1_at_threshold(known_scores, known_targets, threshold)
        row = {
            "epoch": epoch + 1,
            "train_loss": running / max(1, seen),
            "seconds": round(time.time() - started, 1),
            "val_map": val_map,
            "val_macro_f1": val_at["macro_f1"],
            "val_threshold": threshold,
        }
        history.append(row)
        log(json.dumps(row, ensure_ascii=False))
        payload = {"model": model.state_dict(), "class_ids": class_ids, "config": _config_dict(config),
                   "epoch": epoch + 1, "history": history, "kind": "multilabel"}
        torch.save({**payload, "optimizer": optimizer.state_dict(),
                    "scheduler": scheduler.state_dict(), "scaler": scaler.state_dict()}, run_dir / "last.pt")
        if val_map > best_map:
            best_map = val_map
            torch.save(payload, best_path)
        (run_dir / "history.json").write_text(json.dumps(history, ensure_ascii=False, indent=2), encoding="utf-8")

    # 用验证集 mAP 选出的最佳权重出最终分数（而不是最后一轮的权重）
    if best_path.is_file():
        state = torch.load(best_path, map_location="cpu", weights_only=True)
        model.load_state_dict(state["model"])
        log(f"使用最佳权重（第 {state['epoch']} 轮，val mAP {best_map:.4f}）")
    val_scores, val_targets = score(model, val_loader, device)
    test_scores, test_targets = score(model, test_loader, device)
    np.savez_compressed(run_dir / "scores.npz", val_scores=val_scores, val_targets=val_targets,
                        test_scores=test_scores, test_targets=test_targets)
    log(f"A 臂训练结束：最佳 val mAP {best_map:.4f}")
    return {"history": history, "best_val_map": best_map, "class_ids": class_ids}