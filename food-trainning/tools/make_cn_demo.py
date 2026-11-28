"""从 Food-101 造一个小型"中文类名"数据集，用来验证自建菜品路线确实能跑通。

⚠️ 这是**结构演示**，不是中餐识别效果演示：
   类名换成中文，但图仍然是 Food-101 里的西式/国际菜品。
   它的用途只有一个——证明"中文类名目录 → prepare → train → test → predict"整条链路可用，
   包括中文路径读写、CSV 中文不乱码、predict 输出中文类名。

用法（在 food-trainning 目录下）：
    python tools/make_cn_demo.py --per-class 200
    python food.py prepare --src data/cn_demo_src --out data/cn_demo
    python food.py train --dataset folder --data data/cn_demo --epochs 3 --run runs/cn_demo
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from foodkit.config import DEFAULT_DATA, FOOD101_DIRNAME  # noqa: E402

# Food-101 里最接近中餐、且类间区分度较高的三个类
CLASS_MAP = {
    "fried_rice": "炒饭",
    "dumplings": "饺子",
    "hot_and_sour_soup": "酸辣汤",
}


def main() -> int:
    parser = argparse.ArgumentParser(description="从 Food-101 造中文类名演示数据集")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA)
    parser.add_argument("--out", type=Path, default=DEFAULT_DATA / "cn_demo_src")
    parser.add_argument("--per-class", type=int, default=200)
    parser.add_argument("--overwrite", action="store_true")
    args = parser.parse_args()

    root = args.data / FOOD101_DIRNAME
    metadata = root / "meta" / "train.json"
    if not metadata.is_file():
        raise SystemExit(f"缺少 {metadata}，先跑 `python food.py download`")
    mapping = json.loads(metadata.read_text(encoding="utf-8"))

    if args.out.exists() and any(args.out.iterdir()):
        if not args.overwrite:
            raise SystemExit(f"{args.out} 已存在且非空；加 --overwrite 覆盖")
        shutil.rmtree(args.out)
    args.out.mkdir(parents=True, exist_ok=True)

    now = time.time()
    for english, chinese in CLASS_MAP.items():
        if english not in mapping:
            raise SystemExit(f"Food-101 里没有类别 {english}")
        names = mapping[english][: args.per_class]
        target = args.out / chinese
        target.mkdir(parents=True, exist_ok=True)
        for index, name in enumerate(names):
            source = root / "images" / f"{name}.jpg"
            destination = target / f"{english}_{index:04d}.jpg"
            shutil.copyfile(source, destination)
            # 每张给一个不同且相隔 1 小时的修改时间 → prepare 里每张算一个独立"拍摄场次"
            stamp = now - index * 3600
            os.utime(destination, (stamp, stamp))
        print(f"  {english:<20} → {chinese:<8} {len(names)} 张", flush=True)

    total = sum(len(list((args.out / chinese).iterdir())) for chinese in CLASS_MAP.values())
    print(f"完成：{args.out}（{len(CLASS_MAP)} 类 / {total} 张）")
    print(f"下一步：python food.py prepare --src data/cn_demo_src --out data/cn_demo")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())