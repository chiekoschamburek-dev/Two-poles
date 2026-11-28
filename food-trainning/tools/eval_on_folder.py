"""在一整个图片文件夹上跑食材模型，输出逐图结果与汇总。

典型用途：把网上采集的真实食堂照片丢进来，看模型在**真实分布**上到底什么表现
（域偏移有多大），而不是只看 FoodSeg103 的离线指标。

用法：
    python tools/eval_on_folder.py --dir data/cafeteria_web/images --run runs/ing_unknown
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
import time
from collections import Counter
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from foodkit import mapping, multilabel  # noqa: E402
from foodkit.config import DEFAULT_DATA, is_image_file  # noqa: E402
from foodkit.data import load_image  # noqa: E402
from foodkit.engine import get_device  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="在文件夹上评估食材模型")
    parser.add_argument("--dir", type=Path, required=True)
    parser.add_argument("--run", type=Path, default=Path("runs/ing_unknown"))
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA / "foodseg103")
    parser.add_argument("--threshold", type=float, default=None)
    parser.add_argument("--topk", type=int, default=6)
    parser.add_argument("--device", default="auto")
    parser.add_argument("--out", type=Path, default=None)
    args = parser.parse_args()

    device = get_device(args.device)
    weight = args.run / "best.pt"
    if not weight.is_file():
        raise SystemExit(f"缺少 {weight}")
    try:
        state = torch.load(weight, map_location="cpu", weights_only=True)
    except Exception:  # noqa: BLE001
        state = torch.load(weight, map_location="cpu", weights_only=False)
    saved = state.get("config", {}) if isinstance(state.get("config"), dict) else {}
    size = int(saved.get("size") or 320)

    known_ids = multilabel.load_class_ids(args.data)
    class_ids = state.get("class_ids") or known_ids
    has_unknown = len(class_ids) > len(known_ids)
    known_count = len(known_ids)
    names = multilabel.load_class_names(args.data)
    model = multilabel.build_model(len(class_ids), pretrained=False).to(device)
    model.load_state_dict(state["model"])
    model.eval()
    _, transform = multilabel.build_transforms(size)

    threshold = args.threshold
    if threshold is None:
        metrics_file = args.run / "metrics.json"
        threshold = float(json.loads(metrics_file.read_text(encoding="utf-8"))["threshold"]) \
            if metrics_file.is_file() else 0.7

    abstain_file = args.run / "abstain.json"
    abstain_threshold = None
    if abstain_file.is_file():
        payload = json.loads(abstain_file.read_text(encoding="utf-8"))
        if payload.get("recommended_score") == "unknown_head" and has_unknown:
            abstain_threshold = float(payload["scores"]["unknown_head"]["threshold"])

    paths = sorted(path for path in args.dir.iterdir() if path.is_file() and is_image_file(path))
    if not paths:
        raise SystemExit(f"{args.dir} 下没有图片")
    print(f"图片 {len(paths)} 张｜模型 {args.run}（{size}px，{len(class_ids)} 类）｜"
          f"食材阈值 {threshold:.2f}" + (f"｜开集阈值 {abstain_threshold:.3f}" if abstain_threshold else ""))

    rows: list[dict] = []
    counter: Counter = Counter()
    category_counter: Counter = Counter()
    unknown_count = 0
    empty_count = 0
    started = time.time()
    with torch.inference_mode():
        for path in paths:
            tensor = transform(load_image(path)).unsqueeze(0).to(device)
            with torch.autocast(device_type=device.type, dtype=torch.float16, enabled=device.type == "cuda"):
                logits = model(tensor).float().cpu().numpy()[0]
            probabilities = 1.0 / (1.0 + np.exp(-logits[:known_count].astype("float64")))
            order = np.argsort(-probabilities)
            picked = [(names.get(known_ids[i], str(known_ids[i])), float(probabilities[i]))
                      for i in order[: args.topk] if probabilities[i] >= threshold]
            unknown = False
            if abstain_threshold is not None:
                unknown_probability = 1.0 / (1.0 + np.exp(-float(logits[known_count])))
                unknown = (1.0 - unknown_probability) < abstain_threshold
                unknown_count += int(unknown)
            if not picked:
                empty_count += 1
            for name, score in picked:
                counter[name] += 1
                category_counter[mapping.category_of(name)] += 1
            described = mapping.describe(picked)
            rows.append({
                "file": path.name,
                "ingredients": "、".join(f"{mapping.zh_name(name)}:{score:.2f}" for name, score in picked),
                "n_ingredients": len(picked),
                "categories": "、".join(described["categories"]),
                "coverage_8": len(described["coverage"]),
                "unknown": unknown,
            })
            if len(rows) % 30 == 0:
                print(f"  {len(rows)}/{len(paths)}（{len(rows) / (time.time() - started):.1f} 张/秒）", flush=True)

    out_path = args.out or (args.dir.parent / "eval_results.csv")
    with out_path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)

    summary = {
        "images": len(rows),
        "threshold": threshold,
        "abstain_threshold": abstain_threshold,
        "images_with_no_ingredient": empty_count,
        "images_no_ingredient_rate": empty_count / len(rows),
        "images_flagged_unknown": unknown_count if abstain_threshold else None,
        "images_flagged_unknown_rate": (unknown_count / len(rows)) if abstain_threshold else None,
        "avg_ingredients_per_image": sum(row["n_ingredients"] for row in rows) / len(rows),
        "avg_coverage_8": sum(row["coverage_8"] for row in rows) / len(rows),
        "top_ingredients": counter.most_common(20),
        "category_distribution": category_counter.most_common(),
        "model": str(args.run),
    }
    (args.dir.parent / "eval_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2),
                                                       encoding="utf-8")
    print(json.dumps({key: value for key, value in summary.items()
                      if key not in ("top_ingredients", "category_distribution")},
                     ensure_ascii=False, indent=2))
    print("最常识别出的食材：", "、".join(f"{name}×{count}" for name, count in counter.most_common(12)))
    print("类别分布：", "、".join(f"{name}×{count}" for name, count in category_counter.most_common()))
    print(f"逐图结果：{out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())