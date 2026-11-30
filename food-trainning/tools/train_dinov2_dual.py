"""DINOv2 双头：103 类食材头（复用 ing_dinov2_mlp）+ 独立二分类未收录头。

为什么不用 104 类多标签头：第 104 类会和 103 个食材类抢概率，known gold F1 从 0.283
掉到 0.221。双头共享同一次 DINOv2 前向，食材头保持原权重，未知头单独训练。

未知头数据：已知 = FoodSeg103 train（4,983），未知 = unknown_train（1,760 / 44 类）。
按类切出 ~1/5 未知类做验证（early stop），评测仍用完全隔离的 unknown_eval（1,610 / 23 类）。

用法：
    python tools/train_dinov2_dual.py
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
from sklearn.metrics import roc_auc_score

from foodkit import multilabel
from foodkit.config import DEFAULT_DATA
from foodkit.dinov2_head import DINOV2_BACKBONE, DINOV2_SIZE, BinaryHead
from foodkit.engine import get_device
from foodkit.mapping import zh_name

PROBE = Path("data/cafeteria_web/probe")


def sigmoid(x):
    return 1.0 / (1.0 + np.exp(-x))


def parse_unknown_class(key: str) -> str:
    match = re.match(r"^unknown_(.+)_\d{4}$", key)
    return match.group(1) if match else key


def split_unknown(keys: list[str], x: np.ndarray):
    cls = {key: parse_unknown_class(key) for key in keys}
    classes = sorted(set(cls.values()))
    val_classes = {c for i, c in enumerate(classes) if i % 5 == 0}
    train_idx = [i for i, k in enumerate(keys) if cls[k] not in val_classes]
    val_idx = [i for i, k in enumerate(keys) if cls[k] in val_classes]
    return x[train_idx], x[val_idx], len(train_idx), len(val_idx), len(val_classes)


def main() -> int:
    parser = argparse.ArgumentParser(description="DINOv2 双头：食材 + 独立未收录头")
    parser.add_argument("--features", type=Path, default=PROBE / "features_dinov2.npz")
    parser.add_argument("--unknown-train", type=Path, default=PROBE / "features_dinov2_unknown_train.npz")
    parser.add_argument("--unknown-eval", type=Path, default=PROBE / "features_dinov2_unknown_eval.npz")
    parser.add_argument("--ingredient-run", type=Path, default=Path("runs/ing_dinov2_mlp"))
    parser.add_argument("--run", type=Path, default=Path("runs/ing_dinov2_dual"))
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA / "foodseg103")
    parser.add_argument("--hidden", type=int, default=256)
    parser.add_argument("--dropout", type=float, default=0.3)
    parser.add_argument("--epochs", type=int, default=80)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--device", default="auto")
    args = parser.parse_args()

    for path in (args.features, args.unknown_train, args.unknown_eval,
                 args.ingredient_run / "best.pt"):
        if not path.is_file():
            raise SystemExit(f"缺少 {path}；先运行 tools/probe_pretrained.py / tools/train_dinov2_unknown.py")
    device = get_device(args.device)
    known = np.load(args.features)
    unk = np.load(args.unknown_train)
    eval_x = np.load(args.unknown_eval)["x"].astype(np.float32)
    ingredient_state = torch.load(args.ingredient_run / "best.pt", map_location="cpu", weights_only=True)

    mean = np.asarray(ingredient_state["scaler_mean"], dtype=np.float64)
    scale = np.asarray(ingredient_state["scaler_scale"], dtype=np.float64)

    def scale_x(x):
        return ((x.astype(np.float64) - mean) / scale).astype(np.float32)

    xtr_known = scale_x(known["train_x"])
    xval_known = scale_x(known["val_x"])
    xgold = scale_x(known["gold_x"])

    labels = json.loads((args.data / "unknown_train" / "labels.json").read_text(encoding="utf-8"))
    keys = sorted(labels)
    if len(keys) != len(unk["x"]):
        raise SystemExit(f"unknown_train 特征 {len(unk['x'])} 与标签 {len(keys)} 不一致")
    xunk_all = scale_x(unk["x"])
    xunk_tr, xunk_val, n_tr, n_val, n_val_cls = split_unknown(keys, xunk_all)
    print(f"unknown train={n_tr} val={n_val} ({n_val_cls} classes held out)", flush=True)

    X = np.concatenate([xtr_known, xunk_tr], axis=0)
    y = np.concatenate([np.zeros(len(xtr_known), np.float32), np.ones(n_tr, np.float32)])
    xv = np.concatenate([xval_known, xunk_val], axis=0)
    yv = np.concatenate([np.zeros(len(xval_known), np.float32), np.ones(n_val, np.float32)])

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    model = BinaryHead(X.shape[1], args.hidden, args.dropout).to(device)
    pos = float(y.sum())
    neg = float(len(y) - pos)
    loss_fn = nn.BCEWithLogitsLoss(pos_weight=torch.tensor([neg / max(pos, 1.0)], device=device))
    opt = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    xt = torch.tensor(X, device=device)
    yt = torch.tensor(y, device=device)
    xvt = torch.tensor(xv, device=device)

    def scores(matrix):
        model.eval()
        with torch.inference_mode():
            return sigmoid(model(matrix).float().cpu().numpy())

    best_auc, best_state, best_epoch, patience = -1.0, None, -1, 0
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
        pv = scores(xvt)
        auc = roc_auc_score(yv, pv)
        if auc > best_auc:
            best_auc, best_epoch, patience = float(auc), epoch + 1, 0
            best_state = {k: v.detach().clone() for k, v in model.state_dict().items()}
        else:
            patience += 1
            if patience >= 15:
                break
    model.load_state_dict(best_state)
    model.eval()

    known_val_prob = scores(torch.tensor(xval_known, device=device))
    unknown_eval_prob = scores(torch.tensor(eval_x, device=device))
    threshold = float(np.quantile(known_val_prob, 0.95))
    known_accept = float(np.mean(known_val_prob <= threshold))
    unknown_detect = float(np.mean(unknown_eval_prob > threshold))
    final_auc = float(roc_auc_score(
        np.concatenate([np.zeros(len(known_val_prob)), np.ones(len(unknown_eval_prob))]),
        np.concatenate([known_val_prob, unknown_eval_prob]),
    ))
    gold_prob = scores(torch.tensor(xgold, device=device))

    im = ingredient_state.get("metrics", {})
    metrics = {
        "ingredient_test_map": im.get("test_map"),
        "ingredient_test_micro_f1": im.get("test_micro_f1"),
        "gold_best_f1": im.get("gold_best_f1"),
        "gold_top3_hit": im.get("gold_top3_hit"),
        "gold_top5_hit": im.get("gold_top5_hit"),
        "gold_top10_hit": im.get("gold_top10_hit"),
        "unknown_val_auroc": best_auc,
        "unknown_best_epoch": best_epoch,
        "unknown_threshold": threshold,
        "unknown_known_accept_rate": known_accept,
        "unknown_detection_rate": unknown_detect,
        "unknown_auroc": final_auc,
        "gold_unknown_flagged_rate": float(np.mean(gold_prob > threshold)),
        "unknown_train_images": n_tr,
        "unknown_val_images": n_val,
        "unknown_eval_images": int(len(eval_x)),
    }

    args.run.mkdir(parents=True, exist_ok=True)
    payload = {
        "kind": "dinov2_dual",
        "backbone": DINOV2_BACKBONE,
        "input_size": int(ingredient_state.get("input_size", DINOV2_SIZE)),
        "has_unknown": True,
        "known_count": len(ingredient_state["class_names"]),
        "class_names": ingredient_state["class_names"],
        "source_classes": ingredient_state["source_classes"],
        "scaler_mean": ingredient_state["scaler_mean"],
        "scaler_scale": ingredient_state["scaler_scale"],
        "threshold": ingredient_state["threshold"],
        "hidden": ingredient_state["hidden"],
        "dropout": ingredient_state["dropout"],
        "ingredient_model": ingredient_state["model"],
        "unknown_hidden": args.hidden,
        "unknown_dropout": args.dropout,
        "unknown_model": model.state_dict(),
        "unknown_threshold": threshold,
        "unknown_auroc": final_auc,
        "unknown_detection_rate": unknown_detect,
        "unknown_known_accept_rate": known_accept,
        "metrics": metrics,
    }
    torch.save(payload, args.run / "best.pt")
    (args.run / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(metrics, ensure_ascii=False, indent=2))
    print(f"checkpoint: {args.run / 'best.pt'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())