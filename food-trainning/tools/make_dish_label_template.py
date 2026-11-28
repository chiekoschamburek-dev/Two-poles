"""扫描 data/cn_dishes/raw/ 下的「一层子目录 = 一道菜」，生成人工食材标注模板。

用法：
    python tools/make_dish_label_template.py --src data/cn_dishes/raw --out data/cn_dishes/labels.csv

输出列：
    file                相对 raw/ 的路径（训练时用）
    dish                菜名（子目录名）
    human_has_food      留空=有餐食；N=无餐食
    human_ingredients   只用 gold_vocabulary.csv 里的 103 个标准名，`、` 分隔
    human_extra         词表外食材（木耳、粉条等），自由填写
    reviewed            Y=该行已人工确认
    notes               歧义说明
"""

from __future__ import annotations

import argparse
import csv
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from foodkit.config import is_image_file  # noqa: E402

FIELDS = ["file", "dish", "human_has_food", "human_ingredients",
          "human_extra", "reviewed", "notes"]


def main() -> int:
    parser = argparse.ArgumentParser(description="生成真实中餐数据的人工食材标注模板")
    parser.add_argument("--src", type=Path, default=Path("data/cn_dishes/raw"))
    parser.add_argument("--out", type=Path, default=Path("data/cn_dishes/labels.csv"))
    args = parser.parse_args()

    if not args.src.is_dir():
        raise SystemExit(f"目录不存在：{args.src}")

    dishes = sorted(p for p in args.src.iterdir() if p.is_dir())
    if not dishes:
        raise SystemExit(f"{args.src} 下没有菜名子目录")

    rows: list[dict[str, str]] = []
    for dish in dishes:
        files = sorted(p for p in dish.iterdir() if p.is_file() and is_image_file(p))
        print(f"{dish.name}: {len(files)} 张")
        if len(files) < 10:
            print(f"  ⚠ {dish.name} 少于 10 张，训练会很不稳")
        elif len(files) < 30:
            print(f"  ⚠ {dish.name} 少于 30 张，建议补到 30–100 张")
        for path in files:
            rows.append({
                "file": str(path.relative_to(args.src)).replace("\\", "/"),
                "dish": dish.name,
                "human_has_food": "",
                "human_ingredients": "",
                "human_extra": "",
                "reviewed": "",
                "notes": "",
            })

    if not rows:
        raise SystemExit("没有找到图片；把照片放进 raw/<菜名>/ 后再运行")

    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows)

    print(f"\n共 {len(rows)} 张，{len(dishes)} 道菜 -> {args.out}")
    print("下一步：按 gold100 的口径填 human_ingredients / human_extra / reviewed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())