"""Compare the current demo with a dish-localized ingredient candidate offline."""

from __future__ import annotations

import argparse
import csv
import json
import statistics
import time
from dataclasses import dataclass
from pathlib import Path

import torch
from PIL import Image

from foodkit.demo_server import DEFAULT_CHECKPOINT, LOCALIZED_CHECKPOINT, FoodServer, decode_image
from foodkit.dinov2_head import DINOv2Predictor
from foodkit.dish_regions import DishRegionLocator
from foodkit.localized_ingredients import LocalizedIngredients
from foodkit.mapping import category_of, zh_name
from tools.eval_demo_framing import Photo, read_photos, terms

BENCHMARKS = Path("benchmarks")


@dataclass(frozen=True)
class Evidence:
    photo: Photo
    baseline: list[str]
    proposals: int
    regional: list[tuple[str, float, int]]
    baseline_seconds: float
    regional_seconds: float


def inputs(manifest: Path, images: Path, split: str) -> list[Photo]:
    photos = []
    with manifest.open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            if row["split"] != split or row["status"] == "unusable":
                continue
            path = images / (row["file"] + ".jpg")
            if not path.is_file():
                raise FileNotFoundError(path)
            photos.append(Photo(path, row["session"], terms(row["ingredients"]), row["status"]))
    return photos


def crop(image: Image.Image, box: tuple[float, float, float, float], padding: float) -> Image.Image:
    x1, y1, x2, y2 = box
    dx, dy = (x2 - x1) * padding, (y2 - y1) * padding
    return image.crop((max(0, round((x1 - dx) * image.width)), max(0, round((y1 - dy) * image.height)),
                      min(image.width, round((x2 + dx) * image.width)),
                      min(image.height, round((y2 + dy) * image.height))))


def region_evidence(image: Image.Image, locator: DishRegionLocator, predictor: DINOv2Predictor):
    proposals = locator.predict(image)
    scores = []
    for box, _ in proposals[:6]:
        if (box[2] - box[0]) * (box[3] - box[1]) > 0.85:
            continue
        framing = (crop(image, box, 0), crop(image, box, 0.12))
        if min(framing[0].size) < 36 or framing[0].size == framing[1].size:
            continue
        views = [predictor.predict(view, confirm_meat=True) for view in framing]
        known = sum(unknown is None or 1 - unknown >= state.get("unknown_threshold", 0.5)
                    for state, _, _, unknown in views)
        if not known:
            continue
        left, right = (dict(selected) for _, selected, _, _ in views)
        scores.extend((name, min(left[name], right[name]), known) for name in left.keys() & right.keys()
                      if category_of(name) != "其他")
    return len(proposals), scores


def evaluate_photo(photo: Photo, baseline: FoodServer, locator: DishRegionLocator) -> Evidence:
    image = decode_image(photo.path.read_bytes())
    start = time.perf_counter()
    items = baseline.recognize(image)["ingredients"]
    elapsed = time.perf_counter() - start
    started = time.perf_counter()
    proposals, scores = region_evidence(image, locator, baseline.predictor)
    return Evidence(photo, [item["name"] for item in items], proposals, scores, elapsed, time.perf_counter() - started)


def decide(evidence: Evidence, policy: tuple[float, int, bool] | None) -> list[str]:
    items = evidence.baseline
    if policy is None:
        return items
    cutoff, known, supplement = policy
    if items and not supplement:
        return items
    regional = sorted(evidence.regional, key=lambda row: (-row[1], row[0]))
    additions = [zh_name(name) for name, score, views in regional if score >= cutoff and views >= known]
    return list(dict.fromkeys([*items, *additions]))[:8]


def metrics(rows: list[Evidence], policy: tuple[float, int, bool] | None) -> dict:
    tp = fp = fn = 0
    by_status = {}
    for row in rows:
        group = by_status.setdefault(row.photo.status, {"images": 0, "reported": 0, "any_label_hit": 0})
        group["images"] += 1
        selected = set(decide(row, policy))
        truth = row.photo.labels
        tp += len(selected & truth)
        fp += len(selected - truth)
        fn += len(truth - selected)
        group["reported"] += bool(selected)
        group["any_label_hit"] += bool(selected & truth)
    return {"f1": 2 * tp / max(1, 2 * tp + fp + fn), "tp": tp, "fp": fp, "fn": fn, "by_status": by_status}


def no_extra_false_accepts(base: dict, candidate: dict) -> bool:
    return all(candidate["by_status"][status]["reported"] <= base["by_status"][status]["reported"]
               for status in base["by_status"] if status != "known")


def score_photos(name: str, photos: list[Photo], baseline: FoodServer, locator: DishRegionLocator):
    rows = []
    for index, photo in enumerate(photos, 1):
        rows.append(evaluate_photo(photo, baseline, locator))
        if index % 20 == 0 or index == len(photos):
            print(f"{name}: {index}/{len(photos)}", flush=True)
    return rows


def compare(rows: list[Evidence], policy: tuple[float, int, bool]) -> dict:
    base, candidate = metrics(rows, None), metrics(rows, policy)
    return {
        "baseline": base, "candidate": candidate,
        "no_extra_false_accepts": no_extra_false_accepts(base, candidate),
        "baseline_median_seconds": statistics.median(row.baseline_seconds for row in rows),
        "localization_and_crop_median_seconds": statistics.median(row.regional_seconds for row in rows),
        "images_with_proposals": sum(row.proposals > 0 for row in rows),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--regions", type=Path, default=Path("runs/dish_regions/best.pt"))
    parser.add_argument("--out", type=Path, default=Path("runs/dish_regions/ingredients.json"))
    parser.add_argument("--acceptance-inputs", type=Path, required=True, help="Root of cached acceptance artifacts")
    parser.add_argument("--cafeteria", type=Path, default=Path("data"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--regression", type=Path, action="append", default=[])
    args = parser.parse_args()
    device = torch.device(args.device)
    torch.set_num_threads(4)
    predictor = DINOv2Predictor(DEFAULT_CHECKPOINT, device)
    baseline = FoodServer.__new__(FoodServer)
    baseline.predictor = predictor
    baseline.localized = (LocalizedIngredients(LOCALIZED_CHECKPOINT, predictor.backbone, device)
                          if LOCALIZED_CHECKPOINT.is_file() else None)
    locator = DishRegionLocator(args.regions, predictor.backbone, device)
    refit, public = "food-rejection-refit", "public-food-acceptance"
    refit_inputs = args.acceptance_inputs / "hard-negative-food" / "browser-inputs"
    public_inputs = args.acceptance_inputs / "nutrition5k-acceptance" / "browser-inputs"
    calibration = score_photos("calibration", inputs(BENCHMARKS / refit / "manifest.csv", refit_inputs, "calibration"),
                               baseline, locator)
    base = metrics(calibration, None)
    policies = [(cutoff, known, supplement) for cutoff in (0.80, 0.90, 0.95)
                for known in (1, 2) for supplement in (False, True)]
    measured = [(policy, metrics(calibration, policy)) for policy in policies]
    eligible = [(policy, outcome) for policy, outcome in measured
                if outcome["f1"] > base["f1"] and no_extra_false_accepts(base, outcome)]
    if eligible:
        selected, _ = max(eligible, key=lambda row: (row[1]["f1"], row[0][0], row[0][1], not row[0][2]))
    else:
        selected = None
    policy = selected or (0.90, 2, False)
    report = {"selected_on_calibration": selected, "evaluated_policy": policy, "calibration": compare(calibration, policy)}
    print("calibration policy", selected, "evaluated policy", policy, flush=True)
    vocabulary = {zh_name(name) for name in predictor.state["source_classes"]}
    datasets = {
        refit: inputs(BENCHMARKS / refit / "manifest.csv", refit_inputs, "test"),
        public: inputs(BENCHMARKS / public / "manifest.csv", public_inputs, "test"),
        "cafeteria": [photo for photo in read_photos(BENCHMARKS / "gold100" / "demo_diagnostic_labels.csv",
                                                     args.cafeteria, vocabulary) if photo.status == "known"],
    }
    for name, photos in datasets.items():
        rows = score_photos(name, photos, baseline, locator)
        report[name] = compare(rows, policy)
        print(name, report[name], flush=True)
    report["passes"] = selected is not None and all(
        report[name]["no_extra_false_accepts"] and report[name]["candidate"]["f1"] >= report[name]["baseline"]["f1"]
        for name in datasets
    ) and report["cafeteria"]["candidate"]["f1"] > report["cafeteria"]["baseline"]["f1"]
    regressions = []
    for source in args.regression:
        row = evaluate_photo(Photo(source, "regression", frozenset(), "unlabeled_food"), baseline, locator)
        regressions.append({"name": source.name, "baseline": row.baseline, "candidate": decide(row, policy),
                            "proposals": row.proposals})
    report["regression"] = regressions
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print("release gate", report["passes"], flush=True)


if __name__ == "__main__":
    main()
