"""Evaluate the demonstration checkpoint on reviewed cafeteria photos.

One source keyword is held out per fold. Every image is scored once per
framing mode. Threshold selection uses the other sources only.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import os
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from foodkit.demo_server import decode_image
from foodkit.dinov2_head import DINOv2Predictor, build_transform
from foodkit.mapping import zh_name

TOP_K = 8
KNOWN_TARGET = 0.95


@dataclass
class Photo:
    path: Path
    group: str
    labels: frozenset[str]
    status: str


def terms(value: str) -> frozenset[str]:
    return frozenset(word.strip() for word in value.split("、") if word.strip())


def read_photos(labels: Path, images: Path, vocabulary: set[str]) -> list[Photo]:
    photos = []
    with labels.open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            if row["reviewed"].strip().upper() != "Y":
                continue
            override = row["human_has_food"].strip().upper()
            vlm_has_food = row["vlm_has_food"].strip().lower() == "true"
            corrected = terms(row["human_ingredients"])
            extra = terms(row["human_extra"])
            has_food = override == "Y" or (override != "N" and (vlm_has_food or bool(corrected or extra)))
            visible = (corrected or (terms(row["vlm_ingredients"]) if vlm_has_food else frozenset())) if has_food else frozenset()
            known = frozenset((visible & vocabulary) - {"其他食材"})
            status = "known" if known else "unknown" if not has_food or extra else "unlabeled_food"
            path = images / row["review_file"]
            if not path.is_file():
                raise FileNotFoundError(path)
            if row.get("sha256") and sha256(path) != row["sha256"]:
                raise ValueError(f"照片内容与标注清单不一致: {path}")
            photos.append(Photo(path, row["keyword"], known, status))
    if not photos:
        raise ValueError("没有已复核照片")
    return photos


@dataclass
class Prediction:
    photo: Photo
    ranked: list[tuple[str, float]]
    known_score: float


def predict_photos(predictor: DINOv2Predictor, photos: list[Photo]) -> dict[str, list[Prediction]]:
    output = {"center": [], "letterbox": []}
    transforms = {name: build_transform(predictor.input_size, framing=name) for name in output}
    for index, photo in enumerate(photos, start=1):
        image = decode_image(photo.path.read_bytes())
        for name, rows in output.items():
            _, selected, _, unknown_probability = predictor.predict(image, threshold=0.0, topk=TOP_K, transform=transforms[name])
            if unknown_probability is None:
                raise ValueError("所选 checkpoint 不含未知头")
            rows.append(Prediction(photo, [(zh_name(label), score) for label, score in selected], 1.0 - unknown_probability))
        if index % 20 == 0 or index == len(photos):
            print(f"已处理 {index}/{len(photos)} 张照片", flush=True)
    return output


def metrics(rows: list[Prediction], ingredient_threshold: float, known_threshold: float) -> dict:
    tp = fp = fn = raw_tp = raw_fp = raw_fn = top3 = known = known_rejected = unknown = unknown_rejected = 0
    for row in rows:
        if row.photo.status == "unlabeled_food":
            continue
        rejected = row.known_score < known_threshold
        truth = row.photo.labels
        candidates = {label for label, score in row.ranked if score >= ingredient_threshold}
        outputs = set() if rejected else candidates
        tp += len(outputs & truth)
        fp += len(outputs - truth)
        fn += len(truth - outputs)
        if row.photo.status == "known":
            known += 1
            known_rejected += int(rejected)
            raw_tp += len(candidates & truth)
            raw_fp += len(candidates - truth)
            raw_fn += len(truth - candidates)
            top3 += int(any(label in truth for label, _ in row.ranked[:3]))
        else:
            unknown += 1
            unknown_rejected += int(rejected)
    return dict(tp=tp, fp=fp, fn=fn, raw_tp=raw_tp, raw_fp=raw_fp, raw_fn=raw_fn, top3=top3,
                known=known, known_rejected=known_rejected, unknown=unknown, unknown_rejected=unknown_rejected)


def ratio(numerator: int, denominator: int) -> float | None:
    return round(numerator / denominator, 6) if denominator else None


def scores(counts: dict) -> dict:
    tp, fp, fn = (counts[key] for key in ("tp", "fp", "fn"))
    raw_tp, raw_fp, raw_fn = (counts[key] for key in ("raw_tp", "raw_fp", "raw_fn"))
    return {
        "precision": ratio(tp, tp + fp), "recall": ratio(tp, tp + fn), "f1": ratio(2 * tp, 2 * tp + fp + fn),
        "ingredient_head_f1_on_known": ratio(2 * raw_tp, 2 * raw_tp + raw_fp + raw_fn),
        "top3_any_hit_on_known": ratio(counts["top3"], counts["known"]),
        "known_false_reject_rate": ratio(counts["known_rejected"], counts["known"]),
        "unknown_detection_rate": ratio(counts["unknown_rejected"], counts["unknown"]),
        "counts": counts,
    }


def calibrate(rows: list[Prediction]) -> tuple[float, float]:
    known = sorted(row.known_score for row in rows if row.photo.status == "known")
    if not known:
        raise ValueError("校准组没有已知食材照片")
    # Ties can only raise acceptance because the server accepts values equal to the threshold.
    known_threshold = known[math.floor((1 - KNOWN_TARGET + 1e-9) * len(known))]
    candidates = [value / 100 for value in range(5, 96, 5)]
    ingredient_threshold = max(
        candidates, key=lambda value: (scores(metrics(rows, value, known_threshold))["f1"] or 0.0, value)
    )
    return ingredient_threshold, known_threshold


def run_grouped(predictions: dict[str, list[Prediction]], default: tuple[float, float]) -> dict:
    groups = sorted({row.photo.group for row in predictions["center"]})
    if len(groups) < 2 or not all(groups):
        raise ValueError("至少需要两组有名称的照片来源")
    result = {}
    for name, mode, fixed in (("deployed_center", "center", default), ("calibrated_center", "center", None),
                              ("calibrated_letterbox", "letterbox", None)):
        folds = []
        totals = {}
        rows = predictions[mode]
        for group in groups:
            calibration = [row for row in rows if row.photo.group != group]
            holdout = [row for row in rows if row.photo.group == group]
            ingredient_threshold, known_threshold = fixed or calibrate(calibration)
            counts = metrics(holdout, ingredient_threshold, known_threshold)
            folds.append({
                "held_out_group": group, "calibration_images": 0 if fixed else len(calibration),
                "held_out_images": len(holdout), "ingredient_threshold": ingredient_threshold,
                "known_threshold": known_threshold, **scores(counts)
            })
            for key, value in counts.items():
                totals[key] = totals.get(key, 0) + value
        result[name] = {"pooled": scores(totals), "folds": folds}
    return result


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--labels", type=Path, required=True)
    parser.add_argument("--images", type=Path, required=True)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--test-labels", type=Path)
    parser.add_argument("--test-images", type=Path)
    args = parser.parse_args()
    if bool(args.test_labels) != bool(args.test_images):
        parser.error("--test-labels 和 --test-images 需要一起提供")
    torch.set_num_threads(min(4, os.cpu_count() or 1))
    predictor = DINOv2Predictor(args.checkpoint, torch.device(args.device))
    state = predictor.state
    if state.get("kind") != "dinov2_hybrid":
        raise ValueError("此实验需要演示版 dinov2_hybrid 权重")
    vocabulary = {zh_name(source) for source in state["source_classes"]}
    photos = read_photos(args.labels, args.images, vocabulary)
    fixed = float(state.get("threshold", 0.5)), float(state.get("unknown_threshold", 0.5))
    predictions = predict_photos(predictor, photos)
    report = {
        "checkpoint_sha256": sha256(args.checkpoint), "annotation_sha256": sha256(args.labels),
        "model_kind": state["kind"], "input_size": predictor.input_size, "top_k": TOP_K,
        "protocol": "leave-one-source-keyword-out; thresholds fit on other groups; existing benchmark previously used for reporting",
        "food_labels": "reviewed human corrections with approved draft labels inherited when fields are blank",
        "unknown_definition": "reviewed non-food or only out-of-vocabulary ingredients; unidentifiable food excluded",
        "population": {status: sum(photo.status == status for photo in photos) for status in ("known", "unknown", "unlabeled_food")},
        "variants": run_grouped(predictions, fixed),
    }
    if args.test_labels:
        external = read_photos(args.test_labels, args.test_images, vocabulary)
        original_hashes = {sha256(photo.path) for photo in photos}
        if any(sha256(photo.path) in original_hashes for photo in external):
            raise ValueError("外部验收图和校准集有相同文件内容")
        predictions_external = predict_photos(predictor, external)
        def evaluate_external(mode, thresholds):
            ingredient_threshold, known_threshold = thresholds
            return dict(ingredient_threshold=ingredient_threshold, known_threshold=known_threshold,
                        **scores(metrics(predictions_external[mode], *thresholds)))
        report["external"] = {
            "annotation_sha256": sha256(args.test_labels),
            "images": len(external),
            "deployed_center": evaluate_external("center", fixed),
            **{f"calibrated_{mode}": evaluate_external(mode, calibrate(predictions[mode]))
               for mode in predictions}
        }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for name, result in report["variants"].items():
        print(name, result["pooled"])


if __name__ == "__main__":
    main()
