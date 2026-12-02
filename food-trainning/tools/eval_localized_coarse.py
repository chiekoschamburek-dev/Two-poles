"""Evaluate the six-class coarse local head against global-derived coarse categories.

用法（在 food-trainning 目录）：
    python -m tools.eval_localized_coarse --limit 400
    python -m tools.eval_localized_coarse --analyze-only runs/localized-coarse-eval/val_scores.json
"""

from __future__ import annotations

import argparse
import json
import zlib
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from sklearn.metrics import roc_auc_score

from foodkit.coarse_ingredients import COARSE_INDEX, COARSE_LABELS, CoarseIngredients, coarse_of_class
from foodkit.dinov2_head import DINOv2Predictor
from foodkit.localized_ingredients import ingredient_views

GLOBAL_THRESHOLD = 0.70
CATEGORY_NAMES = COARSE_LABELS[1:]


def split_of(key: str) -> str:
    return "calibration" if zlib.crc32(key.encode("utf-8")) % 2 == 0 else "test"


def class_maps(data_dir: Path, source_names: list[str]) -> tuple[dict[int, int], list[int]]:
    meta = json.loads((data_dir / "meta.json").read_text(encoding="utf-8"))
    coarse_by_id = {
        int(class_id): coarse_of_class(name)
        for class_id, name in meta["id2label"].items()
        if int(class_id) != 0
    }
    id_by_name = {
        name.strip().lower(): int(class_id)
        for class_id, name in meta["id2label"].items()
        if int(class_id) != 0
    }
    source_ids = [id_by_name[name.lower()] for name in source_names]
    return coarse_by_id, source_ids


def extract(args: argparse.Namespace) -> None:
    device = torch.device(args.device)
    predictor = DINOv2Predictor(Path(args.checkpoint), device)
    coarse = CoarseIngredients(Path(args.coarse_checkpoint), predictor.backbone, device)
    source_names = [name.strip() for name in predictor.state["source_classes"]]
    source_coarse = [coarse_of_class(name) for name in source_names]
    data_dir = Path(args.data)
    mapping, source_ids = class_maps(data_dir, source_names)
    labels = json.loads((data_dir / args.split / "labels.json").read_text(encoding="utf-8"))
    keys = sorted(labels, key=lambda key: int(key) if key.isdigit() else key)
    if args.limit:
        keys = keys[: args.limit]

    results = []
    for number, key in enumerate(keys, 1):
        with Image.open(data_dir / args.split / "images" / f"{key}.jpg") as image:
            image = image.convert("RGB")
            views = ingredient_views(image)
            top1, top2 = coarse.peaks(image, views)
        state, selected, probabilities, unknown = predictor.predict(image, confirm_meat=False)
        gt_ids = sorted({int(value) for value in labels[key]})
        gt_coarse = sorted({mapping.get(value, COARSE_INDEX["other"]) for value in gt_ids})
        category_max = {}
        category_sum = {}
        for category in range(1, len(COARSE_LABELS)):
            scores = [float(probabilities[index]) for index, value in enumerate(source_coarse) if value == category]
            category_max[COARSE_LABELS[category]] = max(scores) if scores else 0.0
            category_sum[COARSE_LABELS[category]] = float(sum(scores))
        results.append({
            "key": key,
            "split": split_of(key),
            "gt_ids": gt_ids,
            "gt_coarse": gt_coarse,
            "local_top1": top1.tolist(),
            "local_top2": top2.tolist(),
            "global_probs": probabilities.tolist(),
            "global_coarse_max": category_max,
            "global_coarse_sum": category_sum,
            "global_unknown": unknown,
        })
        if number % 25 == 0 or number == len(keys):
            print(f"[{number}/{len(keys)}] {key}", flush=True)

    payload = {
        "split": args.split,
        "labels": list(COARSE_LABELS),
        "source_names": source_names,
        "source_coarse": source_coarse,
        "source_ids": source_ids,
        "images": results,
    }
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {output} ({len(results)} images)")


def best_threshold(y: np.ndarray, scores: np.ndarray) -> tuple[float, float]:
    best = (0.0, -1.0)
    for threshold in np.linspace(0.0, 1.0, 201):
        predicted = scores >= threshold
        tp = int(np.sum(predicted & (y == 1)))
        fp = int(np.sum(predicted & (y == 0)))
        fn = int(np.sum(~predicted & (y == 1)))
        f1 = 2 * tp / (2 * tp + fp + fn) if tp else 0.0
        if f1 > best[1] + 1e-12:
            best = (float(threshold), float(f1))
    return best


def prf(y: np.ndarray, scores: np.ndarray, threshold: float) -> tuple[float, float, float, int, int, int]:
    predicted = scores >= threshold
    tp = int(np.sum(predicted & (y == 1)))
    fp = int(np.sum(predicted & (y == 0)))
    fn = int(np.sum(~predicted & (y == 1)))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return precision, recall, f1, tp, fp, fn


def auc(y: np.ndarray, scores: np.ndarray) -> float | None:
    return None if y.min() == y.max() else float(roc_auc_score(y, scores))


def analyze(path: Path) -> None:
    payload = json.loads(path.read_text(encoding="utf-8"))
    items = payload["images"]
    calibration = [item for item in items if item["split"] == "calibration"]
    test = [item for item in items if item["split"] == "test"]
    print(f"images: {len(items)} (calibration {len(calibration)}, test {len(test)})")

    print("\n== coarse category detection ==")
    print("category       local_t1_auc  local_t2_auc  global_max_auc  global_sum_auc")
    for category in CATEGORY_NAMES:
        index = COARSE_INDEX[category]
        y = np.asarray([int(index in item["gt_coarse"]) for item in items])
        local1 = np.asarray([item["local_top1"][index] for item in items])
        local2 = np.asarray([item["local_top2"][index] for item in items])
        gmax = np.asarray([item["global_coarse_max"][category] for item in items])
        gsum = np.asarray([item["global_coarse_sum"][category] for item in items])
        values = [auc(y, score) for score in (local1, local2, gmax, gsum)]
        print(f"{category:14s} " + "  ".join(f"{value:.3f}" if value is not None else "n/a" for value in values))

    print("\n== best local threshold per category (test split) ==")
    print("category       threshold  precision  recall  f1")
    for category in CATEGORY_NAMES:
        index = COARSE_INDEX[category]
        train_y = np.asarray([int(index in item["gt_coarse"]) for item in calibration])
        test_y = np.asarray([int(index in item["gt_coarse"]) for item in test])
        scores = np.asarray([item["local_top2"][index] for item in test])
        threshold, _ = best_threshold(train_y, np.asarray([item["local_top2"][index] for item in calibration]))
        precision, recall, f1, _, _, _ = prf(test_y, scores, threshold)
        print(f"{category:14s} {threshold:.3f}      {precision:.3f}     {recall:.3f}   {f1:.3f}")

    print("\n== candidate-level coarse veto (global fine >= 0.70) ==")
    source_names = payload["source_names"]
    source_coarse = payload["source_coarse"]
    source_ids = payload.get("source_ids")
    if source_ids is None:
        meta = json.loads(Path("data/foodseg103/meta.json").read_text(encoding="utf-8"))
        id_by_name = {
            name.strip().lower(): int(class_id)
            for class_id, name in meta["id2label"].items()
            if int(class_id) != 0
        }
        source_ids = [id_by_name[name.lower()] for name in source_names]
    true_instances = sum(len(item["gt_ids"]) for item in test)
    before = candidate_rows(test, source_names, source_coarse, source_ids)
    cal = candidate_rows(calibration, source_names, source_coarse, source_ids)
    threshold, cal_f1 = best_threshold(
        np.asarray([row["positive"] for row in cal]),
        np.asarray([row["local"] for row in cal]),
    )
    kept = [row for row in before if row["local"] >= threshold]
    tp = sum(row["positive"] for row in kept)
    fp = len(kept) - tp
    before_tp = sum(row["positive"] for row in before)
    before_fp = len(before) - before_tp
    precision = tp / len(kept) if kept else 0.0
    before_precision = before_tp / len(before) if before else 0.0
    before_category_tp = sum(row["category_positive"] for row in before)
    after_category_tp = sum(row["category_positive"] for row in kept)
    print(f"calibrated local threshold: {threshold:.3f} (cal f1={cal_f1:.3f})")
    print(f"before: candidates={len(before)} tp={before_tp} fp={before_fp} "
          f"precision={before_precision:.3f} recall_vs_all_truth={before_tp / true_instances if true_instances else 0:.3f} "
          f"category_precision={before_category_tp / len(before) if before else 0:.3f}")
    print(f"after:  kept={len(kept)} tp={tp} fp={fp} "
          f"precision={precision:.3f} recall_vs_all_truth={tp / true_instances if true_instances else 0:.3f} "
          f"category_precision={after_category_tp / len(kept) if kept else 0:.3f} "
          f"dropped_tp={before_tp - tp} dropped_fp={before_fp - fp} "
          f"dropped_category_tp={before_category_tp - after_category_tp}")


def candidate_rows(items: list[dict], source_names: list[str], source_coarse: list[int],
                   source_ids: list[int]) -> list[dict]:
    rows = []
    for item in items:
        present = set(item["gt_ids"])
        for index, probability in enumerate(item["global_probs"]):
            if probability < GLOBAL_THRESHOLD:
                continue
            category = source_coarse[index]
            rows.append({
                "key": item["key"],
                "class_index": index,
                "class_name": source_names[index],
                "class_id": source_ids[index],
                "category_index": category,
                "category": COARSE_LABELS[category],
                "positive": int(source_ids[index] in present),
                "category_positive": int(category in item["gt_coarse"]),
                "global": probability,
                "local": item["local_top2"][category],
            })
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=Path("data/foodseg103"))
    parser.add_argument("--split", default="val")
    parser.add_argument("--checkpoint", type=Path, default=Path("runs/ing_dinov2_hybrid/best.pt"))
    parser.add_argument("--coarse-checkpoint", type=Path, default=Path("runs/ing_coarse_localized/best.pt"))
    parser.add_argument("--output", type=Path, default=Path("runs/localized-coarse-eval/val_scores.json"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--analyze-only", type=Path, default=None)
    args = parser.parse_args()

    if args.analyze_only:
        analyze(args.analyze_only)
        return
    extract(args)
    analyze(Path(args.output))


if __name__ == "__main__":
    main()