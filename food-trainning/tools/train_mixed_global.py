"""Domain-mixed global head: FoodSeg103 + real-domain CLS+patch-mean features.

训练：
- FoodSeg103 train 原图 + 一张增强图（翻转/颜色/裁剪轮流）
- 真实域 train 原图 + 翻转 + 颜色 + 裁剪，重复多次提高域权重
验证：
- 真实域 val 为主，FoodSeg103 val 辅助早停
测试：
- FoodSeg103 test 与真实域 test 分别报告
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch
from sklearn.metrics import average_precision_score, f1_score
from sklearn.preprocessing import StandardScaler
from torch import nn

from foodkit.dinov2_head import MLPHead
from tools.train_global_patch import mean_ap, split_data, topk


def prf(y: np.ndarray, p: np.ndarray, threshold: float) -> tuple[float, float, float]:
    predicted = p >= threshold
    tp = int(np.sum(predicted & (y == 1)))
    fp = int(np.sum(predicted & (y == 0)))
    fn = int(np.sum(~predicted & (y == 1)))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return precision, recall, f1


def best_threshold(y: np.ndarray, p: np.ndarray) -> tuple[float, float]:
    best = (0.05, 0.0)
    for threshold in np.arange(0.05, 0.96, 0.05):
        value = f1_score(y, p >= threshold, average="micro", zero_division=0)
        if value > best[1]:
            best = (float(threshold), float(value))
    return best


def predict(model: nn.Module, x: torch.Tensor, batch: int = 256) -> np.ndarray:
    model.eval()
    outputs = []
    with torch.inference_mode():
        for start in range(0, len(x), batch):
            outputs.append(torch.sigmoid(model(x[start:start + batch])).cpu().numpy())
    return np.concatenate(outputs, axis=0)


def load_checkpoint_metrics(path: Path, x: np.ndarray, y: np.ndarray, device) -> dict:
    state = torch.load(path, map_location="cpu", weights_only=True)
    mode = state.get("feature_mode", "cls_mean_max")
    if mode != "cls_mean":
        raise ValueError(f"expected cls_mean checkpoint, got {mode}")
    mean = np.asarray(state["scaler_mean"], dtype=np.float64)
    scale = np.asarray(state["scaler_scale"], dtype=np.float64)
    tensor = torch.tensor((x.astype(np.float64) - mean) / scale, dtype=torch.float32, device=device)
    model = MLPHead(int(state["metrics"]["feature_dim"]), int(state["hidden"]),
                    float(state["dropout"]), len(state["source_classes"])).to(device)
    model.load_state_dict(state["model"])
    p = predict(model, tensor)
    return {"model": model, "p": p, "mean": mean, "scale": scale}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--foodseg-cache", type=Path,
                        default=Path("data/cafeteria_web/probe/features_dinov2_patch.npz"))
    parser.add_argument("--foodseg-aug", type=Path,
                        default=Path("data/cafeteria_web/probe/features_foodseg_aug.npz"))
    parser.add_argument("--real-cache", type=Path,
                        default=Path("data/cafeteria_web/probe/features_real_global.npz"))
    parser.add_argument("--baseline-checkpoint", type=Path, default=Path("runs/ing_dinov2_patch_cls_mean/best.pt"))
    parser.add_argument("--run", type=Path, default=Path("runs/ing_dinov2_mixed_cls_mean"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--hidden", type=int, default=512)
    parser.add_argument("--dropout", type=float, default=0.3)
    parser.add_argument("--epochs", type=int, default=80)
    parser.add_argument("--real-repeat", type=int, default=8)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    device = torch.device(args.device)
    foodseg = np.load(args.foodseg_cache)
    aug = np.load(args.foodseg_aug)
    real = np.load(args.real_cache)
    splits, source_classes = split_data(Path("data/foodseg103"))

    foodseg_train_x = np.concatenate([
        foodseg["train_x"][:, :1536],
        aug["foodseg_aug_x"][:, :1536],
    ], axis=0)
    foodseg_train_y = np.concatenate([foodseg["train_y"], aug["foodseg_aug_y"]], axis=0)
    real_train_x = np.tile(real["real_train_x"], (args.real_repeat, 1))
    real_train_y = np.tile(real["real_train_y"], (args.real_repeat, 1))
    train_x = np.concatenate([foodseg_train_x, real_train_x], axis=0).astype(np.float32)
    train_y = np.concatenate([foodseg_train_y, real_train_y], axis=0).astype(np.float32)
    order = np.random.default_rng(args.seed).permutation(len(train_x))
    train_x, train_y = train_x[order], train_y[order]
    print(f"train: foodseg={len(foodseg_train_x)} real(repeat {args.real_repeat})={len(real_train_x)} total={len(train_x)}")

    scaler = StandardScaler()
    xtr = scaler.fit_transform(train_x).astype(np.float32)
    xf_val = scaler.transform(foodseg["val_x"][:, :1536]).astype(np.float32)
    xf_test = scaler.transform(foodseg["test_x"][:, :1536]).astype(np.float32)
    xr_val = scaler.transform(real["real_val_x"]).astype(np.float32)
    xr_test = scaler.transform(real["real_test_x"]).astype(np.float32)
    yf_val, yf_test = foodseg["val_y"], foodseg["test_y"]
    yr_val, yr_test = real["real_val_y"], real["real_test_y"]

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    pos = train_y.sum(0)
    weights = np.clip((len(train_y) - pos) / np.maximum(pos, 1.0), 1.0, 20.0).astype(np.float32)
    model = MLPHead(xtr.shape[1], args.hidden, args.dropout, len(source_classes)).to(device)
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
        real_val_p = predict(model, xrv)
        real_ap = mean_ap(yr_val, real_val_p)
        foodseg_val_p = predict(model, torch.tensor(xf_val, device=device))
        foodseg_ap = mean_ap(yf_val, foodseg_val_p)
        score = real_ap + 0.1 * foodseg_ap
        if score > best_score:
            best_score, patience = score, 0
            best_state = {key: tensor.detach().cpu().clone() for key, tensor in model.state_dict().items()}
        else:
            patience += 1
            if patience >= 10:
                print(f"early stop at epoch {epoch + 1}", flush=True)
                break
        if (epoch + 1) % 10 == 0:
            print(f"epoch {epoch + 1}: real_ap={real_ap:.4f} foodseg_ap={foodseg_ap:.4f}", flush=True)

    model.load_state_dict(best_state)
    model.eval()
    metrics = {}
    for name, x, y in (("foodseg_test", xf_test, yf_test), ("real_test", xr_test, yr_test)):
        p = predict(model, torch.tensor(x, device=device))
        cal_x, cal_y = (xf_val, yf_val) if name == "foodseg_test" else (xr_val, yr_val)
        cal_p = predict(model, torch.tensor(cal_x, device=device))
        threshold, _ = best_threshold(cal_y, cal_p)
        precision, recall, f1 = prf(y, p, threshold)
        top1, _ = topk(y, p, 1)
        top3, _ = topk(y, p, 3)
        metrics[name] = {
            "mean_ap": mean_ap(y, p), "threshold": threshold,
            "precision": precision, "recall": recall, "f1": f1,
            "top1": top1, "top3": top3,
        }
        print(name, json.dumps(metrics[name], ensure_ascii=False), flush=True)

    # 直接用 FoodSeg-only cls_mean checkpoint 在真实 test 上做基线对比。
    baseline = load_checkpoint_metrics(args.baseline_checkpoint, real["real_test_x"], yr_test, device)
    base_p = baseline["p"]
    baseline_val = torch.tensor((xr_val.astype(np.float64) - baseline["mean"]) / baseline["scale"],
                                dtype=torch.float32, device=device)
    base_threshold, _ = best_threshold(yr_val, predict(baseline["model"], baseline_val))
    base_precision, base_recall, base_f1 = prf(yr_test, base_p, base_threshold)
    baseline_metrics = {
        "mean_ap": mean_ap(yr_test, base_p), "threshold": base_threshold,
        "precision": base_precision, "recall": base_recall, "f1": base_f1,
        "top1": topk(yr_test, base_p, 1)[0], "top3": topk(yr_test, base_p, 3)[0],
    }
    print("baseline_real_test", json.dumps(baseline_metrics, ensure_ascii=False), flush=True)

    args.run.mkdir(parents=True, exist_ok=True)
    torch.save({
        "kind": "dinov2_mixed_cls_mean_mlp",
        "feature_mode": "cls_mean",
        "feature_dim": int(xtr.shape[1]),
        "backbone": "vit_base_patch14_dinov2.lvd142m",
        "input_size": 336,
        "class_names": source_classes,
        "source_classes": source_classes,
        "scaler_mean": torch.tensor(scaler.mean_, dtype=torch.float32),
        "scaler_scale": torch.tensor(scaler.scale_, dtype=torch.float32),
        "model": best_state,
        "metrics": metrics,
        "baseline_real_test": baseline_metrics,
        "hidden": args.hidden,
        "dropout": args.dropout,
        "real_repeat": args.real_repeat,
    }, args.run / "best.pt")
    (args.run / "metrics.json").write_text(json.dumps({
        "metrics": metrics, "baseline_real_test": baseline_metrics,
        "real_repeat": args.real_repeat,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"checkpoint: {args.run / 'best.pt'}")


if __name__ == "__main__":
    main()