"""Global-head inference A/B: baseline vs TTA vs local-category routing.

只优化推理，不重训全局头：
- baseline: 原图
- TTA: 原图 / 水平翻转 / 中心 80% 裁剪 / 裁剪翻转，概率平均
- routing: 用局部粗类 top2 支撑度压低不在场的类别；soft 与 hard mask 两种

用法（在 food-trainning 目录）：
    python -m tools.eval_global_variants
    python -m tools.eval_global_variants --analyze-only runs/global-variants/global_scores.json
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
import torch
from PIL import Image, ImageOps
from sklearn.metrics import average_precision_score

from foodkit.coarse_ingredients import COARSE_INDEX, COARSE_LABELS, coarse_of_class
from foodkit.dinov2_head import DINOv2Predictor
from foodkit.mapping import CLASS_MAP, zh_name

CATEGORY_NAMES = COARSE_LABELS[1:]
CATEGORY_TO_COARSE = {
    "肉类": COARSE_INDEX["meat"],
    "蔬菜类": COARSE_INDEX["vegetable"],
    "谷薯类": COARSE_INDEX["staple"],
    "水果类": COARSE_INDEX["fruit"],
}
DRINK_ZH = frozenset({"牛奶", "奶昔", "葡萄酒", "咖啡", "果汁", "茶"})
ZH_TO_CATEGORY = {chinese: category for chinese, category in CLASS_MAP.values()}


def split_terms(value: str) -> list[str]:
    return [term for term in re.split(r"[、,，;；\s]+", value or "") if term]


def coarse_for_term(term: str) -> int:
    normalized = term.strip()
    if normalized in DRINK_ZH:
        return COARSE_INDEX["drink"]
    return CATEGORY_TO_COARSE.get(ZH_TO_CATEGORY.get(normalized), COARSE_INDEX["other"])


def load_gold_terms(path: Path) -> dict[str, list[str]]:
    mapping = {}
    if not path.is_file():
        return mapping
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
            mapping[row["original_file"]] = list(dict.fromkeys([*terms, *extra]))
    return mapping


def split_items(items: list[dict]) -> None:
    groups: dict[tuple, list[dict]] = defaultdict(list)
    for item in items:
        groups[(item["source"], tuple(sorted(item["categories"])))].append(item)
    for group in groups.values():
        group.sort(key=lambda item: zlib.crc32(item["id"].encode("utf-8")))
        if len(group) == 1:
            item = group[0]
            item["split"] = "calibration" if zlib.crc32(item["id"].encode("utf-8")) % 2 == 0 else "test"
            continue
        for index, item in enumerate(group):
            item["split"] = "calibration" if index % 2 == 0 else "test"


def load_items(args: argparse.Namespace) -> tuple[list[dict], list[str], list[int]]:
    state = torch.load(Path(args.checkpoint), map_location="cpu", weights_only=True)
    source_names = [name.strip() for name in state["source_classes"]]
    zh_to_index = {}
    for index, name in enumerate(source_names):
        zh = zh_name(name)
        if zh not in zh_to_index:
            zh_to_index[zh] = index
    source_category = [coarse_of_class(name) for name in source_names]

    gold_terms = load_gold_terms(Path(args.gold))
    cafeteria = json.loads(Path(args.cafeteria_scores).read_text(encoding="utf-8"))
    web = json.loads(Path(args.web_scores).read_text(encoding="utf-8"))

    items = []
    for source, payload, image_dir in (
        ("cafeteria", cafeteria, Path(args.cafeteria_data) / "images"),
        ("web", web, Path(args.web_data) / "images"),
    ):
        for entry in payload["images"]:
            key = entry["key"]
            terms = gold_terms.get(key, entry.get("terms", [])) if source == "cafeteria" else entry.get("terms", [])
            gt = sorted({zh_to_index[term] for term in terms if term in zh_to_index})
            item = {
                "id": f"{source}:{key}",
                "source": source,
                "key": key,
                "path": str(image_dir / key),
                "terms": terms,
                "gt": gt,
                "categories": entry.get("gt_coarse", []),
                "local_top2": entry["local_top2"],
            }
            items.append(item)
    split_items(items)
    return items, source_names, source_category


def center_crop(image: Image.Image, ratio: float = 0.8) -> Image.Image:
    width, height = image.size
    left = round(width * (1 - ratio) / 2)
    top = round(height * (1 - ratio) / 2)
    return image.crop((left, top, width - left, height - top))


def extract(args: argparse.Namespace) -> None:
    predictor = DINOv2Predictor(Path(args.checkpoint), torch.device(args.device))
    items, source_names, source_category = load_items(args)
    if args.limit:
        items = items[: args.limit]
    for number, item in enumerate(items, 1):
        with Image.open(item["path"]) as image:
            image = image.convert("RGB")
            variants = {
                "full": image,
                "flip": ImageOps.mirror(image),
                "center80": center_crop(image),
                "center80_flip": ImageOps.mirror(center_crop(image)),
            }
            probabilities = {}
            for name, variant in variants.items():
                _, _, values, _ = predictor.predict(variant, confirm_meat=False)
                probabilities[name] = values.tolist()
        item["probabilities"] = probabilities
        item["tta"] = np.mean([probabilities[name] for name in probabilities], axis=0).tolist()
        if number % 10 == 0 or number == len(items):
            print(f"[{number}/{len(items)}] {item['id']}", flush=True)

    payload = {
        "source_names": source_names,
        "source_category": source_category,
        "items": items,
    }
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {output} ({len(items)} items)")


def topk(y: np.ndarray, p: np.ndarray, k: int) -> tuple[float, float]:
    order = np.argsort(-p, axis=1)[:, :k]
    hit = 0
    cover = []
    for row in range(len(y)):
        predicted = set(order[row].tolist())
        truth = set(np.nonzero(y[row])[0].tolist())
        hit += int(bool(predicted & truth))
        cover.append(len(predicted & truth) / max(len(truth), 1))
    return hit / len(y), float(np.mean(cover))


def prf(y: np.ndarray, p: np.ndarray, threshold: float) -> tuple[float, float, float]:
    predicted = p >= threshold
    tp = int(np.sum(predicted & (y == 1)))
    fp = int(np.sum(predicted & (y == 0)))
    fn = int(np.sum(~predicted & (y == 1)))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return precision, recall, f1


def best_threshold(y: np.ndarray, p: np.ndarray) -> float:
    best = (0.0, -1.0)
    for threshold in np.linspace(0.0, 1.0, 201):
        f1 = prf(y, p, threshold)[2]
        if f1 > best[1] + 1e-12:
            best = (float(threshold), f1)
    return best[0]


def mean_ap(y: np.ndarray, p: np.ndarray) -> float:
    values = [average_precision_score(y[:, index], p[:, index])
              for index in range(y.shape[1]) if y[:, index].sum() > 0]
    return float(np.mean(values)) if values else 0.0


def routed(p: np.ndarray, supports: np.ndarray, categories: list[int], mode: str, threshold: float) -> np.ndarray:
    gate = np.ones_like(p)
    for index, category in enumerate(categories):
        if category == 0:
            continue
        support = supports[:, category]
        if mode == "soft":
            gate[:, index] = support
        else:
            gate[:, index] = (support >= threshold).astype(np.float32)
    return p * gate


def analyze(path: Path) -> None:
    payload = json.loads(path.read_text(encoding="utf-8"))
    items = payload["items"]
    source_names = payload["source_names"]
    source_category = payload["source_category"]
    calibration = [item for item in items if item["split"] == "calibration"]
    test = [item for item in items if item["split"] == "test"]
    print(f"items: {len(items)} (calibration {len(calibration)}, test {len(test)})")
    print("source:", dict(Counter(item["source"] for item in items)))

    y_cal = np.zeros((len(calibration), len(source_names)), dtype=np.float32)
    y_test = np.zeros((len(test), len(source_names)), dtype=np.float32)
    for row, item in enumerate(calibration):
        y_cal[row, item["gt"]] = 1
    for row, item in enumerate(test):
        y_test[row, item["gt"]] = 1
    supports_cal = np.asarray([item["local_top2"] for item in calibration], dtype=np.float32)
    supports_test = np.asarray([item["local_top2"] for item in test], dtype=np.float32)

    signals = {}
    for name in ("full", "flip", "center80", "center80_flip", "tta"):
        signals[name] = (
            np.asarray([item["probabilities"][name] for item in calibration], dtype=np.float32)
            if name != "tta" else np.asarray([item["tta"] for item in calibration], dtype=np.float32),
            np.asarray([item["probabilities"][name] for item in test], dtype=np.float32)
            if name != "tta" else np.asarray([item["tta"] for item in test], dtype=np.float32),
        )
    for mode, threshold in (("soft", 0.0), ("mask", 0.5), ("mask", 0.8), ("mask", 0.9)):
        for base in ("full", "tta"):
            cal_p, test_p = signals[base]
            signals[f"{base}+{mode}{threshold:g}"] = (
                routed(cal_p, supports_cal, source_category, mode, threshold),
                routed(test_p, supports_test, source_category, mode, threshold),
            )

    print("\n== global fine-head A/B (test split) ==")
    print("signal                 mean_ap  top1_hit  top3_hit  t    precision  recall  f1")
    report = {}
    for name, (cal_p, test_p) in signals.items():
        threshold = best_threshold(y_cal, cal_p)
        precision, recall, f1 = prf(y_test, test_p, threshold)
        hit1, _ = topk(y_test, test_p, 1)
        hit3, _ = topk(y_test, test_p, 3)
        ap = mean_ap(y_test, test_p)
        print(f"{name:22s} {ap:7.3f}  {hit1:8.3f}  {hit3:8.3f}  {threshold:.3f}  "
              f"{precision:9.3f}  {recall:6.3f}  {f1:.3f}")
        report[name] = {
            "mean_ap": ap, "top1_hit": hit1, "top3_hit": hit3,
            "threshold": threshold, "precision": precision, "recall": recall, "f1": f1,
        }

    output = path.with_name("global_variants_metrics.json")
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nwrote {output}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, default=Path("runs/ing_dinov2_hybrid/best.pt"))
    parser.add_argument("--cafeteria-scores", type=Path,
                        default=Path("runs/localized-coarse-eval/annotations_scores.json"))
    parser.add_argument("--web-scores", type=Path,
                        default=Path("runs/localized-coarse-eval/real_food_additions_scores.json"))
    parser.add_argument("--cafeteria-data", type=Path, default=Path("data/cafeteria_web"))
    parser.add_argument("--web-data", type=Path, default=Path("data/real-food-additions"))
    parser.add_argument("--gold", type=Path, default=Path("data/cafeteria_web/gold100/gold100_reviewed.csv"))
    parser.add_argument("--output", type=Path, default=Path("runs/global-variants/global_scores.json"))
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