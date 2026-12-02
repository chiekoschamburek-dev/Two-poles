"""Extract CLS + patch-mean features for the combined real-domain set.

真实域 257 张按来源/类别分层切成 train/val/test；训练图额外提取
翻转、颜色扰动、随机裁剪三种增强。输出供域混合训练使用。
"""

from __future__ import annotations

import argparse
import json
import zlib
from collections import defaultdict
from pathlib import Path

import numpy as np
import torch
from PIL import Image, ImageOps
from torchvision import transforms as T

from foodkit.dinov2_head import DINOV2_SIZE, build_transform, load_backbone


def split_calibration(items: list[dict]) -> tuple[list[dict], list[dict]]:
    groups: dict[tuple, list[dict]] = defaultdict(list)
    for item in items:
        groups[(item["source"], tuple(sorted(item["categories"])))].append(item)
    train, val = [], []
    for group in groups.values():
        group.sort(key=lambda item: zlib.crc32(item["id"].encode("utf-8")))
        for index, item in enumerate(group):
            (train if index % 2 == 0 else val).append(item)
    return train, val


def feature(backbone, transform, image: Image.Image, device: torch.device) -> np.ndarray:
    tensor = transform(image.convert("RGB")).unsqueeze(0).to(device)
    with torch.inference_mode():
        tokens = backbone.forward_features(tensor)
        patches = tokens[:, backbone.num_prefix_tokens:, :].float()
        mean = patches.mean(1)
        try:
            cls = backbone.forward_head(tokens, pre_logits=True).float()
        except TypeError:
            cls = backbone(tensor).float()
    return np.concatenate([cls.cpu().numpy()[0], mean.cpu().numpy()[0]]).astype(np.float32)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scores", type=Path, default=Path("runs/global-variants/global_scores.json"))
    parser.add_argument("--output", type=Path, default=Path("data/cafeteria_web/probe/features_real_global.npz"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()

    payload = json.loads(args.scores.read_text(encoding="utf-8"))
    items = payload["items"]
    calibration = [item for item in items if item["split"] == "calibration"]
    test_items = [item for item in items if item["split"] == "test"]
    train_items, val_items = split_calibration(calibration)
    if args.limit:
        train_items, val_items, test_items = train_items[:args.limit], val_items[:args.limit], test_items[:args.limit]

    device = torch.device(args.device)
    backbone = load_backbone(device)
    transform = build_transform(DINOV2_SIZE)
    color = T.ColorJitter(brightness=0.3, contrast=0.3, saturation=0.3, hue=0.05)
    crop = T.RandomResizedCrop(DINOV2_SIZE, scale=(0.7, 0.95), ratio=(0.75, 1.33))

    def labels(item: dict) -> np.ndarray:
        y = np.zeros(103, dtype=np.float32)
        y[item["gt"]] = 1
        return y

    arrays = {}
    for split, subset, augmented in (
        ("train", train_items, True),
        ("val", val_items, False),
        ("test", test_items, False),
    ):
        xs, ys, keys = [], [], []
        for number, item in enumerate(subset, 1):
            with Image.open(item["path"]) as image:
                image = image.convert("RGB")
                variants = [("orig", image)]
                if augmented:
                    variants.extend([
                        ("flip", ImageOps.mirror(image)),
                        ("color", color(image)),
                        ("crop", crop(image)),
                    ])
                for suffix, variant in variants:
                    xs.append(feature(backbone, transform, variant, device))
                    ys.append(labels(item))
                    keys.append(f"{item['key']}#{suffix}")
            if number % 10 == 0 or number == len(subset):
                print(f"{split}: {number}/{len(subset)}", flush=True)
        arrays[f"real_{split}_x"] = np.stack(xs)
        arrays[f"real_{split}_y"] = np.stack(ys)
        arrays[f"real_{split}_keys"] = np.asarray(keys)
        print(f"{split}: {arrays[f'real_{split}_x'].shape}", flush=True)

    arrays["source_names"] = np.asarray(payload["source_names"])
    args.output.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(args.output, **arrays)
    print(f"wrote {args.output}")


if __name__ == "__main__":
    main()