"""Fit only the DINOv2 unknown output and compare it with two separate decisions."""

from __future__ import annotations

import argparse
import csv
import json
import os
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch
from sklearn.metrics import roc_auc_score
from torch import nn
from torch.nn import functional as F

from foodkit.demo_server import decode_image
from foodkit.dinov2_head import DINOv2Predictor
from foodkit.mapping import zh_name
from tools.eval_demo_framing import TOP_K, Prediction, sha256
from tools.eval_food_acceptance import SPLITS, Sample, evaluate, rates, read_manifest, select_thresholds

ALL_SPLITS = ("train", *SPLITS)
MAX_KNOWN_REJECT = 0.20
MIN_UNKNOWN_DETECT = 0.70


@dataclass
class Features:
    samples: list[Sample]
    hidden: torch.Tensor
    old_scores: list[float]
    ingredients: list[list[tuple[str, float]]]


def extract(predictor: DINOv2Predictor, samples: list[Sample], batch_size: int) -> Features:
    chosen = [sample for sample in samples if sample.photo.status != "unusable"]
    hidden, old_scores, ingredients = [], [], []
    device = predictor.device
    names = [zh_name(label) for label in predictor.state["source_classes"]]
    with torch.no_grad():
        for start in range(0, len(chosen), batch_size):
            photos = chosen[start:start + batch_size]
            pictures = torch.stack([
                predictor.transform(decode_image(sample.input_path.read_bytes())) for sample in photos
            ]).to(device)
            raw = predictor.backbone(pictures).float().cpu().numpy().astype(np.float64)
            standardized = torch.tensor((raw - predictor.mean) / predictor.scale, dtype=torch.float32, device=device)
            unknown_hidden = predictor.unknown_head.net[:-1](standardized)
            logits = predictor.unknown_head.net[-1](unknown_hidden)[:, -1]
            hidden.append(unknown_hidden.cpu())
            old_scores.extend(known_score(logits))
            logits = predictor.ingredient_head(standardized).double().cpu().numpy()
            for probabilities in 1.0 / (1.0 + np.exp(-logits)):
                indices = np.argsort(-probabilities)[:TOP_K]
                ingredients.append([(names[index], float(probabilities[index])) for index in indices])
    return Features(chosen, torch.cat(hidden), old_scores, ingredients)


def linear_probe(
    features: torch.Tensor, targets: list[bool], groups: list[str], anchor: tuple[torch.Tensor, torch.Tensor] | None = None
) -> nn.Linear:
    probe = nn.Linear(features.shape[1], 1)
    with torch.no_grad():
        if anchor is None:
            probe.weight.zero_()
            probe.bias.zero_()
        else:
            probe.weight.copy_(anchor[0])
            probe.bias.copy_(anchor[1])
    initial = [parameter.detach().clone() for parameter in probe.parameters()]
    labels = torch.tensor(targets, dtype=torch.float32)
    weights = torch.tensor([1.0 / groups.count(group) for group in groups], dtype=torch.float32)
    weights /= weights.sum()
    optimizer = torch.optim.LBFGS(probe.parameters(), max_iter=80, line_search_fn="strong_wolfe")

    def closure():
        optimizer.zero_grad()
        logits = probe(features).squeeze(1)
        loss = (F.binary_cross_entropy_with_logits(logits, labels, reduction="none") * weights).sum()
        distance = sum((parameter - original).square().sum() for parameter, original in zip(probe.parameters(), initial))
        (loss + 0.002 * distance).backward()
        return loss + 0.002 * distance

    optimizer.step(closure)
    return probe.eval()


def fit(data: Features, last_layer: nn.Linear) -> tuple[nn.Linear, nn.Linear, nn.Linear]:
    status = [sample.photo.status for sample in data.samples]
    known = [value == "known" for value in status]
    is_food = [value != "non-food" for value in status]
    if not {"known", "unknown-food", "non-food"}.issubset(status):
        raise ValueError("训练集必须覆盖已知食物、词表外食物和非食物")
    anchor = last_layer.weight[-1:].detach().cpu(), last_layer.bias[-1:].detach().cpu()
    unknown = linear_probe(data.hidden, [not value for value in known], status, anchor)
    food = linear_probe(data.hidden, is_food, ["food" if value else "non-food" for value in is_food])
    food_mask = torch.tensor(is_food, dtype=torch.bool)
    food_status = [value for value, chosen in zip(status, is_food) if chosen]
    covered = linear_probe(data.hidden[food_mask], [value == "known" for value in food_status], food_status)
    return unknown, food, covered


def known_score(logits: torch.Tensor) -> list[float]:
    values = logits.detach().double().cpu().numpy()
    return (1.0 - 1.0 / (1.0 + np.exp(-values))).tolist()


def stable_threshold(rows: list[Prediction], threshold: float) -> float:
    below = [row.known_score for row in rows if row.known_score < threshold]
    above = [row.known_score for row in rows if row.known_score >= threshold]
    if not below or not above:
        return threshold
    low, high = max(below), min(above)
    midpoint = low + 0.5 * (high - low)
    return midpoint if low < midpoint <= high else threshold


def predictions(data: Features, probes: tuple[nn.Linear, nn.Linear, nn.Linear]) -> dict:
    unknown, food, covered = probes
    with torch.no_grad():
        b = known_score(unknown(data.hidden).squeeze(1))
        c = (torch.sigmoid(food(data.hidden).squeeze(1).double())
             * torch.sigmoid(covered(data.hidden).squeeze(1).double())).tolist()

    def rows(values: list[float]) -> list[Prediction]:
        return [Prediction(sample.photo, ingredients, confidence)
                for sample, ingredients, confidence in zip(data.samples, data.ingredients, values, strict=True)]

    return {"A_default": rows(data.old_scores), "A_calibrated": rows(data.old_scores),
            "B_unknown_output": rows(b), "C_two_decisions": rows(c)}


def locked_metrics(rows: list[Prediction], thresholds: tuple[float, float], samples: dict[Path, Sample]) -> dict:
    result = evaluate(rows, thresholds)
    reject, worst_detection = rates(rows, thresholds[1])
    known = [row for row in rows if row.photo.status == "known"]
    by_group = {}
    for status in ("unknown-food", "non-food"):
        negatives = [row for row in rows if row.photo.status == status]
        if negatives:
            by_group[status] = roc_auc_score([True] * len(known) + [False] * len(negatives),
                                             [row.known_score for row in known + negatives])
    by_class = {}
    mixed_known = {"images": 0, "rejected": 0}
    for row in rows:
        labels = samples[row.photo.path].unknown_items
        is_rejected = int(row.known_score < thresholds[1])
        if row.photo.status == "known" and labels:
            mixed_known["images"] += 1
            mixed_known["rejected"] += is_rejected
        if row.photo.status == "unknown-food":
            for label in sorted(labels):
                detail = by_class.setdefault(label, {"images": 0, "rejected": 0})
                detail["images"] += 1
                detail["rejected"] += is_rejected
    result["unknown_food_by_class"] = by_class
    result["mixed_known"] = mixed_known
    result["auc_known_vs"] = by_group
    result["meets_targets"] = reject <= MAX_KNOWN_REJECT and worst_detection >= MIN_UNKNOWN_DETECT
    return result


def save_candidate(state: dict, probe: nn.Linear, threshold: float, path: Path, provenance: dict):
    weights = {name: tensor.clone() for name, tensor in state["unknown_model"].items()}
    prefix = max((name[:-7] for name in weights if name.endswith(".weight") and name.startswith("net.")),
                 key=lambda name: int(name.split(".")[-1]))
    with torch.no_grad():
        weights[prefix + ".weight"][-1:].copy_(probe.weight.detach())
        weights[prefix + ".bias"][-1:].copy_(probe.bias.detach())
    path.parent.mkdir(parents=True, exist_ok=True)
    old_unknown_metrics = {"unknown_auroc", "unknown_detection_rate", "unknown_known_accept_rate"}
    payload = {key: value for key, value in state.items() if key not in old_unknown_metrics}
    payload.update(unknown_model=weights, unknown_threshold=threshold, rejection_training=provenance)
    payload["metrics"] = {key: value for key, value in state.get("metrics", {}).items() if "unknown" not in key}
    torch.save(payload, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--images", type=Path, required=True)
    parser.add_argument("--browser-inputs", type=Path)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--prior-manifest", type=Path, required=True)
    parser.add_argument("--candidate", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--batch-size", type=int, default=8)
    args = parser.parse_args()
    if args.batch_size < 1 or args.candidate.resolve() == args.checkpoint.resolve():
        parser.error("需要正批大小和独立候选权重路径")
    torch.set_num_threads(min(4, os.cpu_count() or 1))
    predictor = DINOv2Predictor(args.checkpoint, torch.device(args.device))
    if predictor.state.get("kind") != "dinov2_hybrid":
        raise ValueError("需要演示版 dinov2_hybrid 权重")
    vocabulary = {zh_name(source) for source in predictor.state["source_classes"]} - {"其他食材"}
    samples = read_manifest(args.manifest, args.images, vocabulary, args.browser_inputs, splits=ALL_SPLITS)
    with args.prior_manifest.open(encoding="utf-8-sig", newline="") as handle:
        prior_rows = list(csv.DictReader(handle))
    prior_hashes = {row["sha256"] for row in prior_rows}
    prior_test_sessions = {row["session"] for row in prior_rows if row["split"] == "test"}
    sets = {part: [sample for sample in samples if sample.split == part] for part in ALL_SPLITS}
    classes = {part: {item for sample in rows for item in sample.unknown_items} for part, rows in sets.items()}
    for part in ALL_SPLITS:
        for other in ALL_SPLITS:
            if part != other and classes[part] & classes[other]:
                raise ValueError("词表外食材出现在多个划分")
    if any(sample.content_hash in prior_hashes for sample in samples):
        raise ValueError("本轮和上轮清单有相同照片")
    if any(sample.photo.group in prior_test_sessions for sample in sets["test"]):
        raise ValueError("本轮测试与上轮测试共用采集批次")
    defaults = float(predictor.state["threshold"]), float(predictor.state["unknown_threshold"])

    training = extract(predictor, sets["train"], args.batch_size)
    probes = fit(training, predictor.unknown_head.net[-1])
    print(f"已用 {len(training.samples)} 张照片完成训练", flush=True)
    calibration = predictions(extract(predictor, sets["calibration"], args.batch_size), probes)
    config = {"A_default": defaults}
    for variant in ("A_calibrated", "B_unknown_output", "C_two_decisions"):
        thresholds, _ = select_thresholds(calibration[variant], defaults, MAX_KNOWN_REJECT, MIN_UNKNOWN_DETECT)
        config[variant] = (defaults[0], stable_threshold(calibration[variant], thresholds[1]))
    print("阈值已锁定，开始测试", flush=True)
    test = predictions(extract(predictor, sets["test"], args.batch_size), probes)

    provenance = {"base_checkpoint_sha256": sha256(args.checkpoint), "manifest_sha256": sha256(args.manifest),
                  "method": "refit final unknown logit, frozen backbone and ingredient head"}
    save_candidate(predictor.state, probes[0], config["B_unknown_output"][1], args.candidate, provenance)
    sample_lookup = {sample.photo.path: sample for sample in samples}
    report = {
        "checkpoint_sha256": sha256(args.checkpoint),
        "candidate_sha256": sha256(args.candidate),
        "manifest_sha256": sha256(args.manifest),
        "device": str(predictor.device),
        "input_mode": "browser JPEG" if args.browser_inputs else "original image",
        "input_hashes": {sample.photo.path.relative_to(args.images.resolve()).as_posix(): sha256(sample.input_path)
                         for sample in samples if sample.photo.status != "unusable"},
        "targets": {"max_known_reject": MAX_KNOWN_REJECT, "min_unknown_detect_each": MIN_UNKNOWN_DETECT},
        "populations": {part: {
            "counts": {status: sum(sample.photo.status == status for sample in rows)
                       for status in ("known", "unknown-food", "non-food", "unusable")},
            "mixed_known": sum(sample.photo.status == "known" and bool(sample.unknown_items) for sample in rows),
            "unknown_items": sorted(classes[part]),
            "sessions": sorted({sample.photo.group for sample in rows})
        } for part, rows in sets.items()},
        "variants": {name: {
            "calibration": locked_metrics(calibration[name], thresholds, sample_lookup),
            "test": locked_metrics(test[name], thresholds, sample_lookup)
        } for name, thresholds in config.items()},
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({name: data["test"] for name, data in report["variants"].items()}, ensure_ascii=False))


if __name__ == "__main__":
    main()
