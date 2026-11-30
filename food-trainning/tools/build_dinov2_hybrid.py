"""构建 dinov2_hybrid：103 类食材头 + 已验证的 104 类未收录头。

背景：独立二分类未知头在留出未知类上 AUROC 0.95，但在完全隔离的 23 个未知类上只有 0.586，
说明它没有泛化到新类。104 类多标签头的未收录列在同样隔离评测上是 AUROC 0.941 / 检出 72.7%，
所以双头版本复用它的第 104 列作为未知分数，同时食材输出仍用 103 类头（gold F1 0.283）。

两个头共享同一次 DINOv2 前向；推理成本只多一个小 MLP。

用法：
    python tools/build_dinov2_hybrid.py
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch

from foodkit.dinov2_head import DINOV2_BACKBONE, DINOV2_SIZE


def main() -> int:
    parser = argparse.ArgumentParser(description="组合 DINOv2 食材头 + 104 类未收录头")
    parser.add_argument("--ingredient-run", type=Path, default=Path("runs/ing_dinov2_mlp"))
    parser.add_argument("--unknown-run", type=Path, default=Path("runs/ing_dinov2_unknown"))
    parser.add_argument("--run", type=Path, default=Path("runs/ing_dinov2_hybrid"))
    args = parser.parse_args()

    ingredient = torch.load(args.ingredient_run / "best.pt", map_location="cpu", weights_only=True)
    unknown = torch.load(args.unknown_run / "best.pt", map_location="cpu", weights_only=True)
    if ingredient["class_names"] != unknown["class_names"][: len(ingredient["class_names"])]:
        raise SystemExit("两个 checkpoint 的已知类别顺序不一致")
    if not np.allclose(ingredient["scaler_mean"], unknown["scaler_mean"], atol=1e-6) or \
            not np.allclose(ingredient["scaler_scale"], unknown["scaler_scale"], atol=1e-6):
        raise SystemExit("两个 checkpoint 的 scaler 不一致")

    im = ingredient.get("metrics", {})
    um = unknown.get("metrics", {})
    metrics = {
        "ingredient_test_map": im.get("test_map"),
        "ingredient_test_micro_f1": im.get("test_micro_f1"),
        "gold_best_f1": im.get("gold_best_f1"),
        "gold_top3_hit": im.get("gold_top3_hit"),
        "gold_top5_hit": im.get("gold_top5_hit"),
        "gold_top10_hit": im.get("gold_top10_hit"),
        "unknown_auroc": unknown.get("unknown_auroc"),
        "unknown_detection_rate": unknown.get("unknown_detection_rate"),
        "unknown_known_accept_rate": unknown.get("unknown_known_accept_rate"),
        "unknown_threshold": unknown.get("unknown_threshold"),
        "gold_unknown_flagged_rate": um.get("gold_unknown_flagged_rate"),
        "unknown_eval_images": um.get("unknown_eval_images"),
        "unknown_train_images": um.get("unknown_train_images"),
    }
    payload = {
        "kind": "dinov2_hybrid",
        "backbone": DINOV2_BACKBONE,
        "input_size": int(ingredient.get("input_size", DINOV2_SIZE)),
        "has_unknown": True,
        "known_count": len(ingredient["class_names"]),
        "class_names": ingredient["class_names"],
        "source_classes": ingredient["source_classes"],
        "scaler_mean": ingredient["scaler_mean"],
        "scaler_scale": ingredient["scaler_scale"],
        "threshold": ingredient["threshold"],
        "hidden": ingredient["hidden"],
        "dropout": ingredient["dropout"],
        "ingredient_model": ingredient["model"],
        "unknown_model": unknown["model"],
        "unknown_hidden": unknown["hidden"],
        "unknown_dropout": unknown["dropout"],
        "unknown_classes": len(unknown["class_names"]),
        "unknown_threshold": unknown["unknown_threshold"],
        "unknown_auroc": unknown.get("unknown_auroc"),
        "unknown_detection_rate": unknown.get("unknown_detection_rate"),
        "unknown_known_accept_rate": unknown.get("unknown_known_accept_rate"),
        "metrics": metrics,
    }
    args.run.mkdir(parents=True, exist_ok=True)
    torch.save(payload, args.run / "best.pt")
    (args.run / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(metrics, ensure_ascii=False, indent=2))
    print(f"checkpoint: {args.run / 'best.pt'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())