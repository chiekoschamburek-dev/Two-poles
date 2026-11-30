"""用人工/VLM 标注的真实食堂照片，评模型的真实准确率，并在真实数据上重调阈值。

为什么必须单独做这一步：FoodSeg103 上选出的阈值 0.78 是那一套图的分布；换到真实食堂照片，
概率整体变"平"，必须重新扫一遍阈值才知道该用多少。这里一并给出：
- 各阈值下的逐项 precision / recall / F1（真实照片上的）
- 最佳阈值
- 每张图的完全命中情况
- 模型判"未收录"的比例（在真有餐食的图上，理想应该低）

用法：
    python tools/score_on_annotations.py --labels data/cafeteria_web/annotations.csv --run runs/ing_unknown
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from foodkit import multilabel  # noqa: E402
from foodkit.config import DEFAULT_DATA  # noqa: E402
from foodkit.data import load_image  # noqa: E402
from foodkit.engine import get_device  # noqa: E402


def load_labels(path: Path) -> dict[str, set[str]]:
    """只取 has_food=true 的行；ingredients 是「、」分隔的中文名。"""
    labels: dict[str, set[str]] = {}
    with path.open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            flag = str(row.get("has_food", "")).strip().lower()
            if flag not in ("true", "1", "yes"):
                continue
            items = {item.strip() for item in (row.get("ingredients") or "").split("、") if item.strip()}
            if items:
                labels[row["file"]] = items
    return labels


def main() -> int:
    parser = argparse.ArgumentParser(description="在真实标注上评分并重调阈值")
    parser.add_argument("--labels", type=Path, default=DEFAULT_DATA / "cafeteria_web" / "annotations.csv")
    parser.add_argument("--images", type=Path, default=DEFAULT_DATA / "cafeteria_web" / "images")
    parser.add_argument("--run", type=Path, default=Path("runs/ing_unknown"))
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA / "foodseg103")
    parser.add_argument("--device", default="auto")
    parser.add_argument("--holdout-fraction", type=float, default=0.0,
                        help="按文件名随机留出该比例做独立验证；阈值只在其余图片上选")
    parser.add_argument("--split-seed", type=int, default=42)
    parser.add_argument("--fixed-threshold", type=float, default=None,
                        help="在留出集上额外验收的固定阈值（不参与选阈值）")
    args = parser.parse_args()

    labels = load_labels(args.labels)
    if not labels:
        raise SystemExit(f"{args.labels} 里没有 has_food=true 的标注")
    print(f"可用标注 {len(labels)} 张")

    device = get_device(args.device)
    weight = args.run / "best.pt"
    try:
        state = torch.load(weight, map_location="cpu", weights_only=True)
    except Exception:  # noqa: BLE001
        state = torch.load(weight, map_location="cpu", weights_only=False)
    saved = state.get("config", {}) if isinstance(state.get("config"), dict) else {}
    size = int(saved.get("size") or 320)
    known_ids = multilabel.load_class_ids(args.data)
    class_ids = state.get("class_ids") or known_ids
    known_count = len(known_ids)
    has_unknown = len(class_ids) > known_count
    id_to_zh = multilabel.load_class_names(args.data)
    from foodkit.mapping import zh_name

    model = multilabel.build_model(len(class_ids), pretrained=False).to(device)
    model.load_state_dict(state["model"])
    model.eval()
    _, transform = multilabel.build_transforms(size)

    abstain_path = args.run / "abstain.json"
    abstain_threshold = None
    if abstain_path.is_file() and has_unknown:
        payload = json.loads(abstain_path.read_text(encoding="utf-8"))
        if payload.get("recommended_score") == "unknown_head":
            abstain_threshold = float(payload["scores"]["unknown_head"]["threshold"])

    names = [zh_name(id_to_zh.get(class_id, "").strip()) if class_id in known_ids else "" for class_id in class_ids]
    probability_rows: list[np.ndarray] = []
    truth_rows: list[set[str]] = []
    unknown_scores: list[float] = []
    files: list[str] = []
    with torch.inference_mode():
        for name in sorted(labels):
            path = args.images / name
            if not path.is_file():
                continue
            tensor = transform(load_image(path)).unsqueeze(0).to(device)
            with torch.autocast(device_type=device.type, dtype=torch.float16, enabled=device.type == "cuda"):
                logits = model(tensor).float().cpu().numpy()[0]
            probabilities = 1.0 / (1.0 + np.exp(-logits[:known_count].astype("float64")))
            probability_rows.append(probabilities)
            truth_rows.append(labels[name])
            files.append(name)
            if has_unknown:
                unknown_scores.append(1.0 - 1.0 / (1.0 + np.exp(-float(logits[known_count]))))
    if not probability_rows:
        raise SystemExit("没有可评的图片（标注文件名与目录对不上？）")

    probabilities = np.stack(probability_rows)
    name_index = {label: index for index, label in enumerate(names)}

    def evaluate(threshold: float, indices: np.ndarray | None = None) -> dict:
        rows = np.arange(len(truth_rows)) if indices is None else indices
        tp = fp = fn = 0
        exact = 0
        for index in rows:
            row = probabilities[index]
            truth = truth_rows[index]
            predicted = {names[i] for i in np.nonzero(row >= threshold)[0] if names[i]}
            tp += len(predicted & truth)
            fp += len(predicted - truth)
            fn += len(truth - predicted)
            exact += int(predicted == truth)
        precision = tp / (tp + fp) if tp + fp else 0.0
        recall = tp / (tp + fn) if tp + fn else 0.0
        f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
        return {"threshold": round(threshold, 2), "precision": precision, "recall": recall,
                "f1": f1, "exact_match": exact / len(rows),
                "avg_predicted": float((probabilities[rows] >= threshold).sum(axis=1).mean())}

    sweep = [evaluate(threshold) for threshold in np.arange(0.10, 0.96, 0.05)]
    # best 是在同一批图上扫描出来的，属 in-sample；不能当成独立验收成绩。
    best = max(sweep, key=lambda row: row["f1"])
    truth_sizes = [len(items) for items in truth_rows]
    holdout = None
    indices = np.arange(len(truth_rows))
    if 0.0 < args.holdout_fraction < 0.9 and len(indices) >= 4:
        rng = np.random.default_rng(args.split_seed)
        shuffled = rng.permutation(indices)
        cut = int(round(len(shuffled) * (1.0 - args.holdout_fraction)))
        cut = max(2, min(len(shuffled) - 2, cut))
        calibration, validation = shuffled[:cut], shuffled[cut:]
        cal_best = max((evaluate(threshold, calibration)
                        for threshold in np.arange(0.10, 0.96, 0.05)), key=lambda row: row["f1"])
        fixed = args.fixed_threshold if args.fixed_threshold is not None else 0.78
        holdout = {
            "split_seed": args.split_seed,
            "calibration_images": int(len(calibration)),
            "validation_images": int(len(validation)),
            "selected_on_calibration": cal_best,
            "validation_at_selected": evaluate(cal_best["threshold"], validation),
            "validation_at_fixed": evaluate(fixed, validation),
        }
    summary = {
        "images_evaluated": len(truth_rows),
        "avg_truth_ingredients": float(np.mean(truth_sizes)),
        "best": best,
        "best_selection": "in-sample sweep over all eval images; not an independent validation",
        "at_foodseg103_threshold_0.78": evaluate(0.78),
        "at_fixed_threshold": (evaluate(args.fixed_threshold) if args.fixed_threshold is not None else None),
        "holdout": holdout,
        "sweep": sweep,
        "unknown_flagged_rate": (float(np.mean(np.array(unknown_scores) < abstain_threshold))
                                 if abstain_threshold is not None and unknown_scores else None),
        "model": str(args.run),
    }
    out_dir = args.labels.parent
    (out_dir / "real_world_metrics.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2),
                                                     encoding="utf-8")

    print(f"标注图 {len(truth_rows)} 张，平均每张 {np.mean(truth_sizes):.2f} 样标注食材")
    print(f"{'阈值':>5} {'精确率':>7} {'召回率':>7} {'F1':>6} {'完全命中':>8} {'平均预测数':>10}")
    for row in sweep:
        marker = " ←最佳" if row is best else ""
        print(f"{row['threshold']:>5.2f} {row['precision']:>7.3f} {row['recall']:>7.3f} "
              f"{row['f1']:>6.3f} {row['exact_match']:>8.3f} {row['avg_predicted']:>10.2f}{marker}")
    print(f"\n最佳阈值 {best['threshold']:.2f}：F1 {best['f1']:.3f}（精确率 {best['precision']:.3f} / "
          f"召回率 {best['recall']:.3f}）")
    print("注意：这是在同一批图上扫描出的 in-sample 最佳阈值，不是独立样本验收。")
    if holdout:
        selected = holdout["selected_on_calibration"]
        at_selected = holdout["validation_at_selected"]
        at_fixed = holdout["validation_at_fixed"]
        print(f"独立验证（{holdout['calibration_images']} 张校准 / {holdout['validation_images']} 张验证）："
              f"校准选阈值 {selected['threshold']:.2f}，验证集 F1 {at_selected['f1']:.3f}；"
              f"固定阈值 {args.fixed_threshold if args.fixed_threshold is not None else 0.78:.2f} 验证集 F1 {at_fixed['f1']:.3f}")
    if summary["unknown_flagged_rate"] is not None:
        print(f"其中被判「未收录菜品」的比例：{summary['unknown_flagged_rate']:.1%}（真有餐食的图上应偏低）")
    print(f"结果：{out_dir / 'real_world_metrics.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())