"""B0 / DINOv2 / CLIP 冻结特征 + 线性多标签探针对比。

前置：data/foodseg103 已准备、data/cafeteria_web/gold100/gold100_reviewed.csv 存在。
产出：data/cafeteria_web/probe/features_{b0,dinov2,clip}.npz + probe_results.json。

用法：
    python tools/probe_pretrained.py
    python tools/train_dinov2_head.py   # 用 DINOv2 特征训练 MLP 头
"""

import csv
import json
import time
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, f1_score
from sklearn.multiclass import OneVsRestClassifier
from sklearn.preprocessing import StandardScaler
from torch.utils.data import DataLoader, Dataset
from torchvision import transforms
from torchvision.models import EfficientNet_B0_Weights, efficientnet_b0
import timm

from foodkit import multilabel
from foodkit.config import DEFAULT_DATA
from foodkit.mapping import zh_name

ROOT = Path("data/cafeteria_web")
PROBE = ROOT / "probe"
PROBE.mkdir(parents=True, exist_ok=True)
SEG = DEFAULT_DATA / "foodseg103"
GOLD_CSV = ROOT / "gold100" / "gold100_reviewed.csv"
GOLD_IMG = ROOT / "images"
DEVICE = torch.device("cuda" if torch.cuda.is_available() else "cpu")

known_ids = multilabel.load_class_ids(SEG)
id2en = multilabel.load_class_names(SEG)
names = [zh_name(id2en[cid]) for cid in known_ids]
assert len(names) == len(set(names)) == 103, (len(names), len(set(names)))
name2idx = {n: i for i, n in enumerate(names)}


def split_data(split: str):
    labels = json.loads((SEG / split / "labels.json").read_text(encoding="utf-8"))
    keys = sorted(labels, key=lambda x: int(x))
    pos = {cid: i for i, cid in enumerate(known_ids)}
    y = np.zeros((len(keys), len(known_ids)), dtype=np.float32)
    for row, key in enumerate(keys):
        for cid in labels[key]:
            if cid in pos:
                y[row, pos[cid]] = 1
    paths = [SEG / split / "images" / f"{key}.jpg" for key in keys]
    return paths, y


def gold_data():
    rows = list(csv.DictReader(GOLD_CSV.open(encoding="utf-8-sig", newline="")))
    paths, ys, files = [], [], []
    for r in rows:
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
        paths.append(GOLD_IMG / r["original_file"])
        ys.append(y)
        files.append(r["original_file"])
    return paths, np.stack(ys), files


class ImageSet(Dataset):
    def __init__(self, paths, transform):
        self.paths = paths
        self.transform = transform

    def __len__(self):
        return len(self.paths)

    def __getitem__(self, i):
        with Image.open(self.paths[i]) as im:
            tensor = self.transform(im.convert("RGB"))
        return tensor, i


def make_transform(size, crop, mean, std):
    return transforms.Compose([
        transforms.Resize(size, interpolation=transforms.InterpolationMode.BICUBIC),
        transforms.CenterCrop(crop),
        transforms.ToTensor(),
        transforms.Normalize(mean, std),
    ])


def build(kind: str):
    if kind == "b0":
        m = efficientnet_b0(weights=EfficientNet_B0_Weights.IMAGENET1K_V1)
        dim = m.classifier[1].in_features
        m.classifier = torch.nn.Identity()
        m.num_features = dim
        return m, make_transform(256, 224, (0.485, 0.456, 0.406), (0.229, 0.224, 0.225)), 32
    if kind == "dinov2":
        m = timm.create_model("vit_base_patch14_dinov2.lvd142m", pretrained=True,
                              num_classes=0, dynamic_img_size=True)
        cfg = m.pretrained_cfg
        return m, make_transform(336, 336, tuple(cfg["mean"]), tuple(cfg["std"])), 16
    if kind == "clip":
        m = timm.create_model("vit_base_patch16_clip_224.openai", pretrained=True, num_classes=0)
        cfg = m.pretrained_cfg
        return m, make_transform(224, 224, tuple(cfg["mean"]), tuple(cfg["std"])), 32
    raise SystemExit(kind)


def extract(kind: str):
    cache = PROBE / f"features_{kind}.npz"
    if cache.is_file():
        print(f"skip {kind} (cached {cache})", flush=True)
        return np.load(cache)
    m, tf, batch = build(kind)
    m = m.to(DEVICE).eval()
    out = {}
    for split in ["train", "val", "test"]:
        paths, y = split_data(split)
        ds = ImageSet(paths, tf)
        dl = DataLoader(ds, batch_size=batch, num_workers=4, pin_memory=True)
        feats = np.zeros((len(paths), m.num_features), dtype=np.float32)
        t = time.time()
        with torch.inference_mode(), torch.autocast(device_type=DEVICE.type, dtype=torch.float16,
                                                     enabled=DEVICE.type == "cuda"):
            for x, idx in dl:
                x = x.to(DEVICE, non_blocking=True)
                f = m(x).float().cpu().numpy()
                feats[idx.numpy()] = f
        out[f"{split}_x"] = feats
        out[f"{split}_y"] = y
        print(f"{kind} {split}: {feats.shape} in {time.time()-t:.1f}s", flush=True)
    gpaths, gy, gfiles = gold_data()
    ds = ImageSet(gpaths, tf)
    dl = DataLoader(ds, batch_size=batch, num_workers=4, pin_memory=True)
    gfeats = np.zeros((len(gpaths), m.num_features), dtype=np.float32)
    with torch.inference_mode(), torch.autocast(device_type=DEVICE.type, dtype=torch.float16,
                                                 enabled=DEVICE.type == "cuda"):
        for x, idx in dl:
            x = x.to(DEVICE, non_blocking=True)
            gfeats[idx.numpy()] = m(x).float().cpu().numpy()
    out["gold_x"] = gfeats
    out["gold_y"] = gy
    out["gold_files"] = np.array(gfiles)
    np.savez_compressed(cache, **out)
    print(f"{kind} gold: {gfeats.shape} -> {cache}", flush=True)
    del m
    torch.cuda.empty_cache()
    return np.load(cache)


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


def run_probe(kind: str):
    d = extract(kind)
    xtr, ytr = d["train_x"], d["train_y"]
    xval, yval = d["val_x"], d["val_y"]
    xte, yte = d["test_x"], d["test_y"]
    xg, yg = d["gold_x"], d["gold_y"]
    if kind == "clip":
        for arr in (xtr, xval, xte, xg):
            arr /= np.linalg.norm(arr, axis=1, keepdims=True) + 1e-8
    scaler = StandardScaler()
    xtr = scaler.fit_transform(xtr)
    xval = scaler.transform(xval)
    xte = scaler.transform(xte)
    xg = scaler.transform(xg)
    clf = OneVsRestClassifier(
        LogisticRegression(max_iter=3000, C=1.0, class_weight="balanced", solver="liblinear"),
        n_jobs=4,
    )
    t = time.time()
    clf.fit(xtr, ytr)
    print(f"{kind} probe fit {time.time()-t:.1f}s", flush=True)

    def proba(x):
        p = clf.predict_proba(x)
        if isinstance(p, list):
            p = np.stack([q[:, 1] for q in p], axis=1)
        p = np.asarray(p)
        if p.ndim == 3:
            p = p[:, :, 1]
        return p

    pval, pte, pg = proba(xval), proba(xte), proba(xg)
    tval, fval = choose_threshold(yval, pval)
    res = {
        "kind": kind,
        "val_threshold": tval,
        "val_micro_f1": fval,
        "test_map": mean_ap(yte, pte),
        "test_micro_f1": float(f1_score(yte, pte >= tval, average="micro", zero_division=0)),
        "test_macro_f1": float(f1_score(yte, pte >= tval, average="macro", zero_division=0)),
    }
    gbest_t, gbest_f = choose_threshold(yg, pg)
    res["gold_best_threshold"] = gbest_t
    res["gold_best_f1"] = gbest_f
    res["gold_f1_at_val_t"] = float(f1_score(yg, pg >= tval, average="micro", zero_division=0))
    res["gold_precision_at_val_t"] = float(np.sum((pg >= tval) & (yg > 0)) / max(np.sum(pg >= tval), 1))
    res["gold_recall_at_val_t"] = float(np.sum((pg >= tval) & (yg > 0)) / max(np.sum(yg > 0), 1))
    for k in [1, 3, 5, 10]:
        hit, cov = topk(yg, pg, k)
        res[f"gold_top{k}_hit"] = hit
        res[f"gold_top{k}_coverage"] = cov
    print(json.dumps(res, ensure_ascii=False, indent=2), flush=True)
    return res


def main():
    print(f"classes={len(names)} device={DEVICE}", flush=True)
    _, gy, _ = gold_data()
    print(f"gold eval images={len(gy)} avg_items={gy.sum()/len(gy):.2f}", flush=True)
    results = {}
    for kind in ["b0", "dinov2", "clip"]:
        results[kind] = run_probe(kind)
    baseline = {
        "kind": "b0_finetuned",
        "test_map": 0.4457,
        "test_micro_f1": 0.5994,
        "gold_best_f1": 0.199,
        "gold_top3_hit": 0.323,
        "note": "runs/ing_final + gold100 human labels",
    }
    results["baseline_finetuned_b0"] = baseline
    (PROBE / "probe_results.json").write_text(
        json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print("\n=== summary ===")
    print(f"{'model':<28} {'FS test mAP':>12} {'FS microF1':>11} {'gold bestF1':>12} {'gold top3':>10}")
    for key, r in results.items():
        print(f"{key:<28} {r.get('test_map', 0):>12.3f} {r.get('test_micro_f1', 0):>11.3f} "
              f"{r.get('gold_best_f1', 0):>12.3f} {r.get('gold_top3_hit', 0):>10.3f}")
    print(f"\nsaved {PROBE / 'probe_results.json'}")


if __name__ == "__main__":
    main()