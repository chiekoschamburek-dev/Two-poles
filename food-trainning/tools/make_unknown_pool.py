"""构造「未收录菜品」数据池：训练用一批、评测用另一批（互不重叠）。

为什么必须分开：如果拿同一批未知图既训练又评测，TPR 会接近 100%——模型只是记住了这些图，
对真正没见过的菜毫无保证。这里按**类**切分（不是按图片切），评测用到的菜品类型模型一次都没见过。

来源：Food-101 里与 FoodSeg103 的 103 类**没有对应关系**的类（sushi、ramen、tiramisu…）。
产出：
    data/foodseg103/unknown_train/{images,labels.json}   labels 一律写 [104]（104 = 未收录）
    data/foodseg103/unknown_eval.json                    {"classes": [...], "images": [...]}
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from foodkit.config import DEFAULT_DATA  # noqa: E402

UNKNOWN_CLASS_ID = 104


def _norm(name: str) -> str:
    return name.lower().replace("_", " ").replace("-", " ").strip()


def split_classes(food101_classes: list[str], seg_classes: list[str]) -> tuple[list[str], list[str]]:
    """返回 (训练用的未知类, 评测用的未知类)，两者互不重叠。"""
    seg_normalized = [_norm(name) for name in seg_classes]
    unknown = []
    for name in food101_classes:
        mine = _norm(name)
        if any(mine == other or mine in other or other in mine for other in seg_normalized):
            continue
        unknown.append(name)
    unknown.sort()
    # 评测类：每 3 个取 1 个（确定性的，任何机器上结果一致）
    eval_classes = [name for index, name in enumerate(unknown) if index % 3 == 0]
    train_classes = [name for name in unknown if name not in eval_classes]
    return train_classes, eval_classes


def main() -> int:
    parser = argparse.ArgumentParser(description="构造未收录菜品池（训练/评测按类隔离）")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA)
    parser.add_argument("--train-per-class", type=int, default=40)
    parser.add_argument("--eval-per-class", type=int, default=70)
    parser.add_argument("--overwrite", action="store_true")
    args = parser.parse_args()

    data_dir = args.data
    seg_meta = json.loads((data_dir / "foodseg103" / "meta.json").read_text(encoding="utf-8"))
    seg_classes = [seg_meta["id2label"][key].strip() for key in
                   sorted(seg_meta["id2label"], key=lambda k: int(k)) if int(key) != 0]
    food101_root = data_dir / "food-101"
    food101_meta = json.loads((food101_root / "meta" / "train.json").read_text(encoding="utf-8"))

    train_classes, eval_classes = split_classes(sorted(food101_meta), seg_classes)
    print(f"未覆盖的 Food-101 类共 {len(train_classes) + len(eval_classes)} 个："
          f"训练用 {len(train_classes)}、评测用 {len(eval_classes)}（按类隔离，互不重叠）")

    train_dir = data_dir / "foodseg103" / "unknown_train"
    if train_dir.exists():
        if not args.overwrite:
            raise SystemExit(f"{train_dir} 已存在；加 --overwrite 重建")
        shutil.rmtree(train_dir)
    (train_dir / "images").mkdir(parents=True, exist_ok=True)

    labels: dict[str, list[int]] = {}
    for class_name in train_classes:
        for relative in food101_meta[class_name][: args.train_per_class]:
            source = food101_root / "images" / f"{relative}.jpg"
            if not source.is_file():
                continue
            identifier = f"unknown_{_norm(class_name).replace(' ', '_')}_{len(labels):04d}"
            shutil.copy2(source, train_dir / "images" / f"{identifier}.jpg")
            labels[identifier] = [UNKNOWN_CLASS_ID]
    (train_dir / "labels.json").write_text(json.dumps(labels, ensure_ascii=False), encoding="utf-8")

    eval_images: list[str] = []
    for class_name in eval_classes:
        for relative in food101_meta[class_name][: args.eval_per_class]:
            path = food101_root / "images" / f"{relative}.jpg"
            if path.is_file():
                eval_images.append(str(path))
    eval_payload = {
        "classes": eval_classes,
        "images": eval_images,
        "note": "这批类在训练时完全没出现过，用来诚实评测未知检出率",
    }
    (data_dir / "foodseg103" / "unknown_eval.json").write_text(
        json.dumps(eval_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"训练池：{len(labels)} 张（{len(train_classes)} 类）→ {train_dir}")
    print(f"评测池：{len(eval_images)} 张（{len(eval_classes)} 类）→ unknown_eval.json")
    print("评测类示例：" + "、".join(eval_classes[:10]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())