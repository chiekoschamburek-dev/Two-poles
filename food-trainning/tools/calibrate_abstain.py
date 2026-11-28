"""标定开集拒识：用「已知图」与「没见过的菜品」测未知判定能力。

关键约束：未知集必须与训练时用过的未知图**按类隔离**（见 tools/make_unknown_pool.py），
否则 TPR 只是"记住了这些图"，对真正没见过的菜毫无保证。

两类模型都支持：
- 只有 103 类的旧模型 → 用 max_prob / top3_sum / max_logit / 马氏距离 打分；
- 带第 104 类「未收录」头的模型 → 额外用 `unknown_head`（1 − P(未收录)）打分。

产出 `runs/<run>/abstain.json`，并打印与「最大概率」基线的对比。
用法：
    python tools/calibrate_abstain.py --run runs/ing_unknown
    python tools/calibrate_abstain.py --run runs/ing_final    # 老模型，做对照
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
from foodkit.abstain import FeatureStats, auroc, calibrate, image_scores  # noqa: E402
from foodkit.config import DEFAULT_DATA  # noqa: E402
from foodkit.engine import get_device  # noqa: E402
from foodkit.multilabel import MultiLabelDataset  # noqa: E402


@torch.inference_mode()
def forward_all(model, paths: list[Path], transform, device: torch.device,
                batch_size: int = 32, want_features: bool = False):
    """一次前向同时拿到 logits（和可选的池化特征），避免重复读图。"""
    from foodkit.data import load_image

    model.eval()
    use_amp = device.type == "cuda"
    logit_chunks: list[np.ndarray] = []
    feature_chunks: list[np.ndarray] = []
    started = time.time()
    for start in range(0, len(paths), batch_size):
        batch = torch.stack([transform(load_image(path)) for path in paths[start:start + batch_size]]).to(device)
        with torch.autocast(device_type=device.type, dtype=torch.float16, enabled=use_amp):
            logits = model(batch)
            if want_features:
                pooled = torch.nn.functional.adaptive_avg_pool2d(model.features(batch).float(), 1).flatten(1)
        logit_chunks.append(logits.float().cpu().numpy())
        if want_features:
            feature_chunks.append(pooled.cpu().numpy())
        done = start + len(batch)
        if start and (start // batch_size) % 10 == 0:
            print(f"  {done}/{len(paths)}（{done / max(1e-6, time.time() - started):.0f} 张/秒）", flush=True)
    logits = np.concatenate(logit_chunks) if logit_chunks else np.zeros((0, 0), dtype=np.float32)
    features = np.concatenate(feature_chunks) if feature_chunks else None
    return logits, features


def unknown_head_score(logits: np.ndarray, unknown_index: int) -> np.ndarray:
    """1 − P(未收录)：越大越像已知，与其它分数同向。"""
    probability = 1.0 / (1.0 + np.exp(-logits[:, unknown_index].astype(np.float64)))
    return 1.0 - probability


def main() -> int:
    parser = argparse.ArgumentParser(description="标定开集拒识")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA)
    parser.add_argument("--run", type=Path, default=Path("runs/ing_unknown"))
    parser.add_argument("--target-accept", type=float, default=0.95)
    parser.add_argument("--device", default="auto")
    args = parser.parse_args()

    seg_dir = args.data / "foodseg103"
    eval_file = seg_dir / "unknown_eval.json"
    if not eval_file.is_file():
        raise SystemExit(f"缺少 {eval_file}；先跑 tools/make_unknown_pool.py")
    device = get_device(args.device)

    def log(message: str) -> None:
        print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)

    weight = args.run / "best.pt"
    if not weight.is_file():
        raise SystemExit(f"缺少 {weight}")
    try:
        state = torch.load(weight, map_location="cpu", weights_only=True)
    except Exception:  # noqa: BLE001
        state = torch.load(weight, map_location="cpu", weights_only=False)
    saved = state.get("config", {}) if isinstance(state.get("config"), dict) else {}
    size = int(saved.get("size") or 320)
    class_ids = state.get("class_ids") or multilabel.load_class_ids(seg_dir)
    known_count = len(multilabel.load_class_ids(seg_dir))
    has_unknown_head = len(class_ids) > known_count
    unknown_index = known_count if has_unknown_head else None

    model = multilabel.build_model(len(class_ids), pretrained=False).to(device)
    model.load_state_dict(state["model"])
    _, transform = multilabel.build_transforms(size)
    log(f"模型 {args.run}（第 {state.get('epoch')} 轮，{size}px，{len(class_ids)} 类"
        f"{'，含未收录头' if has_unknown_head else ''}）")

    val_set = MultiLabelDataset(seg_dir, "val", class_ids, transform)
    test_set = MultiLabelDataset(seg_dir, "test", class_ids, transform)
    eval_payload = json.loads(eval_file.read_text(encoding="utf-8"))
    unknown_paths = [Path(path) for path in eval_payload["images"] if Path(path).is_file()]
    log(f"已知集 val {len(val_set)} / test {len(test_set)}；未知集 {len(unknown_paths)} 张"
        f"（{len(eval_payload['classes'])} 个训练时没见过的类）")

    val_logits, val_features = forward_all(model, list(val_set.paths), transform, device, want_features=True)
    test_logits, test_features = forward_all(model, list(test_set.paths), transform, device, want_features=True)
    unknown_logits, unknown_features = forward_all(model, unknown_paths, transform, device, want_features=True)

    known_scores = image_scores(val_logits[:, :known_count])
    known_scores["mahalanobis"] = None  # 占位，稍后填
    unknown_scores = image_scores(unknown_logits[:, :known_count])
    unknown_scores["mahalanobis"] = None

    stats = FeatureStats().fit(val_features)
    known_scores["mahalanobis"] = stats.known_score(val_features)
    unknown_scores["mahalanobis"] = stats.known_score(unknown_features)

    if has_unknown_head:
        known_scores["unknown_head"] = unknown_head_score(val_logits, unknown_index)
        unknown_scores["unknown_head"] = unknown_head_score(unknown_logits, unknown_index)

    report = calibrate(known_scores, unknown_scores, target_accept=args.target_accept)
    test_scores = image_scores(test_logits[:, :known_count])
    test_scores["mahalanobis"] = stats.known_score(test_features)
    if has_unknown_head:
        test_scores["unknown_head"] = unknown_head_score(test_logits, unknown_index)
    for name, entry in report["scores"].items():
        if name in test_scores:
            entry["test_known_accept_rate"] = float((test_scores[name] >= entry["threshold"]).mean())

    report["in_distribution"] = {"val": len(val_logits), "test": len(test_logits)}
    report["unknown"] = {
        "images": len(unknown_logits),
        "classes": len(eval_payload["classes"]),
        "class_names": eval_payload["classes"],
        "source": "Food-101 中与 FoodSeg103 无对应关系、且**训练时未使用**的类",
    }
    report["model"] = str(args.run)
    report["has_unknown_head"] = bool(has_unknown_head)
    report["generated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    (args.run / "abstain.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    best = report["scores"][report["recommended_score"]]
    log(f"推荐分数 {report['recommended_score']}：AUROC {best['auroc']:.3f}｜"
        f"阈值 {best['threshold']:.3f}｜已知接受 {best.get('test_known_accept_rate', float('nan')):.1%}｜"
        f"未知检出 {best['unknown_detection_rate']:.1%}")
    for name, entry in report["scores"].items():
        log(f"  {name:<12} AUROC {entry['auroc']:.3f}  TPR {entry['unknown_detection_rate']:.1%}  "
            f"阈值 {entry['threshold']:.3f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())