"""自动剔除「餐盘商品图 / 白底平铺 / 灰底金属盘」这类明显不是餐食照片的图。

背景：搜「大学食堂」会混进大量不锈钢餐盘的电商图与规格图（白底、灰底、带规格文字）。
这些图对评测毫无用处，先用廉价启发式剔掉，能省掉人工过半的审视工作量。

判据（在 96×96 缩略图上算，够快也够稳）：
- 近白像素占比 > 0.30  → 电商白底图
- 无彩色像素占比 > 0.70 → 灰白金属盘特写
- 整图饱和度极低（< 0.10）→ 纯灰阶规格图

用法：
    python tools/filter_cafeteria_photos.py --dir data/cafeteria_web/images            # 预演
    python tools/filter_cafeteria_photos.py --dir data/cafeteria_web/images --apply    # 真删（移到 rejected/）
"""

from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import numpy as np
from PIL import Image

from foodkit.config import is_image_file


def stats_of(path: Path) -> dict:
    with Image.open(path) as image:
        small = image.convert("RGB").resize((96, 96))
    array = np.asarray(small).astype(np.int16)
    high = array.max(axis=2)
    low = array.min(axis=2)
    saturation = (high - low) / np.maximum(high, 1)
    return {
        "white_ratio": float((low > 235).mean()),
        "gray_ratio": float(((high - low < 12) & (array.mean(axis=2) > 60) & (array.mean(axis=2) < 235)).mean()),
        "saturation_mean": float(saturation.mean()),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="剔除餐盘商品图/白底图")
    parser.add_argument("--dir", type=Path, required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--white", type=float, default=0.30)
    parser.add_argument("--gray", type=float, default=0.70)
    parser.add_argument("--saturation", type=float, default=0.10)
    args = parser.parse_args()

    paths = sorted(path for path in args.dir.iterdir() if path.is_file() and is_image_file(path))
    rejected_dir = args.dir.parent / "rejected"
    reasons: dict[str, int] = {"white": 0, "gray": 0, "flat": 0, "unreadable": 0}
    rejected: list[Path] = []
    for path in paths:
        try:
            stats = stats_of(path)
        except Exception:  # noqa: BLE001
            reasons["unreadable"] += 1
            rejected.append(path)
            continue
        reason = None
        if stats["white_ratio"] > args.white:
            reason = "white"
        elif stats["gray_ratio"] > args.gray:
            reason = "gray"
        elif stats["saturation_mean"] < args.saturation:
            reason = "flat"
        if reason:
            reasons[reason] += 1
            rejected.append(path)

    print(f"共 {len(paths)} 张；判定剔除 {len(rejected)} 张：{reasons}")
    print(f"保留 {len(paths) - len(rejected)} 张")
    if args.apply and rejected:
        rejected_dir.mkdir(parents=True, exist_ok=True)
        for path in rejected:
            shutil.move(str(path), rejected_dir / path.name)
        print(f"已移到 {rejected_dir}")
    elif rejected:
        print("（预演模式；加 --apply 才真正移动）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())