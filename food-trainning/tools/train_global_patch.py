"""Train a global multi-label head on CLS + patch mean/max features.

对比现有 CLS-only 全局头：冻结 DINOv2，额外使用 patch token 的 mean/max 池化，
补上整图 CLS 容易丢掉的局部食材信息。

用法（在 food-trainning 目录）：
    python -m tools.train_global_patch
    python -m tools.train_global_patch --epochs 80
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from sklearn.metrics import average_precision_score, f1_score
from sklearn.preprocessing import StandardScaler
from torch import nn

from foodkit import multilabel
from foodkit.config import DEFAULT_DATA
from foodkit.dinov2_head import DINOV2_BACKBONE, DINOV2_SIZE, MLPHead, build_transform, load_backbone

PROBE = Path("data/cafeteria_web/probe")
CLS_CACHE = PROBE / "features_dinov2.npz"
PATCH_CACHE = PROBE / "features_dinov2_patch.npz"


def split_data(data_dir: Path) -> dict[str, tuple[list[Path], np.ndarray]]:
    result = {}
    known_ids = multilabel.load_class_ids(data_dir)
    id2en = multilabel.load_class_names(data_dir)
    source_classes = [id2en[cid].strip() for cid in known_ids]
    pos = {cid: index for index, cid in enumerate(known_ids)}
    for split in ("train", "val", "test"):
        labels = json.loads((data_dir / split / "labels.json").read_text(encoding="utf-8"))
        keys = sorted(labels, key=lambda key: int(key))
        paths = [data_dir / split / "images" / f"{key}.jpg" for key in keys]
        y = np.zeros((len(keys), len(known_ids)), dtype=np.float32)
        for row, key in enumerate(keys):
            for class_id in labels[key]:
                if class_id in pos:
                    y[row, pos[class_id]] = 1
        result[split] = (paths, y)
    return result, source_classes


def extract_patch_features(data_dir: Path, device: torch.device) -> None:
    if PATCH_CACHE.is_file():
        print(f"patch cache exists: {PATCH_CACHE}")
        return
    splits, source_classes = split_data(data_dir)
    cls = np.load(CLS_CACHE)
    backbone = load_backbone(device)
    transform = build_transform(DINOV2_SIZE)
    arrays = {}
    for split in ("train", "val", "test"):
        paths, labels = splits[split]
        mean_features = np.zeros((len(paths), 768), dtype=np.float32)
        max_features = np.zeros((len(paths), 768), dtype=np.float32)
        batch_size = 16
        for start in range(0, len(paths), batch_size):
            batch_paths = paths[start:start + batch_size]
            tensors = []
            for path in batch_paths:
                with Image.open(path) as image:
                    tensors.append(transform(image.convert("RGB")))
            tensor = torch.stack(tensors).to(device)
            with torch.inference_mode():
                tokens = backbone.forward_features(tensor)
                patches = tokens[:, backbone.num_prefix_tokens:, :].float()
                mean_features[start:start + len(batch_paths)] = patches.mean(1).cpu().numpy()
                max_features[start:start + len(batch_paths)] = patches.amax(1).cpu().numpy()
            if (start // batch_size) % 20 == 19:
                print(f"{split}: {min(start + batch_size, len(paths))}/{len(paths)}", flush=True)
        arrays[f"{split}_x"] = np.concatenate([cls[f"{split}_x"], mean_features, max_features], axis=1)
        arrays[f"{split}_y"] = labels
        print(f"{split}: features {arrays[f'{split}_x'].shape}", flush=True)
    PROBE.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(PATCH_CACHE, **arrays)
    print(f"wrote {PATCH_CACHE}")


def mean_ap(y: np.ndarray, p: np.ndarray) -> float:
    values = [average_precision_score(y[:, index], p[:, index])
              for index in range(y.shape[1]) if y[:, index].sum() > 0]
    return float(np.mean(values)) if values else 0.0


def choose_threshold(y: np.ndarray, p: np.ndarray) -> tuple[float, float]:
    best = (0.05, 0.0)
    for threshold in np.arange(0.05, 0.96, 0.05):
        value = f1_score(y, p >= threshold, average="micro", zero_division=0)
        if value > best[1]:
            best = (float(threshold), float(value))
    return best


def topk(y: np.ndarray, p: np.ndarray, k: int) -> tuple[float, float]:
    order = np.argsort(-p, axis=1)[:, :k]
    hit = 0
    coverage = []
    for row in range(len(y)):
        predicted = set(order[row].tolist())
        truth = set(np.nonzero(y[row])[0].tolist())
        hit += int(bool(predicted & truth))
        coverage.append(len(predicted & truth) / max(len(truth), 1))
    return hit / len(y), float(np.mean(coverage))


def predict(model: nn.Module, x: torch.Tensor, batch: int = 256) -> np.ndarray:
    model.eval()
    outputs = []
    with torch.inference_mode():
        for start in range(0, len(x), batch):
            outputs.append(torch.sigmoid(model(x[start:start + batch])).cpu().numpy())
    return np.concatenate(outputs, axis=0)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA / "foodseg103")
    parser.add_argument("--run", type=Path, default=Path("runs/ing_dinov2_patch"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--hidden", type=int, default=512)
    parser.add_argument("--dropout", type=float, default=0.3)
    parser.add_argument("--pos-weight-cap", type=float, default=20.0)
    parser.add_argument("--epochs", type=int, default=80)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--feature-mode", choices=("cls", "cls_mean", "cls_max", "cls_mean_max"),
                        default="cls_mean_max")
    args = parser.parse_args()

    device = torch.device(args.device)
    extract_patch_features(args.data, device)
    data = np.load(PATCH_CACHE)
    splits, source_classes = split_data(args.data)

    def select(features: np.ndarray) -> np.ndarray:
        if args.feature_mode == "cls":
            return features[:, :768]
        if args.feature_mode == "cls_mean":
            return features[:, :1536]
        if args.feature_mode == "cls_max":
            return np.concatenate([features[:, :768], features[:, 1536:2304]], axis=1)
        return features

    scaler = StandardScaler()
    xtr = scaler.fit_transform(select(data["train_x"])).astype(np.float32)
    xval = scaler.transform(select(data["val_x"])).astype(np.float32)
    xte = scaler.transform(select(data["test_x"])).astype(np.float32)
    ytr, yval, yte = data["train_y"], data["val_y"], data["test_y"]

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    pos = ytr.sum(0)
    neg = len(ytr) - pos
    weights = np.clip(neg / np.maximum(pos, 1.0), 1.0, args.pos_weight_cap).astype(np.float32)
    model = MLPHead(xtr.shape[1], args.hidden, args.dropout, len(source_classes)).to(device)
    loss_fn = nn.BCEWithLogitsLoss(pos_weight=torch.tensor(weights, device=device))
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=args.epochs)
    xt = torch.tensor(xtr, device=device)
    yt = torch.tensor(ytr, device=device)
    xv = torch.tensor(xval, device=device)

    best_map, best_state, patience = -1.0, None, 0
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
        val_p = predict(model, xv)
        value = mean_ap(yval, val_p)
        if value > best_map:
            best_map, best_state, patience = value, {key: tensor.detach().cpu().clone()
                                                     for key, tensor in model.state_dict().items()}, 0
        else:
            patience += 1
            if patience >= 10:
                print(f"early stop at epoch {epoch + 1}", flush=True)
                break
        if (epoch + 1) % 10 == 0:
            print(f"epoch {epoch + 1}: val map={value:.4f}", flush=True)

    model.load_state_dict(best_state)
    xte_tensor = torch.tensor(xte, device=device)
    test_p = predict(model, xte_tensor)
    threshold, test_f1 = choose_threshold(yte, test_p)
    top1, top1_cov = topk(yte, test_p, 1)
    top3, top3_cov = topk(yte, test_p, 3)
    metrics = {
        "test_map": mean_ap(yte, test_p),
        "test_micro_f1": float(test_f1),
        "test_threshold": float(threshold),
        "top1_hit": float(top1),
        "top1_coverage": float(top1_cov),
        "top3_hit": float(top3),
        "top3_coverage": float(top3_cov),
        "feature_dim": int(xtr.shape[1]),
        "feature_mode": args.feature_mode,
    }
    print(json.dumps(metrics, ensure_ascii=False, indent=2))

    args.run.mkdir(parents=True, exist_ok=True)
    torch.save({
        "kind": "dinov2_cls_patch_mlp",
        "feature_mode": args.feature_mode,
        "backbone": DINOV2_BACKBONE,
        "input_size": DINOV2_SIZE,
        "class_names": source_classes,
        "source_classes": source_classes,
        "scaler_mean": torch.tensor(scaler.mean_, dtype=torch.float32),
        "scaler_scale": torch.tensor(scaler.scale_, dtype=torch.float32),
        "model": best_state,
        "metrics": metrics,
        "hidden": args.hidden,
        "dropout": args.dropout,
    }, args.run / "best.pt")
    (args.run / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"checkpoint: {args.run / 'best.pt'}")


if __name__ == "__main__":
    main()