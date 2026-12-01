"""Train the demonstration's spatial ingredient head from FoodSeg103 masks."""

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

from foodkit.dinov2_head import DINOV2_MEAN, DINOV2_STD, letterbox, load_backbone
from foodkit.localized_ingredients import INPUT_SIZE, LABELS, PATCH_SIZE, IngredientPatchHead, patch_features

LABEL_BY_ID = {73: 1, 24: 2, 70: 3, 77: 4, 80: 4, 66: 5, 46: 6, 47: 7, 48: 8}


def sampled_images(folder: Path) -> list[str]:
    manifest = json.loads((folder / "labels.json").read_text(encoding="utf-8"))
    rng = random.Random(321)
    selected = set()
    for category in range(1, len(LABELS)):
        candidates = [key for key, ids in manifest.items() if category in {LABEL_BY_ID.get(i) for i in ids}]
        selected.update(rng.sample(candidates, min(len(candidates), 240)))
    background = [key for key, ids in manifest.items() if not set(ids).intersection(LABEL_BY_ID)]
    selected.update(rng.sample(background, min(len(background), 240)))
    return sorted(selected)


def training_pair(image_path: Path, mask_path: Path) -> tuple[torch.Tensor, torch.Tensor]:
    with Image.open(image_path) as image, Image.open(mask_path) as mask:
        prepared = letterbox(image.convert("RGB"), INPUT_SIZE)
        placed = ImageOps.contain(mask.convert("L"), (INPUT_SIZE, INPUT_SIZE), Image.Resampling.NEAREST)
    labels = Image.new("L", (INPUT_SIZE, INPUT_SIZE), 0)
    labels.paste(placed, ((INPUT_SIZE - placed.width) // 2, (INPUT_SIZE - placed.height) // 2))
    source = np.asarray(labels)
    target = np.zeros_like(source)
    for source_id, output_id in LABEL_BY_ID.items():
        target[source == source_id] = output_id
    distribution = F.one_hot(torch.from_numpy(target).long(), num_classes=len(LABELS)).permute(2, 0, 1).float()
    tensor = TF.normalize(TF.to_tensor(prepared), DINOV2_MEAN, DINOV2_STD)
    return tensor, F.avg_pool2d(distribution, PATCH_SIZE).flatten(1).T


def training_features(folder: Path, backbone, device: torch.device) -> tuple[torch.Tensor, torch.Tensor]:
    features, labels = [], []
    rng = torch.Generator().manual_seed(1387)
    images = sampled_images(folder)
    for start in range(0, len(images), 12):
        pairs = [training_pair(folder / "images" / f"{key}.jpg", folder / "masks" / f"{key}.png")
                 for key in images[start:start + 12]]
        tensors, areas = zip(*pairs)
        with torch.inference_mode():
            encoded = patch_features(backbone, torch.stack(tensors).to(device)).cpu()
        for tile_features, area in zip(encoded, areas):
            winners = area.argmax(-1)
            for class_id in range(len(LABELS)):
                candidates = torch.where((winners == class_id) & (area[:, class_id] >= 0.42))[0]
                limit = 54 if class_id else 36
                chosen = candidates[torch.randperm(len(candidates), generator=rng)[:limit]]
                features.append(tile_features[chosen].half())
                labels.append(winners[chosen].byte())
        if (start // 12) % 30 == 29:
            print(f"已编码 {min(start + 12, len(images))}/{len(images)} 张", flush=True)
    return torch.cat(features).to(device), torch.cat(labels).to(device).long()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True, help="FoodSeg103 folder with train/images and train/masks")
    parser.add_argument("--output", type=Path, default=Path("runs/ing_dinov2_localized/best.pt"))
    parser.add_argument("--thresholds", type=Path, required=True, help="JSON with separate strong and repeated thresholds per target")
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    args = parser.parse_args()
    device = torch.device(args.device)
    torch.set_num_threads(4)
    torch.manual_seed(1201)
    backbone = load_backbone(device)
    features, labels = training_features(args.data / "train", backbone, device)
    counts = torch.bincount(labels, minlength=len(LABELS)).float()
    if any(counts == 0):
        raise ValueError("训练数据缺少一个或多个局部食材类别")
    weights = (counts.max() / counts).sqrt()
    head = IngredientPatchHead(backbone.num_features).to(device)
    optimizer = torch.optim.AdamW(head.parameters(), lr=0.001, weight_decay=0.02)
    for epoch in range(9):
        for batch in torch.randperm(len(features), device=device).split(1024):
            optimizer.zero_grad(set_to_none=True)
            loss = F.cross_entropy(head(features[batch].float()), labels[batch], weight=weights, label_smoothing=0.02)
            loss.backward()
            optimizer.step()
        print(f"第 {epoch + 1} 轮 loss={loss.item():.4f}", flush=True)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    torch.save({"labels": LABELS, "input_size": INPUT_SIZE, "head": head.cpu().state_dict(),
                "thresholds": json.loads(args.thresholds.read_text(encoding="utf-8"))}, args.output)


if __name__ == "__main__":
    main()
