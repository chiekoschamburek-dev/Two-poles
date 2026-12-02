"""Train the six-class coarse local patch head from FoodSeg103 masks.

把 FoodSeg103 的 103 个细类合并成：other / meat / vegetable / staple / fruit / drink。
训练时冻结 DINOv2，只训练每个 patch 共享的小分类头。

用法（在 food-trainning 目录）：
    python -m tools.train_localized_coarse
    python -m tools.train_localized_coarse --epochs 9 --max-per-class 240
"""

from __future__ import annotations

import argparse
import json
import random
from pathlib import Path

import numpy as np
import torch
from PIL import Image, ImageOps
from torch.nn import functional as F
from torchvision.transforms import functional as TF

from foodkit.coarse_ingredients import COARSE_LABELS, CoarsePatchHead, coarse_of_class
from foodkit.dinov2_head import DINOV2_MEAN, DINOV2_STD, letterbox, load_backbone
from foodkit.localized_ingredients import INPUT_SIZE, PATCH_SIZE, patch_features

BACKGROUND = 0


def coarse_by_id(data_dir: Path) -> dict[int, int]:
    meta = json.loads((data_dir / "meta.json").read_text(encoding="utf-8"))
    return {
        int(class_id): coarse_of_class(name)
        for class_id, name in meta["id2label"].items()
        if int(class_id) != 0
    }


def sampled_images(folder: Path, mapping: dict[int, int], max_per_class: int) -> list[str]:
    manifest = json.loads((folder / "labels.json").read_text(encoding="utf-8"))
    rng = random.Random(321)
    selected: set[str] = set()
    for class_id in range(1, len(COARSE_LABELS)):
        candidates = [
            key for key, ids in manifest.items()
            if class_id in {mapping.get(int(source), BACKGROUND) for source in ids}
        ]
        selected.update(rng.sample(candidates, min(len(candidates), max_per_class)))
    other = [
        key for key, ids in manifest.items()
        if not ids or BACKGROUND in {mapping.get(int(source), BACKGROUND) for source in ids}
    ]
    selected.update(rng.sample(other, min(len(other), max_per_class)))
    return sorted(selected)


def training_pair(image_path: Path, mask_path: Path, mapping: dict[int, int]) -> tuple[torch.Tensor, torch.Tensor]:
    with Image.open(image_path) as image, Image.open(mask_path) as mask:
        prepared = letterbox(image.convert("RGB"), INPUT_SIZE)
        placed = ImageOps.contain(mask.convert("L"), (INPUT_SIZE, INPUT_SIZE), Image.Resampling.NEAREST)
    labels = Image.new("L", (INPUT_SIZE, INPUT_SIZE), BACKGROUND)
    labels.paste(placed, ((INPUT_SIZE - placed.width) // 2, (INPUT_SIZE - placed.height) // 2))
    source = np.asarray(labels)
    target = np.zeros_like(source)
    for source_id, coarse_id in mapping.items():
        target[source == source_id] = coarse_id
    distribution = F.one_hot(torch.from_numpy(target).long(), num_classes=len(COARSE_LABELS)).permute(2, 0, 1).float()
    tensor = TF.normalize(TF.to_tensor(prepared), DINOV2_MEAN, DINOV2_STD)
    return tensor, F.avg_pool2d(distribution, PATCH_SIZE).flatten(1).T


def training_features(folder: Path, mapping: dict[int, int], backbone, device: torch.device,
                      max_per_class: int) -> tuple[torch.Tensor, torch.Tensor]:
    features, labels = [], []
    rng = torch.Generator().manual_seed(1387)
    images = sampled_images(folder, mapping, max_per_class)
    for start in range(0, len(images), 12):
        pairs = [
            training_pair(folder / "images" / f"{key}.jpg", folder / "masks" / f"{key}.png", mapping)
            for key in images[start:start + 12]
        ]
        tensors, areas = zip(*pairs)
        with torch.inference_mode():
            encoded = patch_features(backbone, torch.stack(tensors).to(device)).cpu()
        for tile_features, area in zip(encoded, areas):
            winners = area.argmax(-1)
            for class_id in range(len(COARSE_LABELS)):
                candidates = torch.where((winners == class_id) & (area[:, class_id] >= 0.42))[0]
                limit = 72 if class_id == BACKGROUND else 54
                chosen = candidates[torch.randperm(len(candidates), generator=rng)[:limit]]
                features.append(tile_features[chosen].half())
                labels.append(winners[chosen].byte())
        if (start // 12) % 30 == 29:
            print(f"已编码 {min(start + 12, len(images))}/{len(images)} 张", flush=True)
    return torch.cat(features).to(device), torch.cat(labels).to(device).long()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=Path("data/foodseg103"))
    parser.add_argument("--output", type=Path, default=Path("runs/ing_coarse_localized/best.pt"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--epochs", type=int, default=9)
    parser.add_argument("--max-per-class", type=int, default=240)
    args = parser.parse_args()

    device = torch.device(args.device)
    torch.set_num_threads(4)
    torch.manual_seed(1201)
    mapping = coarse_by_id(args.data)
    backbone = load_backbone(device)
    features, labels = training_features(args.data / "train", mapping, backbone, device, args.max_per_class)
    counts = torch.bincount(labels, minlength=len(COARSE_LABELS)).float()
    print("patch counts:", {name: int(counts[index]) for index, name in enumerate(COARSE_LABELS)}, flush=True)
    if any(counts == 0):
        raise ValueError("训练数据缺少一个或多个粗类")

    weights = (counts.max() / counts).sqrt()
    head = CoarsePatchHead(backbone.num_features).to(device)
    optimizer = torch.optim.AdamW(head.parameters(), lr=0.001, weight_decay=0.02)
    for epoch in range(args.epochs):
        for batch in torch.randperm(len(features), device=device).split(1024):
            optimizer.zero_grad(set_to_none=True)
            loss = F.cross_entropy(head(features[batch].float()), labels[batch], weight=weights, label_smoothing=0.02)
            loss.backward()
            optimizer.step()
        print(f"第 {epoch + 1} 轮 loss={loss.item():.4f}", flush=True)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    torch.save({
        "labels": COARSE_LABELS,
        "input_size": INPUT_SIZE,
        "head": head.cpu().state_dict(),
        "thresholds": {},
        "mapping": mapping,
        "max_per_class": args.max_per_class,
    }, args.output)
    print(f"checkpoint: {args.output}", flush=True)


if __name__ == "__main__":
    main()