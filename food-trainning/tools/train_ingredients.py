"""单独训练/评估食材识别（A 臂），用于做数据增强的增量消融。

用法：
    # 基线（与 A/B 对比里的 A 相同配置）
    python tools/train_ingredients.py --run runs/ing_base

    # 加合成数据 + 类别平衡采样
    python tools/train_ingredients.py --run runs/ing_synth_bal --synth --balanced

    # 再加分辨率（320）
    python tools/train_ingredients.py --run runs/ing_synth_bal_320 --synth --balanced --size 320
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from foodkit import multilabel  # noqa: E402
from foodkit.config import DEFAULT_DATA  # noqa: E402
from foodkit.data import make_loader  # noqa: E402
from foodkit.engine import get_device  # noqa: E402
from foodkit.presence import evaluate_scores  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="训练并评估食材多标签模型")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA / "foodseg103")
    parser.add_argument("--run", type=Path, required=True)
    parser.add_argument("--epochs", type=int, default=15)
    parser.add_argument("--size", type=int, default=256)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--synth", action="store_true", help="并入 data/foodseg103/synth 合成样本")
    parser.add_argument("--unknown", action="store_true",
                        help="并入未收录菜品池（多一个 104 类，用于开集判断）")
    parser.add_argument("--balanced", action="store_true", help="类别平衡采样")
    parser.add_argument("--eval-only", action="store_true", help="只评估已有 scores.npz")
    parser.add_argument("--rescore", action="store_true",
                        help="用 best.pt 重新打分（老权重里可能存了 Path 对象，需 weights_only=False）")
    parser.add_argument("--device", default="auto")
    args = parser.parse_args()

    run_dir = Path(args.run)
    run_dir.mkdir(parents=True, exist_ok=True)
    log_path = run_dir / "train.log"

    def log(message: str) -> None:
        line = f"[{time.strftime('%H:%M:%S')}] {message}"
        print(line, flush=True)
        with log_path.open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")

    class_ids = multilabel.load_class_ids(args.data)
    device = get_device(args.device)

    if args.rescore:
        weight = run_dir / "best.pt"
        if not weight.is_file():
            raise SystemExit(f"缺少 {weight}")
        # 本地自己写出的权重，可信；老版本的 payload 里含 Path，必须关掉 weights_only
        state = torch.load(weight, map_location="cpu", weights_only=False)
        saved = state.get("config", {})
        saved_ids = state.get("class_ids") or class_ids
        size = int(saved.get("size") or args.size)
        model = multilabel.build_model(len(saved_ids), pretrained=False).to(device)
        model.load_state_dict(state["model"])
        _, eval_transform = multilabel.build_transforms(size)
        log(f"重新打分：第 {state.get('epoch')} 轮权重，输入 {size}px，{len(saved_ids)} 类")
        val_set = multilabel.MultiLabelDataset(args.data, "val", saved_ids, eval_transform)
        test_set = multilabel.MultiLabelDataset(args.data, "test", saved_ids, eval_transform)
        val_loader = make_loader(val_set, 64, 4, device)
        test_loader = make_loader(test_set, 64, 4, device)
        val_scores, val_targets = multilabel.score(model, val_loader, device)
        test_scores, test_targets = multilabel.score(model, test_loader, device)
        np.savez_compressed(run_dir / "scores.npz", val_scores=val_scores, val_targets=val_targets,
                            test_scores=test_scores, test_targets=test_targets)
        log("scores.npz 已更新")

    if not args.eval_only and not args.rescore:
        config = multilabel.MultiLabelConfig(
            epochs=args.epochs,
            batch_size=args.batch_size,
            size=args.size,
            balanced=args.balanced,
            synth_dir=(args.data / "synth") if args.synth else None,
            unknown_dir=(args.data / "unknown_train") if args.unknown else None,
        )
        started = time.time()
        multilabel.train(args.data, run_dir, config, device, log=log)
        log(f"训练耗时 {(time.time() - started) / 60:.1f} 分钟")

    scores_file = run_dir / "scores.npz"
    if not scores_file.is_file():
        raise SystemExit(f"缺少 {scores_file}")
    payload = np.load(scores_file)
    # 有「未收录」头时分数矩阵是 104 列，食材存在性指标只取前 103 列
    known_count = len(class_ids)
    has_unknown_head = payload["val_scores"].shape[1] > known_count
    val_scores = payload["val_scores"][:, :known_count]
    val_targets = payload["val_targets"][:, :known_count]
    test_scores = payload["test_scores"][:, :known_count]
    test_targets = payload["test_targets"][:, :known_count]
    result = evaluate_scores(val_scores, val_targets, test_scores, test_targets, class_ids)
    metrics = {
        "run": str(run_dir),
        "config": {"epochs": args.epochs, "size": args.size, "synth": args.synth,
                   "balanced": args.balanced, "unknown": args.unknown, "eval_only": args.eval_only},
        "has_unknown_head": bool(has_unknown_head),
        "test_map": result["test_map"],
        "threshold": result["threshold"],
        "test_at_threshold": result["test_at_threshold"],
        "high_precision": result["high_precision"],
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }
    weight = run_dir / "best.pt"
    if weight.is_file():
        try:
            state = torch.load(weight, map_location="cpu", weights_only=True)
        except Exception:  # noqa: BLE001 - 老权重里含 Path 对象，退回可信加载
            state = torch.load(weight, map_location="cpu", weights_only=False)
        metrics["best_epoch"] = state.get("epoch")
        if isinstance(state.get("config"), dict):
            metrics["trained_config"] = state["config"]
    (run_dir / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    precise = result["high_precision"].get("test")
    precise_note = (f"|高精确率点召回 {precise['recall']:.4f}" if precise else "|高精确率点：无（达不到目标精度）")
    log(f"结果｜test mAP {result['test_map']:.4f}｜macro-F1 "
        f"{result['test_at_threshold']['macro_f1']:.4f}｜micro-F1 "
        f"{result['test_at_threshold']['micro_f1']:.4f}{precise_note}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())