"""Train the 95-class grouped global head: 94 known classes + unknown.

10 个肉类细类合并成“肉类”超级类；unknown 作为第 95 类，
用 FoodSeg103 unknown_train 训练、unknown_eval 评估开集检测。
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch
from sklearn.metrics import f1_score, roc_auc_score
from sklearn.preprocessing import StandardScaler
from torch import nn

from foodkit.dinov2_head import MLPHead
from foodkit.mapping import category_of
from tools.train_global_patch import mean_ap, split_data, topk


def group_labels(y: np.ndarray, old_to_new: dict[int, int], num_classes: int) -> np.ndarray:
    out = np.zeros((len(y), num_classes), dtype=np.float32)
    for old, new in old_to_new.items():
        out[:, new] = np.maximum(out[:, new], y[:, old])
    return out


def predict(model, x, device):
    model.eval()
    with torch.inference_mode():
        return torch.sigmoid(model(torch.tensor(x, dtype=torch.float32, device=device))).cpu().numpy()


def prf(y, p, threshold):
    predicted = p >= threshold
    tp = int(np.sum(predicted & (y == 1)))
    fp = int(np.sum(predicted & (y == 0)))
    fn = int(np.sum(~predicted & (y == 1)))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return precision, recall, f1


def best_threshold(y, p):
    best = (0.05, 0.0)
    for threshold in np.arange(0.05, 0.96, 0.05):
        value = f1_score(y, p >= threshold, average="micro", zero_division=0)
        if value > best[1]:
            best = (float(threshold), float(value))
    return best[0]


def evaluate(name, model, x, y, cal_x, cal_y, device):
    p = predict(model, x, device)
    cal_p = predict(model, cal_x, device)
    threshold = best_threshold(cal_y, cal_p)
    precision, recall, f1 = prf(y, p, threshold)
    result = {
        "mean_ap": mean_ap(y, p), "threshold": threshold,
        "precision": precision, "recall": recall, "f1": f1,
        "top1": topk(y, p, 1), "top3": topk(y, p, 3),
    }
    print(name, json.dumps(result, ensure_ascii=False), flush=True)
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--foodseg-cache", type=Path,
                        default=Path("data/cafeteria_web/probe/features_dinov2_patch.npz"))
    parser.add_argument("--foodseg-aug", type=Path,
                        default=Path("data/cafeteria_web/probe/features_foodseg_aug.npz"))
    parser.add_argument("--real-cache", type=Path,
                        default=Path("data/cafeteria_web/probe/features_real_global.npz"))
    parser.add_argument("--unknown-cache", type=Path,
                        default=Path("data/cafeteria_web/probe/features_unknown_global.npz"))
    parser.add_argument("--run", type=Path, default=Path("runs/ing_dinov2_grouped95"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--epochs", type=int, default=80)
    parser.add_argument("--real-repeat", type=int, default=8)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    device = torch.device(args.device)
    foodseg = np.load(args.foodseg_cache)
    aug = np.load(args.foodseg_aug)
    real = np.load(args.real_cache)
    unknown = np.load(args.unknown_cache)
    _, source_names = split_data(Path("data/foodseg103"))

    meat_old = [i for i, name in enumerate(source_names) if category_of(name) == "肉类"]
    nonmeat_old = [i for i in range(len(source_names)) if i not in meat_old]
    group_names = [source_names[i] for i in nonmeat_old] + ["肉类"]
    old_to_new = {old: new for new, old in enumerate(nonmeat_old)}
    meat_new = len(nonmeat_old)
    for old in meat_old:
        old_to_new[old] = meat_new
    unknown_index = len(group_names)
    num_classes = unknown_index + 1
    print(f"known={len(group_names)} unknown_index={unknown_index} total={num_classes}", flush=True)

    # FoodSeg train original + augmented.
    fs_train_x = np.concatenate([foodseg["train_x"][:, :1536], aug["foodseg_aug_x"][:, :1536]])
    fs_train_y = group_labels(np.concatenate([foodseg["train_y"], aug["foodseg_aug_y"]]),
                              old_to_new, num_classes)
    fs_val_x = foodseg["val_x"][:, :1536]
    fs_val_y = group_labels(foodseg["val_y"], old_to_new, num_classes)
    fs_test_x = foodseg["test_x"][:, :1536]
    fs_test_y = group_labels(foodseg["test_y"], old_to_new, num_classes)

    real_train_x = np.tile(real["real_train_x"], (args.real_repeat, 1))
    real_train_y = group_labels(np.tile(real["real_train_y"], (args.real_repeat, 1)),
                                old_to_new, num_classes)
    real_val_x, real_test_x = real["real_val_x"], real["real_test_x"]
    real_val_y = group_labels(real["real_val_y"], old_to_new, num_classes)
    real_test_y = group_labels(real["real_test_y"], old_to_new, num_classes)

    unknown_train_x = unknown["unknown_train_x"]
    unknown_train_y = np.zeros((len(unknown_train_x), num_classes), dtype=np.float32)
    unknown_train_y[:, unknown_index] = 1.0
    unknown_eval_x = unknown["unknown_eval_x"]

    train_x = np.concatenate([fs_train_x, real_train_x, unknown_train_x]).astype(np.float32)
    train_y = np.concatenate([fs_train_y, real_train_y, unknown_train_y]).astype(np.float32)
    order = np.random.default_rng(args.seed).permutation(len(train_x))
    train_x, train_y = train_x[order], train_y[order]
    print(f"train total={len(train_x)} (unknown={len(unknown_train_x)})", flush=True)

    scaler = StandardScaler()
    xtr = scaler.fit_transform(train_x).astype(np.float32)
    xf_val = scaler.transform(fs_val_x).astype(np.float32)
    xf_test = scaler.transform(fs_test_x).astype(np.float32)
    xr_val = scaler.transform(real_val_x).astype(np.float32)
    xr_test = scaler.transform(real_test_x).astype(np.float32)
    xu_eval = scaler.transform(unknown_eval_x).astype(np.float32)

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    pos = train_y.sum(0)
    weights = np.clip((len(train_y) - pos) / np.maximum(pos, 1.0), 1.0, 20.0).astype(np.float32)
    model = MLPHead(xtr.shape[1], 512, 0.3, num_classes).to(device)
    loss_fn = nn.BCEWithLogitsLoss(pos_weight=torch.tensor(weights, device=device))
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=args.epochs)
    xt = torch.tensor(xtr, device=device)
    yt = torch.tensor(train_y, device=device)
    xrv = torch.tensor(xr_val, device=device)

    best_score, best_state, patience = -1.0, None, 0
    for epoch in range(args.epochs):
        model.train()
        order = torch.randperm(len(xt), device=device)
        for start in range(0, len(order), 256):
            batch = order[start:start + 256]
            optimizer.zero_grad(set_to_none=True)
            loss = loss_fn(model(xt[batch]), yt[batch])
            loss.backward()
            optimizer.step()
        scheduler.step()
        real_p = predict(model, xr_val, device)
        real_ap = mean_ap(real_val_y, real_p)
        fs_p = predict(model, xf_val, device)
        fs_ap = mean_ap(fs_val_y, fs_p)
        score = real_ap + 0.1 * fs_ap
        if score > best_score:
            best_score, patience = score, 0
            best_state = {key: tensor.detach().cpu().clone() for key, tensor in model.state_dict().items()}
        else:
            patience += 1
            if patience >= 10:
                print(f"early stop at epoch {epoch + 1}", flush=True)
                break
        if (epoch + 1) % 10 == 0:
            print(f"epoch {epoch + 1}: real_ap={real_ap:.4f} foodseg_ap={fs_ap:.4f}", flush=True)

    model.load_state_dict(best_state)
    metrics = {
        "foodseg_test": evaluate("foodseg_test", model, xf_test, fs_test_y, xf_val, fs_val_y, device),
        "real_test": evaluate("real_test", model, xr_test, real_test_y, xr_val, real_val_y, device),
    }

    known_scores = predict(model, xf_val, device)[:, unknown_index]
    unknown_scores = predict(model, xu_eval, device)[:, unknown_index]
    threshold = float(np.percentile(known_scores, 95))
    metrics["unknown"] = {
        "threshold_95_known_accept": threshold,
        "known_accept_rate": float(np.mean(known_scores <= threshold)),
        "unknown_detection_rate": float(np.mean(unknown_scores > threshold)),
        "auroc": float(roc_auc_score([0] * len(known_scores) + [1] * len(unknown_scores),
                                     np.concatenate([known_scores, unknown_scores]))),
    }
    print("unknown", json.dumps(metrics["unknown"], ensure_ascii=False), flush=True)

    args.run.mkdir(parents=True, exist_ok=True)
    torch.save({
        "kind": "dinov2_grouped95_cls_mean",
        "feature_mode": "cls_mean",
        "feature_dim": int(xtr.shape[1]),
        "class_names": group_names + ["unknown"],
        "source_classes": group_names + ["unknown"],
        "group_map": old_to_new,
        "unknown_index": unknown_index,
        "scaler_mean": torch.tensor(scaler.mean_, dtype=torch.float32),
        "scaler_scale": torch.tensor(scaler.scale_, dtype=torch.float32),
        "model": best_state,
        "metrics": metrics,
        "hidden": 512,
        "dropout": 0.3,
    }, args.run / "best.pt")
    (args.run / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"checkpoint: {args.run / 'best.pt'}")


if __name__ == "__main__":
    main()