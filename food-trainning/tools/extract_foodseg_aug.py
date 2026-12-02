"""Extract one augmented CLS+patch-mean feature per FoodSeg103 train image.

每张图按索引轮流使用翻转 / 颜色扰动 / 随机裁剪，控制训练成本，
同时让训练集覆盖三种增强。
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import torch
from PIL import Image, ImageOps
from torchvision import transforms as T

from foodkit.dinov2_head import DINOV2_SIZE, build_transform, load_backbone
from tools.train_global_patch import split_data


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
    parser.add_argument("--data", type=Path, default=Path("data/foodseg103"))
    parser.add_argument("--output", type=Path,
                        default=Path("data/cafeteria_web/probe/features_foodseg_aug.npz"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()

    splits, _ = split_data(args.data)
    paths, labels = splits["train"]
    if args.limit:
        paths, labels = paths[:args.limit], labels[:args.limit]
    device = torch.device(args.device)
    backbone = load_backbone(device)
    transform = build_transform(DINOV2_SIZE)
    color = T.ColorJitter(brightness=0.3, contrast=0.3, saturation=0.3, hue=0.05)
    crop = T.RandomResizedCrop(DINOV2_SIZE, scale=(0.7, 0.95), ratio=(0.75, 1.33))

    xs, keys = [], []
    for index, path in enumerate(paths):
        with Image.open(path) as image:
            image = image.convert("RGB")
            mode = ("flip", "color", "crop")[index % 3]
            if mode == "flip":
                variant = ImageOps.mirror(image)
            elif mode == "color":
                variant = color(image)
            else:
                variant = crop(image)
            xs.append(feature(backbone, transform, variant, device))
            keys.append(f"{path.stem}#{mode}")
        if (index + 1) % 200 == 0 or index + 1 == len(paths):
            print(f"{index + 1}/{len(paths)}", flush=True)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        args.output,
        foodseg_aug_x=np.stack(xs),
        foodseg_aug_y=labels,
        foodseg_aug_keys=np.asarray(keys),
    )
    print(f"wrote {args.output}")


if __name__ == "__main__":
    main()