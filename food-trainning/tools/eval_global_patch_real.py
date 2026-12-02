"""Evaluate the CLS + patch-pooled global head on the combined real-domain set.

需要先运行：
    python -m tools.train_global_patch
    python -m tools.eval_global_variants   # 生成 global_scores.json 与 split/GT

用法：
    python -m tools.eval_global_patch_real
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch
from PIL import Image

from foodkit.dinov2_head import DINOV2_SIZE, MLPHead, build_transform, load_backbone
from tools.eval_global_variants import best_threshold, mean_ap, prf, routed, topk


def extract_probabilities(args: argparse.Namespace) -> tuple[dict, list[dict]]:
    device = torch.device(args.device)
    payload = json.loads(Path(args.global_scores).read_text(encoding="utf-8"))
    state = torch.load(Path(args.checkpoint), map_location="cpu", weights_only=True)
    feature_mode = state.get("feature_mode", "cls_mean_max")
    source_names = [name.strip() for name in payload["source_names"]]
    if [name.strip() for name in state["source_classes"]] != source_names:
        raise ValueError("patch head 与 global_scores 的类别顺序不一致")
    model = MLPHead(int(state["metrics"]["feature_dim"]), int(state["hidden"]),
                    float(state["dropout"]), len(source_names)).to(device)
    model.load_state_dict(state["model"])
    model.eval()
    mean = np.asarray(state["scaler_mean"], dtype=np.float64)
    scale = np.asarray(state["scaler_scale"], dtype=np.float64)
    backbone = load_backbone(device)
    transform = build_transform(DINOV2_SIZE)

    for number, item in enumerate(payload["items"], 1):
        with Image.open(item["path"]) as image:
            tensor = transform(image.convert("RGB")).unsqueeze(0).to(device)
        with torch.inference_mode():
            cls = backbone(tensor).float().cpu().numpy()[0]
            tokens = backbone.forward_features(tensor)
            patches = tokens[:, backbone.num_prefix_tokens:, :].float()
            mean_feature = patches.mean(1).cpu().numpy()[0]
            max_feature = patches.amax(1).cpu().numpy()[0]
        if feature_mode == "cls":
            feature = cls
        elif feature_mode == "cls_mean":
            feature = np.concatenate([cls, mean_feature])
        elif feature_mode == "cls_max":
            feature = np.concatenate([cls, max_feature])
        else:
            feature = np.concatenate([cls, mean_feature, max_feature])
        feature = (feature.astype(np.float64) - mean) / scale
        with torch.inference_mode():
            logits = model(torch.tensor(feature, dtype=torch.float32, device=device).unsqueeze(0))
            probabilities = torch.sigmoid(logits).cpu().numpy()[0]
        item["patch_probabilities"] = probabilities.tolist()
        if number % 10 == 0 or number == len(payload["items"]):
            print(f"[{number}/{len(payload['items'])}] {item['id']}", flush=True)
    return payload, payload["items"]


def evaluate(payload: dict, items: list[dict], output: Path) -> None:
    source_names = payload["source_names"]
    source_category = payload["source_category"]
    calibration = [item for item in items if item["split"] == "calibration"]
    test = [item for item in items if item["split"] == "test"]
    y_cal = np.zeros((len(calibration), len(source_names)), dtype=np.float32)
    y_test = np.zeros((len(test), len(source_names)), dtype=np.float32)
    for row, item in enumerate(calibration):
        y_cal[row, item["gt"]] = 1
    for row, item in enumerate(test):
        y_test[row, item["gt"]] = 1
    supports_cal = np.asarray([item["local_top2"] for item in calibration], dtype=np.float32)
    supports_test = np.asarray([item["local_top2"] for item in test], dtype=np.float32)

    signals = {}
    for name in ("full", "tta"):
        if name == "tta":
            cal_values = [item["tta"] for item in calibration]
            test_values = [item["tta"] for item in test]
        else:
            cal_values = [item["probabilities"][name] for item in calibration]
            test_values = [item["probabilities"][name] for item in test]
        signals[name] = (
            np.asarray(cal_values, dtype=np.float32),
            np.asarray(test_values, dtype=np.float32),
        )
    signals["p2"] = (
        np.asarray([item["patch_probabilities"] for item in calibration], dtype=np.float32),
        np.asarray([item["patch_probabilities"] for item in test], dtype=np.float32),
    )
    for base in ("full", "tta", "p2"):
        for mode, threshold in (("soft", 0.0), ("mask", 0.9)):
            cal_p, test_p = signals[base]
            signals[f"{base}+{mode}{threshold:g}"] = (
                routed(cal_p, supports_cal, source_category, mode, threshold),
                routed(test_p, supports_test, source_category, mode, threshold),
            )

    print("\n== global fine-head comparison (test split) ==")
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
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nwrote {output}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, default=Path("runs/ing_dinov2_patch/best.pt"))
    parser.add_argument("--global-scores", type=Path, default=Path("runs/global-variants/global_scores.json"))
    parser.add_argument("--scores-only", type=Path, default=None)
    parser.add_argument("--scores-output", type=Path, default=Path("runs/global-variants/global_patch_scores.json"))
    parser.add_argument("--metrics-output", type=Path, default=Path("runs/global-variants/global_patch_metrics.json"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    args = parser.parse_args()
    if args.scores_only:
        payload = json.loads(args.scores_only.read_text(encoding="utf-8"))
        evaluate(payload, payload["items"], args.metrics_output)
        return
    payload, items = extract_probabilities(args)
    payload["items"] = items
    args.scores_output.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {args.scores_output}")
    evaluate(payload, items, args.metrics_output)


if __name__ == "__main__":
    main()