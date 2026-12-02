"""Extract CLS+patch-mean features for unknown-train / unknown-eval images."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch
from PIL import Image

from foodkit.dinov2_head import DINOV2_SIZE, build_transform, load_backbone
from tools.extract_real_global_features import feature


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=Path("data/foodseg103"))
    parser.add_argument("--output", type=Path,
                        default=Path("data/cafeteria_web/probe/features_unknown_global.npz"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()

    device = torch.device(args.device)
    backbone = load_backbone(device)
    transform = build_transform(DINOV2_SIZE)

    train_labels = json.loads((args.data / "unknown_train" / "labels.json").read_text(encoding="utf-8"))
    train_keys = sorted(train_labels)
    train_paths = [args.data / "unknown_train" / "images" / f"{key}.jpg" for key in train_keys]
    eval_info = json.loads((args.data / "unknown_eval.json").read_text(encoding="utf-8"))
    eval_paths = [Path(path) for path in eval_info["images"]]
    if args.limit:
        train_paths, eval_paths = train_paths[:args.limit], eval_paths[:args.limit]

    arrays = {}
    for name, paths in (("unknown_train", train_paths), ("unknown_eval", eval_paths)):
        xs = []
        for number, path in enumerate(paths, 1):
            with Image.open(path) as image:
                xs.append(feature(backbone, transform, image.convert("RGB"), device))
            if number % 100 == 0 or number == len(paths):
                print(f"{name}: {number}/{len(paths)}", flush=True)
        arrays[f"{name}_x"] = np.stack(xs)
        print(f"{name}: {arrays[f'{name}_x'].shape}", flush=True)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(args.output, **arrays)
    print(f"wrote {args.output}")


if __name__ == "__main__":
    main()