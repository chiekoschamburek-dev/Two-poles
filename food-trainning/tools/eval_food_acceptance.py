"""Calibrate the existing food recognizer on one group of sessions and score locked test sessions."""

from __future__ import annotations

import argparse
import csv
import json
import os
from dataclasses import dataclass
from pathlib import Path

import torch

from foodkit.demo_server import decode_image
from foodkit.dinov2_head import DINOv2Predictor
from foodkit.mapping import zh_name
from tools.eval_demo_framing import TOP_K, Photo, Prediction, metrics, scores, sha256, terms

FIELDS = ("file", "split", "session", "status", "ingredients", "unknown_items", "annotation_source")
SPLITS = ("calibration", "test")
STATUSES = ("known", "unknown-food", "non-food", "unusable")


@dataclass(frozen=True)
class Sample:
    photo: Photo
    input_path: Path
    split: str
    content_hash: str
    annotation_source: str
    unknown_items: frozenset[str]


def read_manifest(manifest: Path, images: Path, vocabulary: set[str], browser_inputs: Path | None = None,
                  *, splits: tuple[str, ...] = SPLITS, require_negatives: bool = True) -> list[Sample]:
    result = []
    sessions = {}
    hashes = {}
    root = images.resolve()
    with manifest.open(encoding="utf-8-sig", newline="") as handle:
        rows = csv.DictReader(handle)
        if not set(FIELDS).issubset(rows.fieldnames or []):
            raise ValueError(f"清单需要包含字段 {', '.join(FIELDS)}")
        for index, raw in enumerate(rows, start=2):
            row = {key: (raw.get(key) or "").strip() for key in (*FIELDS, "sha256")}
            split, session, status = row["split"], row["session"], row["status"]
            if split not in splits or status not in STATUSES or not session or not row["annotation_source"]:
                raise ValueError(f"第 {index} 行缺少有效的划分、批次、状态或标注来源")
            if sessions.setdefault(session, split) != split:
                raise ValueError(f"拍摄批次同时出现在两个划分: {session}")
            labels = terms(row["ingredients"])
            unknown_items = terms(row["unknown_items"])
            if labels - vocabulary or unknown_items & vocabulary:
                raise ValueError(f"第 {index} 行食材需按词表内外分别填列")
            if bool(labels) != (status == "known") or (status == "unknown-food" and not unknown_items):
                raise ValueError(f"第 {index} 行的类别与食材标注不符")
            if status in {"non-food", "unusable"} and unknown_items:
                raise ValueError(f"第 {index} 行无餐食标注不能包含词表外食材")
            path = (root / row["file"]).resolve()
            if not path.is_relative_to(root) or not path.is_file():
                raise ValueError(f"第 {index} 行没有可读的相对图片路径: {row['file']}")
            digest = sha256(path)
            if row["sha256"] and digest != row["sha256"].lower():
                raise ValueError(f"第 {index} 行的图片哈希与清单不一致")
            if digest in hashes:
                raise ValueError(f"同一张照片被重复使用: {hashes[digest]} / {row['file']}")
            hashes[digest] = row["file"]
            input_path = path
            if browser_inputs is not None and status != "unusable":
                input_root = browser_inputs.resolve()
                input_path = (input_root / (row["file"] + ".jpg")).resolve()
                if not input_path.is_relative_to(input_root) or not input_path.is_file():
                    raise ValueError(f"第 {index} 行缺少浏览器压缩输出: {input_path}")
            result.append(Sample(Photo(path, session, labels, status), input_path, split, digest, row["annotation_source"], unknown_items))
    for split in splits:
        states = {sample.photo.status for sample in result if sample.split == split}
        if "known" not in states:
            raise ValueError(f"{split} 需要至少一张已知图片")
        if require_negatives and not states.intersection(("unknown-food", "non-food")):
            raise ValueError(f"{split} 需要至少一张未知或非食物图片")
    return result


def rates(rows: list[Prediction], threshold: float) -> tuple[float, float]:
    known = [row for row in rows if row.photo.status == "known"]
    unknown_groups = [[row for row in rows if row.photo.status == status] for status in ("unknown-food", "non-food")]
    false_reject = sum(row.known_score < threshold for row in known) / len(known)
    detection = min(sum(row.known_score < threshold for row in group) / len(group)
                    for group in unknown_groups if group)
    return false_reject, detection


def select_thresholds(
    calibration: list[Prediction], default: tuple[float, float], max_known_reject: float, min_unknown_detect: float
) -> tuple[tuple[float, float], bool]:
    def accepted(pair: tuple[float, float]) -> bool:
        return pair[0] <= max_known_reject and pair[1] >= min_unknown_detect

    levels = sorted({0.0, 1.0, default[1], *(row.known_score for row in calibration)})
    operating_points = [(level, rates(calibration, level)) for level in levels]
    feasible = any(accepted(pair) for _, pair in operating_points)
    # The fallback is diagnostic. It is never marked as meeting the threshold targets.
    known_threshold = max(
        operating_points,
        key=lambda point: (
            accepted(point[1]), (1 - point[1][0] + point[1][1]) / 2, -point[1][0], -point[0]
        ),
    )[0]
    ingredient_threshold = max(
        {default[0], *(index / 100 for index in range(5, 96, 5))},
        key=lambda value: (scores(metrics(calibration, value, known_threshold))["f1"] or 0.0, value),
    )
    return (ingredient_threshold, known_threshold), feasible


def infer(predictor: DINOv2Predictor, samples: list[Sample]) -> list[Prediction]:
    predictions = []
    for sample in samples:
        if sample.photo.status == "unusable":
            continue
        image = decode_image(sample.input_path.read_bytes())
        _, ranked, _, unknown_probability = predictor.predict(image, threshold=0.0, topk=TOP_K)
        if unknown_probability is None:
            raise ValueError("所选权重缺少未知类别输出")
        predictions.append(Prediction(sample.photo, [(zh_name(label), score) for label, score in ranked], 1 - unknown_probability))
    return predictions


def evaluate(rows: list[Prediction], thresholds: tuple[float, float]) -> dict:
    ingredient_threshold, known_threshold = thresholds
    result = scores(metrics(rows, ingredient_threshold, known_threshold))
    subgroups = {}
    for status in STATUSES[:-1]:
        group = [row for row in rows if row.photo.status == status]
        rejected = sum(row.known_score < known_threshold for row in group)
        subgroups[status] = {"images": len(group), "rejected": rejected}
    return {"ingredient_threshold": ingredient_threshold, "known_threshold": known_threshold, **result, "by_status": subgroups}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--images", type=Path, required=True)
    parser.add_argument("--browser-inputs", type=Path, help="浏览器预处理后的 JPEG，保持原相对路径并附加 .jpg")
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--max-known-reject", type=float, default=0.20)
    parser.add_argument("--min-unknown-detect", type=float, default=0.70)
    args = parser.parse_args()
    if not (0 <= args.max_known_reject <= 1 and 0 <= args.min_unknown_detect <= 1):
        parser.error("拒识验收目标必须在 [0, 1] 内")

    torch.set_num_threads(min(4, os.cpu_count() or 1))
    predictor = DINOv2Predictor(args.checkpoint, torch.device(args.device))
    state = predictor.state
    if state.get("kind") != "dinov2_hybrid":
        raise ValueError("验收需要演示使用的 dinov2_hybrid 权重")
    vocabulary = {zh_name(source) for source in state["source_classes"]} - {"其他食材"}
    samples = read_manifest(args.manifest, args.images, vocabulary, args.browser_inputs)
    populations = {split: [sample for sample in samples if sample.split == split] for split in SPLITS}
    default = float(state["threshold"]), float(state["unknown_threshold"])
    calibration = infer(predictor, populations["calibration"])
    candidate, feasible = select_thresholds(calibration, default, args.max_known_reject, args.min_unknown_detect)
    print(f"已用 {len(calibration)} 张校准照片选定阈值，开始锁定测试", flush=True)
    test = infer(predictor, populations["test"])
    false_reject, detection = rates(test, candidate[1])
    meets_test_targets = false_reject <= args.max_known_reject and detection >= args.min_unknown_detect
    report = {
        "protocol": "session-disjoint; candidate fitted on calibration only; center crop and fixed checkpoint",
        "manifest_sha256": sha256(args.manifest),
        "checkpoint_sha256": sha256(args.checkpoint),
        "annotation_sources": sorted({sample.annotation_source for sample in samples}),
        "framing": "center",
        "input_mode": "browser JPEG" if args.browser_inputs else "original image",
        "source_hashes": {sample.photo.path.relative_to(args.images.resolve()).as_posix(): sample.content_hash for sample in samples},
        "input_hashes": {sample.photo.path.relative_to(args.images.resolve()).as_posix(): sha256(sample.input_path)
                         for sample in samples if sample.photo.status != "unusable"},
        "top_k": TOP_K,
        "targets": {"max_known_reject": args.max_known_reject, "min_unknown_detect_per_present_status": args.min_unknown_detect},
        "population": {
            split: {
                "sessions": sorted({sample.photo.group for sample in rows}),
                "by_status": {status: sum(sample.photo.status == status for sample in rows) for status in STATUSES}
            }
            for split, rows in populations.items()
        },
        "calibration_meets_targets": feasible,
        "test_meets_targets": meets_test_targets,
        "meets_targets_on_both": feasible and meets_test_targets,
        "calibration": {"checkpoint": evaluate(calibration, default), "candidate": evaluate(calibration, candidate)},
        "test": {"checkpoint": evaluate(test, default), "candidate": evaluate(test, candidate)},
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report["test"], ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
