"""训练 DINOv2 冻结特征上的 MLP 食材头，并保存可推理的 checkpoint。

前置：先有 `data/cafeteria_web/probe/features_dinov2.npz`（由 tools/probe_pretrained.py 生成）。
产物：`runs/ing_dinov2_mlp/best.pt`（MLP 权重 + scaler + 类别名 + 阈值）与 `metrics.json`。

用法：
    python tools/train_dinov2_head.py
    python tools/train_dinov2_head.py --run runs/ing_dinov2_mlp --seed 42
"""

from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
from sklearn.metrics import average_precision_score, f1_score
from sklearn.preprocessing import StandardScaler

from foodkit import multilabel
from foodkit.config import DEFAULT_DATA
from foodkit.dinov2_head import DINOV2_BACKBONE, DINOV2_SIZE, MLPHead
from foodkit.mapping import zh_name


def mean_ap(y, p):
    vals = [average_precision_score(y[:, i], p[:, i]) for i in range(y.shape[1]) if y[:, i].sum() > 0]
    return float(np.mean(vals))


def choose_threshold(y, p):
    best = (0.05, 0.0)
    for t in np.arange(0.05, 0.96, 0.05):
        f = f1_score(y, p >= t, average="micro", zero_division=0)
        if f > best[1]:
            best = (float(t), float(f))
    return best


def topk(y, p, k):
    order = np.argsort(-p, axis=1)[:, :k]
    hit = 0
    cov = []
    for row in range(len(y)):
        pred = set(order[row].tolist())
        true = set(np.nonzero(y[row])[0].tolist())
        hit += int(bool(pred & true))
        cov.append(len(pred & true) / max(len(true), 1))
    return hit / len(y), float(np.mean(cov))


def predict(model, x, device, batch=256):
    model.eval()
    if isinstance(x, np.ndarray):
        x = torch.tensor(x, device=device)
    out = []
    with torch.inference_mode():
        for i in range(0, len(x), batch):
            out.append(torch.sigmoid(model(x[i:i + batch])).cpu().numpy())
    return np.concatenate(out, axis=0)


def gold_data(seg_dir: Path, names: list[str], csv_path: Path):
    if not csv_path.is_file():
        return None, None
    name2idx = {n: i for i, n in enumerate(names)}
    ys = []
    for r in csv.DictReader(csv_path.open(encoding="utf-8-sig", newline="")):
        vh = str(r["vlm_has_food"]).strip().lower() == "true"
        vset = {x.strip() for x in (r["vlm_ingredients"] or "").split("、") if x.strip()} if vh else set()
        hf = r["human_has_food"].strip().upper()
        gh = (hf == "Y") if hf in ("Y", "N") else vh
        if r["human_ingredients"].strip() or r["human_extra"].strip():
            gh = True
        if not gh:
            gset = set()
        elif r["human_ingredients"].strip():
            gset = {x.strip() for x in r["human_ingredients"].split("、") if x.strip()}
        elif vh:
            gset = set(vset)
        else:
            gset = set()
        if not gset:
            continue
        y = np.zeros(len(names), dtype=np.float32)
        for n in gset:
            if n in name2idx:
                y[name2idx[n]] = 1
        ys.append(y)
    return np.stack(ys), None


def main() -> int:
    parser = argparse.ArgumentParser(description="训练 DINOv2 特征 + MLP 食材头")
    parser.add_argument("--features", type=Path, default=Path("data/cafeteria_web/probe/features_dinov2.npz"))
    parser.add_argument("--run", type=Path, default=Path("runs/ing_dinov2_mlp"))
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA / "foodseg103")
    parser.add_argument("--gold", type=Path, default=Path("data/cafeteria_web/gold100/gold100_reviewed.csv"))
    parser.add_argument("--hidden", type=int, default=512)
    parser.add_argument("--dropout", type=float, default=0.3)
    parser.add_argument("--pos-weight-cap", type=float, default=20.0)
    parser.add_argument("--epochs", type=int, default=80)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    if not args.features.is_file():
        raise SystemExit(f"缺少特征文件 {args.features}；先运行 tools/probe_pretrained.py")
    data = np.load(args.features)
    known_ids = multilabel.load_class_ids(args.data)
    id2en = multilabel.load_class_names(args.data)
    source_classes = [id2en[cid].strip() for cid in known_ids]
    names = [zh_name(name) for name in source_classes]

    scaler = StandardScaler()
    xtr = scaler.fit_transform(data["train_x"]).astype(np.float32)
    xval = scaler.transform(data["val_x"]).astype(np.float32)
    xte = scaler.transform(data["test_x"]).astype(np.float32)
    ytr, yval, yte = data["train_y"], data["val_y"], data["test_y"]

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    pos = ytr.sum(0)
    neg = len(ytr) - pos
    pw = np.clip(neg / np.maximum(pos, 1.0), 1.0, args.pos_weight_cap).astype(np.float32)
    model = MLPHead(xtr.shape[1], args.hidden, args.dropout, len(names)).to(device)
    loss_fn = nn.BCEWithLogitsLoss(pos_weight=torch.tensor(pw, device=device))
    opt = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    xt = torch.tensor(xtr, device=device)
    yt = torch.tensor(ytr, device=device)
    xv = torch.tensor(xval, device=device)

    best_map, best_state, best_epoch, patience = -1.0, None, -1, 0
    for epoch in range(args.epochs):
        model.train()
        perm = torch.randperm(len(xt), device=device)
        for i in range(0, len(xt), 128):
            idx = perm[i:i + 128]
            opt.zero_grad(set_to_none=True)
            loss = loss_fn(model(xt[idx]), yt[idx])
            loss.backward()
            opt.step()
        sched.step()
        pv = predict(model, xv, device)
        vm = mean_ap(yval, pv)
        if vm > best_map:
            best_map, best_epoch, patience = vm, epoch + 1, 0
            best_state = {k: v.detach().clone() for k, v in model.state_dict().items()}
        else:
            patience += 1
            if patience >= 20:
                break
    model.load_state_dict(best_state)
    pv = predict(model, xv, device)
    pt = predict(model, xte, device)
    threshold, val_f1 = choose_threshold(yval, pv)
    metrics = {
        "val_map": best_map,
        "val_micro_f1": val_f1,
        "test_map": mean_ap(yte, pt),
        "test_micro_f1": float(f1_score(yte, pt >= threshold, average="micro", zero_division=0)),
        "test_macro_f1": float(f1_score(yte, pt >= threshold, average="macro", zero_division=0)),
        "threshold": threshold,
        "best_epoch": best_epoch,
        "seed": args.seed,
    }

    gold_y, _ = gold_data(args.data, names, args.gold)
    if gold_y is not None and "gold_x" in data:
        xg = scaler.transform(data["gold_x"]).astype(np.float32)
        pg = predict(model, xg, device)
        gbest_t, gbest_f = choose_threshold(gold_y, pg)
        metrics.update({
            "gold_best_threshold": gbest_t,
            "gold_best_f1": gbest_f,
            "gold_f1_at_val_threshold": float(f1_score(gold_y, pg >= threshold, average="micro", zero_division=0)),
        })
        for k in [1, 3, 5, 10]:
            hit, cov = topk(gold_y, pg, k)
            metrics[f"gold_top{k}_hit"] = hit
            metrics[f"gold_top{k}_coverage"] = cov

    args.run.mkdir(parents=True, exist_ok=True)
    payload = {
        "kind": "dinov2_mlp",
        "backbone": DINOV2_BACKBONE,
        "input_size": DINOV2_SIZE,
        "hidden": args.hidden,
        "dropout": args.dropout,
        "class_names": names,
        "source_classes": source_classes,
        "scaler_mean": scaler.mean_.tolist(),
        "scaler_scale": scaler.scale_.tolist(),
        "threshold": threshold,
        "metrics": metrics,
        "model": model.state_dict(),
    }
    torch.save(payload, args.run / "best.pt")
    (args.run / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(metrics, ensure_ascii=False, indent=2))
    print(f"checkpoint: {args.run / 'best.pt'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())