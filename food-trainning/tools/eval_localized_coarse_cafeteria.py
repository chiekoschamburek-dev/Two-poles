"""Real-cafeteria sanity check for the six-class coarse local head.

支持两套真实数据：
- annotations: data/cafeteria_web/annotations.csv（187 张，GLM 弱标注）
- gold100:     data/cafeteria_web/gold100/gold100_reviewed.csv（100 张人工复核）

用法（在 food-trainning 目录）：
    python -m tools.eval_localized_coarse_cafeteria --dataset annotations
    python -m tools.eval_localized_coarse_cafeteria --dataset gold100
    python -m tools.eval_localized_coarse_cafeteria --analyze-only runs/localized-coarse-eval/cafeteria_scores.json
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import zlib
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from sklearn.metrics import roc_auc_score

from foodkit.coarse_ingredients import COARSE_INDEX, COARSE_LABELS, CoarseIngredients, coarse_of_class
from foodkit.dinov2_head import DINOv2Predictor
from foodkit.localized_ingredients import ingredient_views
from foodkit.mapping import CLASS_MAP

CATEGORY_NAMES = COARSE_LABELS[1:]
CATEGORY_NAME_TO_INDEX = {name: COARSE_INDEX[name] for name in COARSE_LABELS}
ZH_TO_CATEGORY = {chinese: category for chinese, category in CLASS_MAP.values()}
DRINK_ZH = frozenset({"牛奶", "奶昔", "葡萄酒", "咖啡", "果汁", "茶"})
CATEGORY_TO_COARSE = {
    "肉类": COARSE_INDEX["meat"],
    "蔬菜类": COARSE_INDEX["vegetable"],
    "谷薯类": COARSE_INDEX["staple"],
    "水果类": COARSE_INDEX["fruit"],
}


def split_terms(value: str) -> list[str]:
    return [term for term in re.split(r"[、,，;；\s]+", value or "") if term]


def split_categories(value: str) -> list[int]:
    return [
        CATEGORY_NAME_TO_INDEX[item.strip()]
        for item in re.split(r"[;,，；\s]+", value or "")
        if item.strip() in CATEGORY_NAME_TO_INDEX
    ]


def coarse_for_term(term: str) -> int:
    normalized = term.strip()
    if normalized in DRINK_ZH:
        return COARSE_INDEX["drink"]
    return CATEGORY_TO_COARSE.get(ZH_TO_CATEGORY.get(normalized), COARSE_INDEX["other"])


def split_of(key: str) -> str:
    return "calibration" if zlib.crc32(key.encode("utf-8")) % 2 == 0 else "test"


def load_samples(dataset: str, root: Path, limit: int) -> list[dict]:
    if dataset == "annotations":
        labels_path = root / "annotations.csv"
        image_dir = root / "images"
        samples = []
        with labels_path.open(encoding="utf-8-sig", newline="") as handle:
            for row in csv.DictReader(handle):
                if row["has_food"].strip().lower() != "true":
                    continue
                terms = split_terms(row["ingredients"])
                categories = split_categories(row.get("categories", ""))
                samples.append({"key": row["file"], "path": image_dir / row["file"], "terms": terms,
                                "categories": categories})
    elif dataset == "gold100":
        labels_path = root / "gold100" / "gold100_reviewed.csv"
        image_dir = root / "gold100" / "images"
        samples = []
        with labels_path.open(encoding="utf-8-sig", newline="") as handle:
            for row in csv.DictReader(handle):
                if row["reviewed"].strip().upper() != "Y":
                    continue
                override = row["human_has_food"].strip().upper()
                vlm_has_food = row["vlm_has_food"].strip().lower() == "true"
                corrected = split_terms(row["human_ingredients"])
                extra = split_terms(row["human_extra"])
                has_food = override == "Y" or (
                    override != "N" and (vlm_has_food or bool(corrected or extra))
                )
                if not has_food:
                    continue
                terms = corrected or (split_terms(row["vlm_ingredients"]) if vlm_has_food else [])
                terms = list(dict.fromkeys([*terms, *extra]))
                samples.append({"key": row["review_file"], "path": image_dir / row["review_file"],
                                "terms": terms, "categories": []})
    else:
        raise ValueError(f"unknown dataset: {dataset}")
    if limit:
        samples = samples[:limit]
    return samples


def extract(args: argparse.Namespace) -> None:
    device = torch.device(args.device)
    predictor = DINOv2Predictor(Path(args.checkpoint), device)
    coarse = CoarseIngredients(Path(args.coarse_checkpoint), predictor.backbone, device)
    source_names = [name.strip() for name in predictor.state["source_classes"]]
    source_coarse = [coarse_of_class(name) for name in source_names]
    samples = load_samples(args.dataset, Path(args.data), args.limit)

    results = []
    for number, sample in enumerate(samples, 1):
        with Image.open(sample["path"]) as image:
            image = image.convert("RGB")
            views = ingredient_views(image)
            top1, top2 = coarse.peaks(image, views)
        state, selected, probabilities, unknown = predictor.predict(image, confirm_meat=False)
        gt_coarse = sample["categories"] or sorted({coarse_for_term(term) for term in sample["terms"]})
        gt_coarse = sorted(set(gt_coarse))
        category_max = {}
        category_sum = {}
        for category in range(1, len(COARSE_LABELS)):
            scores = [float(probabilities[index]) for index, value in enumerate(source_coarse) if value == category]
            category_max[COARSE_LABELS[category]] = max(scores) if scores else 0.0
            category_sum[COARSE_LABELS[category]] = float(sum(scores))
        results.append({
            "key": sample["key"],
            "split": split_of(sample["key"]),
            "terms": sample["terms"],
            "gt_coarse": gt_coarse,
            "local_top1": top1.tolist(),
            "local_top2": top2.tolist(),
            "global_coarse_max": category_max,
            "global_coarse_sum": category_sum,
            "global_unknown": unknown,
        })
        if number % 10 == 0 or number == len(samples):
            print(f"[{number}/{len(samples)}] {sample['key']}", flush=True)

    payload = {
        "dataset": args.dataset,
        "labels": list(COARSE_LABELS),
        "source_names": source_names,
        "source_coarse": source_coarse,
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
    print(f"dataset: {payload['dataset']} | images: {len(items)} "
          f"(calibration {len(calibration)}, test {len(test)})")

    print("\n== coarse category detection ==")
    print("category       pos  local_t1_auc  local_t2_auc  global_max_auc  global_sum_auc")
    for category in CATEGORY_NAMES:
        index = COARSE_INDEX[category]
        y = np.asarray([int(index in item["gt_coarse"]) for item in items])
        local1 = np.asarray([item["local_top1"][index] for item in items])
        local2 = np.asarray([item["local_top2"][index] for item in items])
        gmax = np.asarray([item["global_coarse_max"][category] for item in items])
        gsum = np.asarray([item["global_coarse_sum"][category] for item in items])
        values = [auc(y, score) for score in (local1, local2, gmax, gsum)]
        print(f"{category:14s} {int(y.sum()):3d}  " + "  ".join(
            f"{value:.3f}" if value is not None else "n/a" for value in values))

    print("\n== local top2 threshold (fit on calibration, test on held-out) ==")
    print("category       cal_t  cal_f1  test_p  test_r  test_f1")
    for category in CATEGORY_NAMES:
        index = COARSE_INDEX[category]
        train_y = np.asarray([int(index in item["gt_coarse"]) for item in calibration])
        test_y = np.asarray([int(index in item["gt_coarse"]) for item in test])
        train_s = np.asarray([item["local_top2"][index] for item in calibration])
        test_s = np.asarray([item["local_top2"][index] for item in test])
        threshold, cal_f1 = best_threshold(train_y, train_s)
        precision, recall, f1, tp, fp, fn = prf(test_y, test_s, threshold)
        print(f"{category:14s} {threshold:.3f}  {cal_f1:.3f}   "
              f"{precision:.3f}  {recall:.3f}  {f1:.3f}")

    print("\n== global-derived coarse (own threshold) ==")
    print("category       cal_t  test_p  test_r  test_f1")
    for category in CATEGORY_NAMES:
        index = COARSE_INDEX[category]
        train_y = np.asarray([int(index in item["gt_coarse"]) for item in calibration])
        test_y = np.asarray([int(index in item["gt_coarse"]) for item in test])
        train_s = np.asarray([item["global_coarse_max"][category] for item in calibration])
        test_s = np.asarray([item["global_coarse_max"][category] for item in test])
        threshold, _ = best_threshold(train_y, train_s)
        precision, recall, f1, tp, fp, fn = prf(test_y, test_s, threshold)
        print(f"{category:14s} {threshold:.3f}  {precision:.3f}  {recall:.3f}  {f1:.3f}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", choices=("annotations", "gold100"), default="annotations")
    parser.add_argument("--data", type=Path, default=Path("data/cafeteria_web"))
    parser.add_argument("--checkpoint", type=Path, default=Path("runs/ing_dinov2_hybrid/best.pt"))
    parser.add_argument("--coarse-checkpoint", type=Path, default=Path("runs/ing_coarse_localized/best.pt"))
    parser.add_argument("--output", type=Path, default=None)
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--analyze-only", type=Path, default=None)
    args = parser.parse_args()

    if args.analyze_only:
        analyze(args.analyze_only)
        return
    if args.output is None:
        args.output = Path(f"runs/localized-coarse-eval/{args.dataset}_scores.json")
    extract(args)
    analyze(Path(args.output))


if __name__ == "__main__":
    main()