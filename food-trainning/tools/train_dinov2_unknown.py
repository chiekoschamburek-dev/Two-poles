"""DINOv2 冻结特征 + 104 类 MLP（103 食材 + 未收录）。

流程：
1. 读取已缓存的 FoodSeg103 已知特征（features_dinov2.npz）；
2. 抽取 unknown_train（1,760 张 / 44 类）与 unknown_eval（1,610 张 / 23 类）的 DINOv2 特征；
3. 训练 104 类 MLP（known + unknown，pos_weight clamp 1–20）；
4. 在 FoodSeg103 val 上按 95% 已知接受选开集阈值，在 unknown_eval 上测 AUROC / 未知检出；
5. 保存 runs/ing_dinov2_unknown/best.pt（含 scaler/类别名/阈值/指标）。

用法：
    python tools/train_dinov2_unknown.py
"""

from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
from PIL import Image
from sklearn.metrics import average_precision_score, f1_score, roc_auc_score
from sklearn.preprocessing import StandardScaler
from torch.utils.data import DataLoader, Dataset

from foodkit import multilabel
from foodkit.config import DEFAULT_DATA
from foodkit.dinov2_head import DINOV2_BACKBONE, DINOV2_SIZE, MLPHead, build_transform, load_backbone
from foodkit.engine import get_device
from foodkit.mapping import zh_name

ROOT = Path("data/cafeteria_web")
PROBE = ROOT / "probe"
PROBE.mkdir(parents=True, exist_ok=True)
UNKNOWN_INDEX = 103


class ImageSet(Dataset):
    def __init__(self, paths, transform):
        self.paths = [Path(p) for p in paths]
        self.transform = transform

    def __len__(self):
        return len(self.paths)

    def __getitem__(self, i):
        with Image.open(self.paths[i]) as im:
            return self.transform(im.convert("RGB")), i


def extract(paths, device, batch=16, workers=4):
    backbone = load_backbone(device)
    transform = build_transform(DINOV2_SIZE)
    ds = ImageSet(paths, transform)
    dl = DataLoader(ds, batch_size=batch, num_workers=workers, pin_memory=True)
    feats = np.zeros((len(paths), 768), dtype=np.float32)
    with torch.inference_mode(), torch.autocast(device_type=device.type, dtype=torch.float16,
                                                 enabled=device.type == "cuda"):
        for x, idx in dl:
            x = x.to(device, non_blocking=True)
            feats[idx.numpy()] = backbone(x).float().cpu().numpy()
    del backbone
    torch.cuda.empty_cache()
    return feats


def unknown_train_data(data_dir: Path, device):
    cache = PROBE / "features_dinov2_unknown_train.npz"
    if cache.is_file():
        d = np.load(cache)
        return d["x"], d["y"]
    labels = json.loads((data_dir / "unknown_train" / "labels.json").read_text(encoding="utf-8"))
    keys = sorted(labels)
    paths = [data_dir / "unknown_train" / "images" / f"{k}.jpg" for k in keys]
    print(f"extract unknown_train {len(paths)} images", flush=True)
    x = extract(paths, device)
    y = np.zeros((len(paths), UNKNOWN_INDEX + 1), dtype=np.float32)
    y[:, UNKNOWN_INDEX] = 1.0
    np.savez_compressed(cache, x=x, y=y)
    return x, y


def unknown_eval_data(data_dir: Path, device):
    cache = PROBE / "features_dinov2_unknown_eval.npz"
    if cache.is_file():
        return np.load(cache)["x"]
    info = json.loads((data_dir / "unknown_eval.json").read_text(encoding="utf-8"))
    paths = [Path(p) for p in info["images"]]
    missing = [p for p in paths if not p.is_file()]
    if missing:
        raise SystemExit(f"unknown_eval 有 {len(missing)} 张不存在，例如 {missing[0]}")
    print(f"extract unknown_eval {len(paths)} images ({len(info['classes'])} classes)", flush=True)
    x = extract(paths, device)
    np.savez_compressed(cache, x=x)
    return x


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


def gold_data(names, csv_path: Path):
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
    return np.stack(ys)


def main() -> int:
    parser = argparse.ArgumentParser(description="DINOv2 + MLP 104 类（含未收录）")
    parser.add_argument("--features", type=Path, default=PROBE / "features_dinov2.npz")
    parser.add_argument("--run", type=Path, default=Path("runs/ing_dinov2_unknown"))
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA / "foodseg103")
    parser.add_argument("--gold", type=Path, default=ROOT / "gold100" / "gold100_reviewed.csv")
    parser.add_argument("--hidden", type=int, default=512)
    parser.add_argument("--dropout", type=float, default=0.3)
    parser.add_argument("--pos-weight-cap", type=float, default=20.0)
    parser.add_argument("--epochs", type=int, default=80)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--device", default="auto")
    args = parser.parse_args()

    device = get_device(args.device)
    known = np.load(args.features)
    if not args.gold.is_file():
        raise SystemExit(f"缺少 gold100 标注：{args.gold}")
    known_ids = multilabel.load_class_ids(args.data)
    id2en = multilabel.load_class_names(args.data)
    source_classes = [id2en[cid].strip() for cid in known_ids]
    names = [zh_name(name) for name in source_classes]

    xtr = known["train_x"].astype(np.float32)
    ytr = np.concatenate([known["train_y"], np.zeros((len(known["train_y"]), 1), np.float32)], axis=1)
    xval = known["val_x"].astype(np.float32)
    yval = np.concatenate([known["val_y"], np.zeros((len(known["val_y"]), 1), np.float32)], axis=1)
    xte = known["test_x"].astype(np.float32)
    yte = np.concatenate([known["test_y"], np.zeros((len(known["test_y"]), 1), np.float32)], axis=1)
    xtr_gold = known["gold_x"].astype(np.float32)
    yg = gold_data(names, args.gold)

    xunk, yunk = unknown_train_data(args.data, device)
    xeval = unknown_eval_data(args.data, device)

    scaler = StandardScaler()
    xtr = scaler.fit_transform(xtr).astype(np.float32)
    xval = scaler.transform(xval).astype(np.float32)
    xte = scaler.transform(xte).astype(np.float32)
    xtr_gold = scaler.transform(xtr_gold).astype(np.float32)
    xunk = scaler.transform(xunk).astype(np.float32)
    xeval = scaler.transform(xeval).astype(np.float32)

    X = np.concatenate([xtr, xunk], axis=0)
    Y = np.concatenate([ytr, yunk], axis=0)
    print(f"train known={len(xtr)} unknown={len(xunk)} total={len(X)} classes={Y.shape[1]}", flush=True)

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    pos = Y.sum(0)
    neg = len(Y) - pos
    pw = np.clip(neg / np.maximum(pos, 1.0), 1.0, args.pos_weight_cap).astype(np.float32)
    model = MLPHead(X.shape[1], args.hidden, args.dropout, Y.shape[1]).to(device)
    loss_fn = nn.BCEWithLogitsLoss(pos_weight=torch.tensor(pw, device=device))
    opt = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    xt = torch.tensor(X, device=device)
    yt = torch.tensor(Y, device=device)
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
        vm = mean_ap(yval[:, :UNKNOWN_INDEX], pv[:, :UNKNOWN_INDEX])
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
    pg = predict(model, xtr_gold, device)
    pe = predict(model, xeval, device)

    threshold, val_f1 = choose_threshold(yval[:, :UNKNOWN_INDEX], pv[:, :UNKNOWN_INDEX])
    metrics = {
        "val_map": best_map,
        "val_micro_f1": val_f1,
        "test_map": mean_ap(yte[:, :UNKNOWN_INDEX], pt[:, :UNKNOWN_INDEX]),
        "test_micro_f1": float(f1_score(yte[:, :UNKNOWN_INDEX], pt[:, :UNKNOWN_INDEX] >= threshold,
                                        average="micro", zero_division=0)),
        "test_macro_f1": float(f1_score(yte[:, :UNKNOWN_INDEX], pt[:, :UNKNOWN_INDEX] >= threshold,
                                        average="macro", zero_division=0)),
        "threshold": threshold,
        "best_epoch": best_epoch,
    }

    # known acceptance 95% on FoodSeg103 val; unknown detection on class-isolated unknown_eval
    known_scores = 1.0 - pv[:, UNKNOWN_INDEX]
    unknown_scores = 1.0 - pe[:, UNKNOWN_INDEX]
    unknown_threshold = float(np.quantile(known_scores, 0.05))
    known_accept = float(np.mean(known_scores >= unknown_threshold))
    unknown_detect = float(np.mean(unknown_scores < unknown_threshold))
    # AUROC 的分数方向：P(未收录) 越高越像未知；标签 0=已知、1=未知
    auroc = float(roc_auc_score(
        np.concatenate([np.zeros(len(pv)), np.ones(len(pe))]),
        np.concatenate([pv[:, UNKNOWN_INDEX], pe[:, UNKNOWN_INDEX]]),
    ))
    metrics.update({
        "unknown_threshold": unknown_threshold,
        "unknown_known_accept_rate": known_accept,
        "unknown_detection_rate": unknown_detect,
        "unknown_auroc": auroc,
        "unknown_eval_images": int(len(pe)),
        "unknown_train_images": int(len(xunk)),
    })

    gbest_t, gbest_f = choose_threshold(yg, pg[:, :UNKNOWN_INDEX])
    metrics.update({
        "gold_best_threshold": gbest_t,
        "gold_best_f1": gbest_f,
        "gold_f1_at_val_threshold": float(f1_score(yg, pg[:, :UNKNOWN_INDEX] >= threshold,
                                                   average="micro", zero_division=0)),
        "gold_unknown_flagged_rate": float(np.mean((1.0 - pg[:, UNKNOWN_INDEX]) < unknown_threshold)),
    })
    for k in [1, 3, 5, 10]:
        hit, cov = topk(yg, pg[:, :UNKNOWN_INDEX], k)
        metrics[f"gold_top{k}_hit"] = hit
        metrics[f"gold_top{k}_coverage"] = cov

    args.run.mkdir(parents=True, exist_ok=True)
    all_names = names + ["未收录"]
    all_sources = source_classes + ["unknown"]
    payload = {
        "kind": "dinov2_mlp",
        "backbone": DINOV2_BACKBONE,
        "input_size": DINOV2_SIZE,
        "hidden": args.hidden,
        "dropout": args.dropout,
        "has_unknown": True,
        "class_names": all_names,
        "source_classes": all_sources,
        "scaler_mean": scaler.mean_.tolist(),
        "scaler_scale": scaler.scale_.tolist(),
        "threshold": threshold,
        "unknown_threshold": unknown_threshold,
        "unknown_auroc": auroc,
        "unknown_detection_rate": unknown_detect,
        "unknown_known_accept_rate": known_accept,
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