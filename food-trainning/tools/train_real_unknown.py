"""Retrain the hybrid unknown head on real-domain food images.

This tool keeps the hybrid ingredient head and scaler, and retrains the
104-output unknown head with:

- FoodSeg103 train (known)
- real-domain unified train (known food, plus empty-label images from AI annotation)
- FoodSeg103 unknown_train (unknown)

An image holdout from unknown_train contributes to checkpoint selection. The
real-domain validation split sets the unknown threshold. Gold100 originals and
their augmentations are excluded from all real-domain splits. Test data,
unknown_eval and gold100 are scored after the checkpoint and threshold are set.

Usage:
    python -m tools.train_real_unknown
"""

from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path, PureWindowsPath

import numpy as np
import torch
import torch.nn as nn
from sklearn.metrics import roc_auc_score

from foodkit.dinov2_head import MLPHead

ROOT = Path("data/cafeteria_web")
UNKNOWN_INDEX = 103


def standardize(x: np.ndarray, mean: np.ndarray, scale: np.ndarray) -> np.ndarray:
    return ((x.astype(np.float64) - mean) / scale).astype(np.float32)


def predict(model: nn.Module, x: np.ndarray, device: torch.device, batch: int = 512) -> np.ndarray:
    model.eval()
    out = []
    with torch.inference_mode():
        for start in range(0, len(x), batch):
            out.append(torch.sigmoid(model(torch.tensor(x[start:start + batch], device=device))).cpu().numpy())
    return np.concatenate(out, axis=0) if out else np.zeros((0, 1), dtype=np.float32)


def p_unknown(model: nn.Module, x: np.ndarray, device: torch.device) -> np.ndarray:
    return predict(model, x, device)[:, UNKNOWN_INDEX]


def mean_ap(y: np.ndarray, p: np.ndarray) -> float:
    from sklearn.metrics import average_precision_score
    values = [average_precision_score(y[:, i], p[:, i])
              for i in range(y.shape[1]) if y[:, i].sum() > 0]
    return float(np.mean(values))


def negative_ids(annotations: Path) -> set[str]:
    rows = csv.DictReader(annotations.open(encoding="utf-8-sig"))
    return {row["id"] for row in rows if not row["ingredients"].strip()}


def split_negative_mask(keys: np.ndarray, negative: set[str]) -> np.ndarray:
    return np.array([key.rsplit("#", 1)[0] in negative for key in keys])


def real_split_without_gold(real, split: str, gold_files: set[str]):
    keys = real[f"real_{split}_keys"].astype(str)
    gold_ids = {f"cafeteria:{PureWindowsPath(name).name.casefold()}" for name in gold_files}
    keep = np.array([key.rsplit("#", 1)[0].casefold() not in gold_ids for key in keys], dtype=bool)
    return real[f"real_{split}_x"][keep, :768], real[f"real_{split}_y"][keep], keys[keep], int((~keep).sum())


def split_unknown_pool(features: np.ndarray, seed: int) -> tuple[np.ndarray, np.ndarray]:
    unique = np.unique(features, axis=0)
    if len(unique) < 2:
        raise ValueError("unknown_train must contain at least two distinct feature rows")
    order = np.random.default_rng(seed).permutation(len(unique))
    validation_size = max(1, round(0.2 * len(unique)))
    return unique[order[validation_size:]], unique[order[:validation_size]]


def check_unknown_eval_holdout(pool: np.ndarray, evaluation: np.ndarray) -> None:
    seen = {row.tobytes() for row in np.asarray(pool, dtype=np.float32)}
    if not len(evaluation) or any(row.tobytes() in seen for row in np.asarray(evaluation, dtype=np.float32)):
        raise ValueError("unknown_eval must be nonempty and disjoint from unknown_train")


def mean_or_none(values: np.ndarray) -> float | None:
    return round(float(values.mean()), 4) if len(values) else None


def report(name: str, p: np.ndarray, mask: np.ndarray, cut: float) -> dict:
    values = p[mask]
    return {
        f"{name}_n": int(len(values)),
        f"{name}_mean_p_unknown": mean_or_none(values),
        f"{name}_accept": mean_or_none(values <= cut),
        f"{name}_flag": mean_or_none(values > cut),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hybrid", type=Path, default=Path("runs/ing_dinov2_hybrid/best.pt"))
    parser.add_argument("--known", type=Path, default=ROOT / "probe" / "features_dinov2.npz")
    parser.add_argument("--real", type=Path, default=ROOT / "probe" / "features_unified_real.npz")
    parser.add_argument("--unknown-train", type=Path,
                        default=ROOT / "probe" / "features_dinov2_unknown_train.npz")
    parser.add_argument("--unknown-eval", type=Path,
                        default=ROOT / "probe" / "features_dinov2_unknown_eval.npz")
    parser.add_argument("--annotations", type=Path,
                        default=Path("data/real-domain-unified/annotations.csv"))
    parser.add_argument("--run", type=Path, default=Path("runs/ing_dinov2_hybrid_real_unknown_v2"))
    parser.add_argument("--epochs", type=int, default=60)
    parser.add_argument("--batch", type=int, default=128)
    parser.add_argument("--lr", type=float, default=1e-3)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--target-accept", type=float, default=0.95,
                        help="real-domain val food acceptance target used to calibrate the cut")
    parser.add_argument("--empty-label-policy", choices=("known", "unknown", "ignore"), default="known",
                        help="how to treat empty AI annotations for photos reviewed as food scenes")
    args = parser.parse_args()

    device = torch.device(args.device)
    hybrid = torch.load(args.hybrid, map_location="cpu", weights_only=True)
    mean = np.asarray(hybrid["scaler_mean"], dtype=np.float64)
    scale = np.asarray(hybrid["scaler_scale"], dtype=np.float64)
    hidden = int(hybrid.get("unknown_hidden", 512))
    dropout = float(hybrid.get("unknown_dropout", 0.3))
    known_count = int(hybrid.get("known_count", 103))

    known = np.load(args.known)
    real = np.load(args.real)
    with np.load(args.unknown_train) as unknown_train:
        unknown_pool = unknown_train["x"]
    unknown_train_x, unknown_val_x = split_unknown_pool(unknown_pool, args.seed)
    negative = negative_ids(args.annotations)
    annotation_rows = list(csv.DictReader(args.annotations.open(encoding="utf-8-sig")))
    source_of = {row["id"]: row["source"] for row in annotation_rows}

    # FoodSeg103 known train + val, unknown column = 0.
    xfs_train = standardize(known["train_x"], mean, scale)
    yfs_train = np.concatenate(
        [known["train_y"], np.zeros((len(known["train_y"]), 1), np.float32)], axis=1)
    xfs_val = standardize(known["val_x"], mean, scale)
    yfs_val = np.concatenate([known["val_y"], np.zeros((len(known["val_y"]), 1), np.float32)], axis=1)
    # Reserve gold100 even when using a real-domain cache built before this split policy.
    if "gold_files" not in known or len(known["gold_files"]) != len(known["gold_x"]):
        raise ValueError("the known feature cache must identify every gold100 image in gold_files")
    gold_files = set(known["gold_files"].astype(str))
    real_train_x, real_train_y, train_keys, gold_train_excluded = real_split_without_gold(real, "train", gold_files)
    real_val_x, _, val_keys, gold_val_excluded = real_split_without_gold(real, "val", gold_files)
    xreal_train = standardize(real_train_x, mean, scale)
    yreal_train = np.concatenate(
        [real_train_y, np.zeros((len(real_train_y), 1), np.float32)], axis=1)
    train_neg = split_negative_mask(train_keys, negative)
    if args.empty_label_policy == "unknown":
        yreal_train[train_neg, :known_count] = 0.0
        yreal_train[train_neg, UNKNOWN_INDEX] = 1.0
    elif args.empty_label_policy == "ignore":
        keep = ~train_neg
        xreal_train, yreal_train = xreal_train[keep], yreal_train[keep]
        train_keys, train_neg = train_keys[keep], train_neg[keep]
    # "known": the empty-label rows stay as food with unknown=0 and all known labels 0.
    xreal_val = standardize(real_val_x, mean, scale)
    val_neg = split_negative_mask(val_keys, negative)
    val_source = np.array([source_of[key.rsplit("#", 1)[0]] for key in val_keys])
    val_food = ~val_neg if args.empty_label_policy == "unknown" else np.ones(len(xreal_val), bool)
    if not val_food.any():
        raise ValueError("real-domain validation must contain a known food after excluding gold100")

    xunk = standardize(unknown_train_x, mean, scale)
    yunk = np.zeros((len(xunk), known_count + 1), np.float32)
    yunk[:, UNKNOWN_INDEX] = 1.0
    xunk_val = standardize(unknown_val_x, mean, scale)

    X = np.concatenate([xfs_train, xreal_train, xunk], axis=0)
    Y = np.concatenate([yfs_train, yreal_train, yunk], axis=0)
    print(f"train FoodSeg known={len(xfs_train)} real={len(xreal_train)} "
          f"(negatives={int(train_neg.sum())}) unknown={len(xunk)} total={len(X)}; "
          f"unknown validation={len(xunk_val)}", flush=True)

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    pos = Y.sum(0)
    neg = len(Y) - pos
    pw = np.clip(neg / np.maximum(pos, 1.0), 1.0, 20.0).astype(np.float32)
    model = MLPHead(X.shape[1], hidden, dropout, known_count + 1).to(device)
    loss_fn = nn.BCEWithLogitsLoss(pos_weight=torch.tensor(pw, device=device))
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    xt = torch.tensor(X, device=device)
    yt = torch.tensor(Y, device=device)

    real_val_mask = val_food
    history = []
    best_score, best_state, best_epoch, patience = -1.0, None, -1, 0
    for epoch in range(args.epochs):
        model.train()
        perm = torch.randperm(len(xt), device=device)
        for start in range(0, len(xt), args.batch):
            idx = perm[start:start + args.batch]
            opt.zero_grad(set_to_none=True)
            loss = loss_fn(model(xt[idx]), yt[idx])
            loss.backward()
            opt.step()
        sched.step()

        pv = predict(model, xfs_val, device)
        val_map = mean_ap(yfs_val[:, :known_count], pv[:, :known_count])
        real_val_p = p_unknown(model, xreal_val, device)
        real_accept = float(np.mean(real_val_p[real_val_mask] < 0.5))
        unk_detect = float(np.mean(p_unknown(model, xunk_val, device) >= 0.5))
        score = val_map + real_accept + unk_detect
        history.append({"epoch": epoch + 1, "val_map": round(val_map, 4),
                        "real_val_accept_at_0.5": round(real_accept, 4),
                        "unknown_val_detect_at_0.5": round(unk_detect, 4),
                        "score": round(score, 4)})
        if score > best_score:
            best_score, best_epoch, patience = score, epoch + 1, 0
            best_state = {key: value.detach().clone() for key, value in model.state_dict().items()}
        else:
            patience += 1
            if patience >= 15:
                break
        if epoch % 5 == 0:
            print(history[-1], flush=True)

    model.load_state_dict(best_state)
    model.eval()
    p_real_val = p_unknown(model, xreal_val, device)
    p_real_val_pos = p_real_val[real_val_mask]
    target = float(args.target_accept)
    cut = float(np.quantile(p_real_val_pos, target))
    threshold = 1.0 - cut

    with np.load(args.unknown_eval) as unknown_eval:
        unknown_eval_x = unknown_eval["x"]
    check_unknown_eval_holdout(unknown_pool, unknown_eval_x)
    xeval = standardize(unknown_eval_x, mean, scale)
    xfs_test = standardize(known["test_x"], mean, scale)
    xgold = standardize(known["gold_x"], mean, scale)
    real_test_x, _, test_keys, gold_test_excluded = real_split_without_gold(real, "test", gold_files)
    xreal_test = standardize(real_test_x, mean, scale)
    test_neg = split_negative_mask(test_keys, negative)
    test_source = np.array([source_of[key.rsplit("#", 1)[0]] for key in test_keys])
    test_food = ~test_neg if args.empty_label_policy == "unknown" else np.ones(len(xreal_test), bool)
    if not test_food.any():
        raise ValueError("real-domain test must contain a known food after excluding gold100")
    p_real_test = p_unknown(model, xreal_test, device)
    p_fs_val = p_unknown(model, xfs_val, device)
    p_fs_test = p_unknown(model, xfs_test, device)
    p_gold = p_unknown(model, xgold, device)
    p_eval = p_unknown(model, xeval, device)

    # Old head on the same features, for an apples-to-apples comparison.
    old = MLPHead(X.shape[1], hidden, dropout, known_count + 1).to(device)
    old.load_state_dict(hybrid["unknown_model"])
    old.eval()
    p_old_real_test = p_unknown(old, xreal_test, device)
    p_old_gold = p_unknown(old, xgold, device)
    p_old_eval = p_unknown(old, xeval, device)

    known_p = np.concatenate([p_fs_test, p_real_test[test_food]])
    unknown_p = p_eval
    auroc = float(roc_auc_score(
        np.concatenate([np.zeros(len(known_p)), np.ones(len(unknown_p))]),
        np.concatenate([known_p, unknown_p]),
    ))
    metrics = {
        "best_epoch": best_epoch,
        "selection_score": round(best_score, 4),
        "unknown_cut": round(cut, 6),
        "unknown_threshold": round(threshold, 6),
        "unknown_auroc": round(auroc, 4),
        "unknown_known_accept_rate": round(float(np.mean(known_p <= cut)), 4),
        "unknown_detection_rate": round(float(np.mean(unknown_p > cut)), 4),
        "foodseg_val_accept": round(float(np.mean(p_fs_val <= cut)), 4),
        "real_val_accept": round(float(np.mean(p_real_val_pos <= cut)), 4),
        "real_test_accept": round(float(np.mean(p_real_test[test_food] <= cut)), 4),
        "real_test_mean_p_unknown": round(float(p_real_test[test_food].mean()), 4),
        "real_test_cafeteria_accept": mean_or_none(p_real_test[test_food & (test_source == "cafeteria")] <= cut),
        "real_test_cafeteria_n": int(np.sum(test_food & (test_source == "cafeteria"))),
        "real_test_web_accept": mean_or_none(p_real_test[test_food & (test_source == "web")] <= cut),
        "real_test_web_n": int(np.sum(test_food & (test_source == "web"))),
        "real_val_cafeteria_accept": mean_or_none(p_real_val[real_val_mask & (val_source == "cafeteria")] <= cut),
        "real_val_web_accept": mean_or_none(p_real_val[real_val_mask & (val_source == "web")] <= cut),
        "gold_unknown_flagged_rate": round(float(np.mean(p_gold > cut)), 4),
        "empty_label_val_flag": mean_or_none(p_real_val[val_neg] > cut),
        "empty_label_test_flag": mean_or_none(p_real_test[test_neg] > cut),
        "real_val_n": int(real_val_mask.sum()),
        "real_test_n": int(test_food.sum()),
        "unknown_eval_n": int(len(unknown_p)),
        "unknown_val_n": int(len(xunk_val)),
        "gold_rows_excluded_from_real_train": gold_train_excluded,
        "gold_rows_excluded_from_real_val": gold_val_excluded,
        "gold_rows_excluded_from_real_test": gold_test_excluded,
        "train_known_foodseg": int(len(xfs_train)),
        "empty_label_policy": args.empty_label_policy,
        "train_empty_label_rows": int(train_neg.sum()),
        "train_known_real": int(len(xreal_train) - (int(train_neg.sum()) if args.empty_label_policy == "unknown" else 0)),
        "train_unknown_real": int(train_neg.sum()) if args.empty_label_policy == "unknown" else 0,
        "train_unknown_foodseg": int(len(xunk)),
        "old_unknown_cut": round(float(1.0 - float(hybrid.get("unknown_threshold", 0.585))), 6),
        "old_real_test_accept_at_old_cut": round(float(np.mean(p_old_real_test[test_food] <= 1.0 - float(hybrid.get("unknown_threshold", 0.585)))), 4),
        "old_real_test_accept_at_new_cut": round(float(np.mean(p_old_real_test[test_food] <= cut)), 4),
        "old_gold_flag_at_old_cut": round(float(np.mean(p_old_gold > 1.0 - float(hybrid.get("unknown_threshold", 0.585)))), 4),
        "old_unknown_detection_at_old_cut": round(float(np.mean(p_old_eval > 1.0 - float(hybrid.get("unknown_threshold", 0.585)))), 4),
    }
    metrics.update(report("real_val_food", p_real_val, real_val_mask, cut))
    metrics.update(report("real_test_food", p_real_test, test_food, cut))
    metrics.update(report("foodseg_val_known", p_fs_val, np.ones(len(p_fs_val), bool), cut))
    metrics.update(report("foodseg_test_known", p_fs_test, np.ones(len(p_fs_test), bool), cut))
    metrics.update(report("gold_known", p_gold, np.ones(len(p_gold), bool), cut))
    metrics.update(report("unknown_eval", p_eval, np.ones(len(p_eval), bool), cut))

    args.run.mkdir(parents=True, exist_ok=True)
    payload = dict(hybrid)
    payload["unknown_model"] = model.state_dict()
    payload["unknown_threshold"] = threshold
    payload["unknown_auroc"] = auroc
    payload["unknown_detection_rate"] = metrics["unknown_detection_rate"]
    payload["unknown_known_accept_rate"] = metrics["unknown_known_accept_rate"]
    payload["metrics"] = {**hybrid.get("metrics", {}), **metrics}
    payload["real_unknown_training"] = {
        "evaluation_protocol": "held-out-v2",
        "source": str(args.annotations),
        "target_accept": target,
        "real_train_augmented": int(len(xreal_train)),
        "foodseg_known": int(len(xfs_train)),
        "foodseg_unknown": int(len(xunk)),
        "epochs": len(history),
    }
    torch.save(payload, args.run / "best.pt")
    (args.run / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    (args.run / "history.json").write_text(json.dumps(history, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\ncheckpoint: {args.run / 'best.pt'}")
    print(json.dumps(metrics, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
