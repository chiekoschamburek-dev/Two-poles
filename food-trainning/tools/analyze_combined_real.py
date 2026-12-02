"""Combine existing real-domain score files and run one final coarse evaluation.

不重新跑模型，直接合并：
- data/cafeteria_web 174 张的分数（annotations_scores.json）
- 新增 67 张网络图片的分数（real_food_additions_scores.json）
- gold100 的人工/VLM 复核标签覆盖 cafeteria 对应图片

输出：
- AUROC（局部 vs 全局派生粗类）
- 组合校准阈值后的留出测试指标
- FoodSeg103 val 固定阈值迁移指标
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import zlib
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from sklearn.metrics import roc_auc_score

from foodkit.coarse_ingredients import COARSE_INDEX, COARSE_LABELS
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


def coarse_for_term(term: str) -> int:
    normalized = term.strip()
    if normalized in DRINK_ZH:
        return COARSE_INDEX["drink"]
    return CATEGORY_TO_COARSE.get(ZH_TO_CATEGORY.get(normalized), COARSE_INDEX["other"])


def load_gold(path: Path) -> dict[str, dict]:
    mapping = {}
    with path.open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            if row["reviewed"].strip().upper() != "Y":
                continue
            override = row["human_has_food"].strip().upper()
            vlm_has_food = row["vlm_has_food"].strip().lower() == "true"
            corrected = split_terms(row["human_ingredients"])
            extra = split_terms(row["human_extra"])
            has_food = override == "Y" or (override != "N" and (vlm_has_food or bool(corrected or extra)))
            if not has_food:
                continue
            terms = corrected or (split_terms(row["vlm_ingredients"]) if vlm_has_food else [])
            terms = list(dict.fromkeys([*terms, *extra]))
            mapping[row["original_file"]] = {
                "categories": sorted({coarse_for_term(term) for term in terms}),
                "label_source": "gold100_human" if (corrected or extra) else "gold100_vlm",
            }
    return mapping


def load_score_items(path: Path, source: str, gold: dict[str, dict]) -> list[dict]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    items = []
    for item in payload["images"]:
        key = item["key"]
        if source == "cafeteria" and key in gold:
            categories = gold[key]["categories"]
            label_source = gold[key]["label_source"]
        else:
            categories = item["gt_coarse"]
            label_source = "glm" if source == "cafeteria" else "web_curated"
        items.append({
            "id": f"{source}:{key}",
            "source": source,
            "label_source": label_source,
            "categories": [value for value in categories if value in CATEGORY_NAME_TO_INDEX.values()],
            "local_top1": item["local_top1"],
            "local_top2": item["local_top2"],
            "global_coarse_max": item["global_coarse_max"],
            "global_coarse_sum": item["global_coarse_sum"],
        })
    return items


def split_items(items: list[dict]) -> None:
    groups: dict[tuple, list[dict]] = defaultdict(list)
    for item in items:
        groups[(item["source"], tuple(sorted(item["categories"])))].append(item)
    for group in groups.values():
        group.sort(key=lambda item: zlib.crc32(item["id"].encode("utf-8")))
        if len(group) == 1:
            group[0]["split"] = "calibration" if zlib.crc32(group[0]["id"].encode("utf-8")) % 2 == 0 else "test"
            continue
        for index, item in enumerate(group):
            item["split"] = "calibration" if index % 2 == 0 else "test"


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


def prf(y: np.ndarray, scores: np.ndarray, threshold: float) -> tuple[float, float, float]:
    predicted = scores >= threshold
    tp = int(np.sum(predicted & (y == 1)))
    fp = int(np.sum(predicted & (y == 0)))
    fn = int(np.sum(~predicted & (y == 1)))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return precision, recall, f1


def auc(y: np.ndarray, scores: np.ndarray) -> float | None:
    return None if y.min() == y.max() else float(roc_auc_score(y, scores))


def foodseg_thresholds(path: Path) -> dict[str, float]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    calibration = [item for item in payload["images"] if item["split"] == "calibration"]
    thresholds = {}
    for category in CATEGORY_NAMES:
        index = COARSE_INDEX[category]
        y = np.asarray([int(index in item["gt_coarse"]) for item in calibration])
        scores = np.asarray([item["local_top2"][index] for item in calibration])
        thresholds[category], _ = best_threshold(y, scores)
    return thresholds


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cafeteria", type=Path, default=Path("runs/localized-coarse-eval/annotations_scores.json"))
    parser.add_argument("--web", type=Path, default=Path("runs/localized-coarse-eval/real_food_additions_scores.json"))
    parser.add_argument("--gold", type=Path, default=Path("data/cafeteria_web/gold100/gold100_reviewed.csv"))
    parser.add_argument("--foodseg", type=Path, default=Path("runs/localized-coarse-eval/val400_scores.json"))
    parser.add_argument("--output", type=Path, default=Path("runs/localized-coarse-eval/combined_real_metrics.json"))
    args = parser.parse_args()

    gold = load_gold(args.gold)
    items = load_score_items(args.cafeteria, "cafeteria", gold)
    items += load_score_items(args.web, "web", gold)
    split_items(items)
    calibration = [item for item in items if item["split"] == "calibration"]
    test = [item for item in items if item["split"] == "test"]

    print(f"items: {len(items)} (calibration {len(calibration)}, test {len(test)})")
    print("source:", dict(Counter(item["source"] for item in items)))
    print("label_source:", dict(Counter(item["label_source"] for item in items)))

    fixed = foodseg_thresholds(args.foodseg)
    print("FoodSeg103 fixed local top2 thresholds:", {key: round(value, 3) for key, value in fixed.items()})

    report = {
        "counts": {
            "total": len(items), "calibration": len(calibration), "test": len(test),
            "source": dict(Counter(item["source"] for item in items)),
            "label_source": dict(Counter(item["label_source"] for item in items)),
        },
        "fixed_thresholds": fixed,
        "categories": {},
        "source_auc": {},
    }

    print("\n== AUROC: local top2 vs global max ==")
    print("category       pos  local_t1  local_t2  global_max")
    for category in CATEGORY_NAMES:
        index = COARSE_INDEX[category]
        y = np.asarray([int(index in item["categories"]) for item in items])
        local1 = np.asarray([item["local_top1"][index] for item in items])
        local2 = np.asarray([item["local_top2"][index] for item in items])
        gmax = np.asarray([item["global_coarse_max"][category] for item in items])
        values = [auc(y, scores) for scores in (local1, local2, gmax)]
        print(f"{category:14s} {int(y.sum()):3d}  " + "  ".join(
            f"{value:.3f}" if value is not None else "n/a" for value in values))
        report["categories"][category] = {
            "pos": int(y.sum()),
            "auc_local_top1": values[0],
            "auc_local_top2": values[1],
            "auc_global_max": values[2],
        }

    print("\n== combined-real calibration on calibration split, test on test split ==")
    print("category       cal_t  test_p  test_r  test_f1")
    for category in CATEGORY_NAMES:
        index = COARSE_INDEX[category]
        cal_y = np.asarray([int(index in item["categories"]) for item in calibration])
        test_y = np.asarray([int(index in item["categories"]) for item in test])
        cal_s = np.asarray([item["local_top2"][index] for item in calibration])
        test_s = np.asarray([item["local_top2"][index] for item in test])
        threshold, _ = best_threshold(cal_y, cal_s)
        precision, recall, f1 = prf(test_y, test_s, threshold)
        print(f"{category:14s} {threshold:.3f}  {precision:.3f}  {recall:.3f}  {f1:.3f}")
        report["categories"][category].update({
            "real_cal_threshold": threshold,
            "real_test_precision": precision,
            "real_test_recall": recall,
            "real_test_f1": f1,
        })

    print("\n== FoodSeg103 fixed thresholds applied to combined-real test ==")
    print("category       fixed_t  test_p  test_r  test_f1")
    for category in CATEGORY_NAMES:
        index = COARSE_INDEX[category]
        test_y = np.asarray([int(index in item["categories"]) for item in test])
        test_s = np.asarray([item["local_top2"][index] for item in test])
        precision, recall, f1 = prf(test_y, test_s, fixed[category])
        print(f"{category:14s} {fixed[category]:.3f}  {precision:.3f}  {recall:.3f}  {f1:.3f}")
        report["categories"][category].update({
            "foodseg_test_precision": precision,
            "foodseg_test_recall": recall,
            "foodseg_test_f1": f1,
        })

    print("\n== global max at combined-real calibrated threshold ==")
    print("category       cal_t  test_p  test_r  test_f1")
    for category in CATEGORY_NAMES:
        index = COARSE_INDEX[category]
        cal_y = np.asarray([int(index in item["categories"]) for item in calibration])
        test_y = np.asarray([int(index in item["categories"]) for item in test])
        cal_s = np.asarray([item["global_coarse_max"][category] for item in calibration])
        test_s = np.asarray([item["global_coarse_max"][category] for item in test])
        threshold, _ = best_threshold(cal_y, cal_s)
        precision, recall, f1 = prf(test_y, test_s, threshold)
        print(f"{category:14s} {threshold:.3f}  {precision:.3f}  {recall:.3f}  {f1:.3f}")
        report["categories"][category].update({
            "global_cal_threshold": threshold,
            "global_test_precision": precision,
            "global_test_recall": recall,
            "global_test_f1": f1,
        })

    print("\n== AUROC by source (local top2) ==")
    for source in ("cafeteria", "web"):
        subset = [item for item in items if item["source"] == source]
        row = {}
        for category in CATEGORY_NAMES:
            index = COARSE_INDEX[category]
            y = np.asarray([int(index in item["categories"]) for item in subset])
            scores = np.asarray([item["local_top2"][index] for item in subset])
            value = auc(y, scores)
            row[category] = value
        report["source_auc"][source] = row
        print(f"{source:10s} " + "  ".join(
            f"{name}={value:.3f}" if value is not None else f"{name}=n/a" for name, value in row.items()))

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nwrote {args.output}")


if __name__ == "__main__":
    main()