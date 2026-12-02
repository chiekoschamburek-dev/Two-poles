"""Compare CLS / CLS+mean / CLS+max / CLS+mean+max global heads.

使用已缓存的 features_dinov2_patch.npz，训练相同 MLP，只改输入特征组合，
快速判断 patch max 是否导致真实域过拟合。
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import torch
from sklearn.metrics import average_precision_score, f1_score
from sklearn.preprocessing import StandardScaler
from torch import nn

from foodkit import multilabel
from foodkit.config import DEFAULT_DATA
from foodkit.dinov2_head import MLPHead
from tools.train_global_patch import topk

CACHE = Path("data/cafeteria_web/probe/features_dinov2_patch.npz")
MODES = {
    "cls": lambda x: x[:, :768],
    "cls_mean": lambda x: x[:, :1536],
    "cls_max": lambda x: np.concatenate([x[:, :768], x[:, 1536:2304]], axis=1),
    "cls_mean_max": lambda x: x,
}


def mean_ap(y, p):
    values = [average_precision_score(y[:, i], p[:, i]) for i in range(y.shape[1]) if y[:, i].sum() > 0]
    return float(np.mean(values)) if values else 0.0


def best_f1(y, p):
    best = (0.05, 0.0)
    for t in np.arange(0.05, 0.96, 0.05):
        value = f1_score(y, p >= t, average="micro", zero_division=0)
        if value > best[1]:
            best = (float(t), float(value))
    return best


def train_mode(mode: str, x: np.ndarray, ytr, yval, yte, device, seed=42):
    scaler = StandardScaler()
    xtr = scaler.fit_transform(x["train"]).astype(np.float32)
    xval = scaler.transform(x["val"]).astype(np.float32)
    xte = scaler.transform(x["test"]).astype(np.float32)
    torch.manual_seed(seed)
    np.random.seed(seed)
    pos = ytr.sum(0)
    weights = np.clip((len(ytr) - pos) / np.maximum(pos, 1.0), 1.0, 20.0).astype(np.float32)
    model = MLPHead(xtr.shape[1], 512, 0.3, ytr.shape[1]).to(device)
    loss_fn = nn.BCEWithLogitsLoss(pos_weight=torch.tensor(weights, device=device))
    opt = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=80)
    xt = torch.tensor(xtr, device=device)
    yt = torch.tensor(ytr, device=device)
    xv = torch.tensor(xval, device=device)
    best_map, best_state, patience = -1.0, None, 0
    for epoch in range(80):
        model.train()
        order = torch.randperm(len(xt), device=device)
        for start in range(0, len(order), 256):
            batch = order[start:start + 256]
            opt.zero_grad(set_to_none=True)
            loss = loss_fn(model(xt[batch]), yt[batch])
            loss.backward()
            opt.step()
        sched.step()
        model.eval()
        with torch.inference_mode():
            val_p = torch.sigmoid(model(xv)).cpu().numpy()
        value = mean_ap(yval, val_p)
        if value > best_map:
            best_map, patience = value, 0
            best_state = {key: tensor.detach().cpu().clone() for key, tensor in model.state_dict().items()}
        else:
            patience += 1
            if patience >= 10:
                break
    model.load_state_dict(best_state)
    model.eval()
    with torch.inference_mode():
        test_p = torch.sigmoid(model(torch.tensor(xte, device=device))).cpu().numpy()
    threshold, test_f1 = best_f1(yte, test_p)
    return {
        "mode": mode,
        "dim": int(xtr.shape[1]),
        "val_map": best_map,
        "test_map": mean_ap(yte, test_p),
        "test_f1": float(test_f1),
        "threshold": float(threshold),
        "top1": topk(yte, test_p, 1),
        "top3": topk(yte, test_p, 3),
    }, best_state, scaler


def main() -> None:
    data = np.load(CACHE)
    device = torch.device("cuda:0" if torch.cuda.is_available() else "cpu")
    ytr, yval, yte = data["train_y"], data["val_y"], data["test_y"]
    results = []
    for mode, selector in MODES.items():
        x = {split: selector(data[f"{split}_x"]) for split in ("train", "val", "test")}
        metrics, _, _ = train_mode(mode, x, ytr, yval, yte, device)
        results.append(metrics)
        print(json.dumps(metrics, ensure_ascii=False), flush=True)
    output = Path("runs/ing_dinov2_patch/feature_modes.json")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"wrote {output}")


if __name__ == "__main__":
    main()