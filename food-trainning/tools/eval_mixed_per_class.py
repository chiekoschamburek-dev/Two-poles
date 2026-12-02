"""Per-class threshold calibration and hard-negative analysis for the mixed head."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch
from sklearn.metrics import f1_score

from foodkit.dinov2_head import MLPHead
from tools.train_global_patch import topk


def predict(model, x, device):
    model.eval()
    with torch.inference_mode():
        return torch.sigmoid(model(torch.tensor(x, dtype=torch.float32, device=device))).cpu().numpy()


def prf(y, p, thresholds):
    predicted = p >= np.asarray(thresholds)[None, :]
    tp = int(np.sum(predicted & (y == 1)))
    fp = int(np.sum(predicted & (y == 0)))
    fn = int(np.sum(~predicted & (y == 1)))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return precision, recall, f1


def best_global_threshold(y, p):
    best = (0.05, 0.0)
    for threshold in np.arange(0.05, 0.96, 0.05):
        value = f1_score(y, p >= threshold, average="micro", zero_division=0)
        if value > best[1]:
            best = (float(threshold), float(value))
    return best[0]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, default=Path("runs/ing_dinov2_mixed_cls_mean/best.pt"))
    parser.add_argument("--real-cache", type=Path,
                        default=Path("data/cafeteria_web/probe/features_real_global.npz"))
    parser.add_argument("--output", type=Path, default=Path("runs/ing_dinov2_mixed_cls_mean/per_class.json"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    args = parser.parse_args()

    device = torch.device(args.device)
    state = torch.load(args.checkpoint, map_location="cpu", weights_only=True)
    if state.get("feature_mode") != "cls_mean":
        raise ValueError("需要 cls_mean checkpoint")
    real = np.load(args.real_cache)
    mean = np.asarray(state["scaler_mean"], dtype=np.float64)
    scale = np.asarray(state["scaler_scale"], dtype=np.float64)

    def normalize(x):
        return (x.astype(np.float64) - mean) / scale

    feature_dim = int(state.get("feature_dim") or state["metrics"].get("feature_dim")
                      or len(state["scaler_mean"]))
    model = MLPHead(feature_dim, int(state["hidden"]),
                    float(state["dropout"]), len(state["source_classes"])).to(device)
    model.load_state_dict(state["model"])

    xr_train = normalize(real["real_train_x"])
    xr_val = normalize(real["real_val_x"])
    xr_test = normalize(real["real_test_x"])
    yr_val, yr_test = real["real_val_y"], real["real_test_y"]
    p_train = predict(model, xr_train, device)
    p_val = predict(model, xr_val, device)
    p_test = predict(model, xr_test, device)

    global_threshold = best_global_threshold(yr_val, p_val)
    per_class = []
    for index in range(yr_val.shape[1]):
        y = yr_val[:, index]
        if y.sum() == 0:
            per_class.append(global_threshold)
            continue
        best = (global_threshold, -1.0)
        for threshold in np.arange(0.05, 0.96, 0.05):
            value = f1_score(y, p_val[:, index] >= threshold, zero_division=0)
            if value > best[1]:
                best = (float(threshold), float(value))
        per_class.append(best[0])

    global_metrics = prf(yr_test, p_test, np.full(yr_test.shape[1], global_threshold))
    class_metrics = prf(yr_test, p_test, np.asarray(per_class))
    report = {
        "global_threshold": global_threshold,
        "per_class_thresholds": {state["source_classes"][i]: float(per_class[i])
                                 for i in range(len(per_class))},
        "global_test": dict(zip(("precision", "recall", "f1"), global_metrics)),
        "per_class_test": dict(zip(("precision", "recall", "f1"), class_metrics)),
        "top1": topk(yr_test, p_test, 1),
        "top3": topk(yr_test, p_test, 3),
    }

    # Hard negatives: original real train rows only.
    keys = real["real_train_keys"].astype(str)
    orig = np.asarray([key.endswith("#orig") for key in keys])
    y_train = real["real_train_y"][orig]
    p_orig = p_train[orig]
    hard = []
    for index, name in enumerate(state["source_classes"]):
        fp = int(np.sum((p_orig[:, index] >= global_threshold) & (y_train[:, index] == 0)))
        tp = int(np.sum((p_orig[:, index] >= global_threshold) & (y_train[:, index] == 1)))
        hard.append({"class": name, "fp": fp, "tp": tp})
    hard.sort(key=lambda row: row["fp"], reverse=True)
    report["hard_negative_top"] = hard[:20]

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: report[key] for key in ("global_threshold", "global_test", "per_class_test")},
                     ensure_ascii=False, indent=2))
    print("hard negatives:", json.dumps(hard[:10], ensure_ascii=False))
    print(f"wrote {args.output}")


if __name__ == "__main__":
    main()