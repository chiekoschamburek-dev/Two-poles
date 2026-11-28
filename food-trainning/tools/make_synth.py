"""用现有掩码给稀有类「造数据」（Simple Copy-Paste 思路）。

背景：FoodSeg103 的 103 类长尾极严重（11 类 <10 张、42 类 <50 张），而 A 臂 AP 垫底的 5 类全是
个位数样本。重新标注成本高、外部也没有可直接叠加的食材级数据集，但**掩码本身就能当素材**：

    取一个稀有类的实例（按掩码抠出，带羽化边缘）
      → 随机缩放、贴到一张不含该类的背景照片上
      → 标签 = 背景原有类 ∪ {该稀有类}

产出写到 `data/foodseg103/synth/`（images + labels.json），只进训练集，验证/测试集保持干净。
用法：
    python tools/make_synth.py --rare-threshold 60 --copies 100
"""

from __future__ import annotations

import argparse
import json
import random
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from foodkit.config import DEFAULT_DATA  # noqa: E402


def load_split(data_dir: Path, split: str):
    root = data_dir / split
    labels = json.loads((root / "labels.json").read_text(encoding="utf-8"))
    return root, labels


def build_instance_index(root: Path, labels: dict[str, list[int]]) -> dict[int, list[tuple[str, int]]]:
    """类别 → [(图片 id, 该类在掩码里的像素数)]，只保留足够大的实例。"""
    index: dict[int, list[tuple[str, int]]] = defaultdict(list)
    for identifier, classes in labels.items():
        mask_path = root / "masks" / f"{identifier}.png"
        if not mask_path.is_file():
            continue
        mask = np.array(Image.open(mask_path))
        for class_id in classes:
            area = int((mask == class_id).sum())
            if area >= 32 * 32:  # 太小的实例贴上去没有学习价值
                index[int(class_id)].append((identifier, area))
    return index


def cut_patch(image: Image.Image, mask: np.ndarray, class_id: int, padding: int = 4):
    """按掩码抠出实例，返回 (RGBA 贴图, 掩码面积)。"""
    binary = (mask == class_id).astype(np.uint8)
    ys, xs = np.nonzero(binary)
    if len(ys) == 0:
        return None, 0
    y0, y1 = max(0, ys.min() - padding), min(image.height, ys.max() + 1 + padding)
    x0, x1 = max(0, xs.min() - padding), min(image.width, xs.max() + 1 + padding)
    patch = image.crop((x0, y0, x1, y1)).convert("RGBA")
    alpha = Image.fromarray((binary[y0:y1, x0:x1] * 255).astype(np.uint8), mode="L")
    # 羽化边缘，避免"硬边贴纸"成为模型可利用的伪特征
    alpha = alpha.filter(ImageFilter.GaussianBlur(radius=1.6))
    patch.putalpha(alpha)
    return patch, int(binary.sum())


def generate(data_dir: Path, out_dir: Path, rare_threshold: int = 60, copies_per_class: int = 100,
             seed: int = 42, max_scale: float = 0.75) -> dict:
    root, labels = load_split(data_dir, "train")
    index = build_instance_index(root, labels)

    class_counts = {class_id: len(items) for class_id, items in index.items()}
    rare_classes = sorted(class_id for class_id, count in class_counts.items() if count < rare_threshold)
    if not rare_classes:
        return {"generated": 0, "rare_classes": [], "note": "没有低于阈值的类"}

    images_dir = out_dir / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    rng = random.Random(seed)
    identifiers = list(labels)
    synthetic_labels: dict[str, list[int]] = {}
    stats: dict[str, int] = {}

    for class_id in rare_classes:
        donors = index[class_id]
        for copy_index in range(copies_per_class):
            # 背景图：随机取一张"不含这个类"的图
            for _ in range(12):
                background_id = rng.choice(identifiers)
                if class_id not in labels[background_id]:
                    break
            else:
                continue
            donor_id = rng.choice(donors)[0]
            with Image.open(root / "images" / f"{donor_id}.jpg") as donor_image:
                donor_image = donor_image.convert("RGB")
            donor_mask = np.array(Image.open(root / "masks" / f"{donor_id}.png"))
            patch, area = cut_patch(donor_image, donor_mask, class_id)
            if patch is None:
                continue

            with Image.open(root / "images" / f"{background_id}.jpg") as background:
                canvas = background.convert("RGB")

            # 缩放：让贴图的短边最多占画布的 max_scale，且不小于 8% 以免过小
            target = rng.uniform(0.10, max_scale)
            limit = min(canvas.width, canvas.height) * target
            ratio = limit / max(1, min(patch.width, patch.height))
            new_size = (max(8, int(patch.width * ratio)), max(8, int(patch.height * ratio)))
            if new_size[0] >= canvas.width or new_size[1] >= canvas.height:
                new_size = (max(8, canvas.width // 2), max(8, canvas.height // 2))
            patch = patch.resize(new_size, Image.Resampling.BICUBIC)

            x = rng.randint(0, max(0, canvas.width - patch.width))
            y = rng.randint(0, max(0, canvas.height - patch.height))
            canvas.paste(patch, (x, y), patch)

            identifier = f"synth_{class_id:03d}_{copy_index:04d}_{background_id}"
            canvas.save(images_dir / f"{identifier}.jpg", "JPEG", quality=92)
            synthetic_labels[identifier] = sorted(set(labels[background_id]) | {class_id})
        stats[str(class_id)] = copies_per_class

    (out_dir / "labels.json").write_text(json.dumps(synthetic_labels, ensure_ascii=False), encoding="utf-8")
    summary = {
        "generated": len(synthetic_labels),
        "rare_threshold": rare_threshold,
        "copies_per_class": copies_per_class,
        "rare_classes": [
            {"class_id": class_id, "train_images": class_counts[class_id],
             "synthetic": stats.get(str(class_id), 0)}
            for class_id in rare_classes
        ],
    }
    (out_dir / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description="给稀有类合成训练样本")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA / "foodseg103")
    parser.add_argument("--out", type=Path, default=None)
    parser.add_argument("--rare-threshold", type=int, default=60, help="训练图数低于该值的类会被补")
    parser.add_argument("--copies", type=int, default=100, help="每个稀有类合成多少张")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    out_dir = args.out or (args.data / "synth")
    summary = generate(args.data, out_dir, args.rare_threshold, args.copies, args.seed)
    print(json.dumps({k: v for k, v in summary.items() if k != "rare_classes"}, ensure_ascii=False))
    for entry in summary.get("rare_classes", [])[:15]:
        print(f"  类 {entry['class_id']:>3}: 原 {entry['train_images']:>3} 张 → 合成 {entry['synthetic']}")
    if len(summary.get("rare_classes", [])) > 15:
        print(f"  ……共 {len(summary['rare_classes'])} 个稀有类")
    print(f"输出：{out_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())