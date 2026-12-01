"""Measure image rejection on fresh mixed plates with the existing ingredient model."""

from __future__ import annotations

import argparse
import json
import os
from dataclasses import dataclass
from pathlib import Path

import torch

from foodkit.dinov2_head import DINOv2Predictor
from foodkit.mapping import zh_name
from tools.eval_demo_framing import Prediction, sha256
from tools.eval_food_acceptance import SPLITS, evaluate, read_manifest
from tools.train_food_rejection import ALL_SPLITS, extract

MAX_KNOWN_REJECT = 0.20
MIN_NEGATIVE_REJECT = 0.70


@dataclass(frozen=True)
class Decision:
    known_threshold: float
    rescue_threshold: float | None = None

    def scores(self, rows: list[Prediction]) -> list[Prediction]:
        if self.rescue_threshold is None:
            return rows
        return [
            Prediction(row.photo, row.ranked,
                       1.0 if row.ranked and row.ranked[0][1] >= self.rescue_threshold else row.known_score)
            for row in rows
        ]


def buckets(rows: list[Prediction], threshold: float, fresh: set[Path]) -> dict:
    groups = {
        status: [row for row in rows if row.photo.status == status]
        for status in ("known", "unknown-food", "non-food")
    }
    groups["fresh_mixed"] = [row for row in rows if row.photo.path in fresh]
    groups["prior_known"] = [row for row in groups["known"] if row.photo.path not in fresh]
    return {
        name: {"images": len(group), "rejected": sum(row.known_score < threshold for row in group)}
        for name, group in groups.items()
    }


def deficits(summary: dict) -> tuple[float, ...]:
    def rejected(name: str) -> float:
        group = summary[name]
        if not group["images"]:
            raise ValueError(f"缺少验收组 {name}")
        return group["rejected"] / group["images"]

    return (
        max(0.0, rejected("known") - MAX_KNOWN_REJECT),
        max(0.0, rejected("fresh_mixed") - MAX_KNOWN_REJECT),
        max(0.0, MIN_NEGATIVE_REJECT - rejected("unknown-food")),
        max(0.0, MIN_NEGATIVE_REJECT - rejected("non-food")),
    )


def fit(calibration: list[Prediction], fresh: set[Path], default: Decision,
        ingredient_threshold: float, rescue_thresholds: tuple[float | None, ...]) -> Decision:
    best = default
    best_key = None
    for rescue_threshold in rescue_thresholds:
        rows = Decision(default.known_threshold, rescue_threshold).scores(calibration)
        points = sorted({0.0, 1.0, *(row.known_score for row in rows)})
        levels = {default.known_threshold, 0.0, 1.0, *((a + b) / 2 for a, b in zip(points, points[1:]))}
        for threshold in sorted(levels):
            shortfall = deficits(buckets(rows, threshold, fresh))
            if any(shortfall[:2]):
                continue
            f1 = evaluate(rows, (ingredient_threshold, threshold))["f1"] or 0.0
            key = (not any(shortfall[2:]), -max(shortfall[2:]), -sum(shortfall[2:]), f1,
                   -abs(threshold - default.known_threshold), rescue_threshold or 0.0)
            if best_key is None or key > best_key:
                best_key = key
                best = Decision(threshold, rescue_threshold)
    return best


def report_metrics(decision: Decision, rows: list[Prediction], fresh: set[Path], ingredient_threshold: float) -> dict:
    scores = decision.scores(rows)
    grouped = buckets(scores, decision.known_threshold, fresh)
    fresh_rows = [row for row in scores if row.photo.path in fresh]
    thresholds = (ingredient_threshold, decision.known_threshold)
    return {
        **evaluate(scores, thresholds),
        "rescue_threshold": decision.rescue_threshold,
        "fresh_mixed_f1": evaluate(fresh_rows, thresholds)["f1"],
        "by_condition": grouped,
        "meets_targets": not any(deficits(grouped)),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("mixed", "control"):
        for field in ("manifest", "images", "browser-inputs"):
            parser.add_argument(f"--{name}-{field}", type=Path, required=True)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--device", default="cpu")
    args = parser.parse_args()

    torch.set_num_threads(min(4, os.cpu_count() or 1))
    state = torch.load(args.checkpoint, weights_only=True, map_location="cpu")
    if state.get("kind") != "dinov2_hybrid":
        raise ValueError("混合餐盘校准需要演示版 dinov2_hybrid 权重")
    vocabulary = {zh_name(source) for source in state["source_classes"]} - {"其他食材"}
    mixed = read_manifest(args.mixed_manifest, args.mixed_images, vocabulary, args.mixed_browser_inputs,
                          require_negatives=False)
    controls = [row for row in read_manifest(args.control_manifest, args.control_images, vocabulary,
                                            args.control_browser_inputs, splits=ALL_SPLITS) if row.split in SPLITS]
    if any(row.photo.status != "known" or not row.unknown_items for row in mixed):
        raise ValueError("新餐盘清单必须同时标出词表内和词表外食材")
    if {row.photo.group for row in mixed} & {row.photo.group for row in controls}:
        raise ValueError("新餐盘与对照照片复用了拍摄批次")
    if {row.content_hash for row in mixed} & {row.content_hash for row in controls}:
        raise ValueError("新餐盘与对照照片存在重复文件")

    predictor = DINOv2Predictor(args.checkpoint, torch.device(args.device))
    fresh = {row.photo.path for row in mixed}
    frozen = {}
    for split in SPLITS:
        population = [row for row in [*mixed, *controls] if row.split == split]
        data = extract(predictor, population, batch_size=12)
        frozen[split] = [Prediction(sample.photo, ranked, score)
                         for sample, ranked, score in zip(data.samples, data.ingredients, data.old_scores, strict=True)]

    ingredient_threshold = float(state["threshold"])
    default = Decision(float(state["unknown_threshold"]))
    candidates = {
        "checkpoint": default,
        "mixed_calibration": fit(frozen["calibration"], fresh, default, ingredient_threshold, (None,)),
        "mixed_calibration_with_rescue": fit(
            frozen["calibration"], fresh, default, ingredient_threshold, (0.75, 0.80, 0.85, 0.90, 0.95, 0.98, 0.99)
        ),
    }
    by_split = {split: {name: report_metrics(decision, frozen[split], fresh, ingredient_threshold)
                       for name, decision in candidates.items()} for split in SPLITS}
    report = {
        "mixed_manifest_sha256": sha256(args.mixed_manifest),
        "control_manifest_sha256": sha256(args.control_manifest),
        "checkpoint_sha256": sha256(args.checkpoint),
        "input_mode": "browser JPEG",
        "targets": {
            "max_known_reject": MAX_KNOWN_REJECT,
            "max_mixed_reject": MAX_KNOWN_REJECT,
            "min_reject_per_negative_group": MIN_NEGATIVE_REJECT,
        },
        **by_split,
        "qualifying_candidates": [name for name in candidates if name != "checkpoint"
                                  and all(by_split[split][name]["meets_targets"] for split in SPLITS)],
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for name in candidates:
        print(name, by_split["calibration"][name]["by_condition"], by_split["test"][name]["by_condition"], flush=True)
    print("达到两组验收目标的候选", report["qualifying_candidates"], flush=True)


if __name__ == "__main__":
    main()
