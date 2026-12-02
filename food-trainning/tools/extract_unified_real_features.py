"""Extract CLS+patch-mean features for the unified 300+ real-domain set."""

from __future__ import annotations

import argparse
import csv
import re
from pathlib import Path

import numpy as np
import torch
from PIL import Image, ImageOps
from torchvision import transforms as T

from foodkit.dinov2_head import DINOV2_SIZE, build_transform, load_backbone
from foodkit.mapping import zh_name
from tools.extract_real_global_features import feature
from tools.train_global_patch import split_data


def terms(value: str) -> list[str]:
    return [item for item in re.split(r"[、,，;；\s]+", value or "") if item]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--labels", type=Path, default=Path("data/real-domain-unified/annotations.csv"))
    parser.add_argument("--output", type=Path,
                        default=Path("data/cafeteria_web/probe/features_unified_real.npz"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()

    rows = list(csv.DictReader(args.labels.open(encoding="utf-8-sig")))
    _, source_names = split_data(Path("data/foodseg103"))
    zh_to_index = {}
    for index, name in enumerate(source_names):
        zh_to_index.setdefault(zh_name(name), index)
    device = torch.device(args.device)
    backbone = load_backbone(device)
    transform = build_transform(DINOV2_SIZE)
    color = T.ColorJitter(brightness=0.3, contrast=0.3, saturation=0.3, hue=0.05)
    crop = T.RandomResizedCrop(DINOV2_SIZE, scale=(0.7, 0.95), ratio=(0.75, 1.33))

    arrays = {}
    for split in ("train", "val", "test"):
        subset = [row for row in rows if row["split"] == split]
        if args.limit:
            subset = subset[:args.limit]
        xs, ys, keys = [], [], []
        for number, row in enumerate(subset, 1):
            with Image.open(row["image_path"]) as image:
                image = image.convert("RGB")
                y = np.zeros(103, dtype=np.float32)
                for term in terms(row["ingredients"]):
                    if term in zh_to_index:
                        y[zh_to_index[term]] = 1
                variants = [("orig", image)]
                if split == "train":
                    variants.extend([
                        ("flip", ImageOps.mirror(image)),
                        ("color", color(image)),
                        ("crop", crop(image)),
                    ])
                for suffix, variant in variants:
                    xs.append(feature(backbone, transform, variant, device))
                    ys.append(y)
                    keys.append(f"{row['id']}#{suffix}")
            if number % 20 == 0 or number == len(subset):
                print(f"{split}: {number}/{len(subset)}", flush=True)
        arrays[f"real_{split}_x"] = np.stack(xs) if xs else np.zeros((0, 1536), dtype=np.float32)
        arrays[f"real_{split}_y"] = np.stack(ys) if ys else np.zeros((0, 103), dtype=np.float32)
        arrays[f"real_{split}_keys"] = np.asarray(keys)
        print(f"{split}: {arrays[f'real_{split}_x'].shape}", flush=True)

    arrays["source_names"] = np.asarray(source_names)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(args.output, **arrays)
    print(f"wrote {args.output}")


if __name__ == "__main__":
    main()