"""看 A 臂（多标签）在某张图上的实际输出：预测集合 vs 真值集合。

用法：
    python tools/demo_ingredients.py                       # 随机抽 5 张测试图
    python tools/demo_ingredients.py --index 12            # 指定某一张
    python tools/demo_ingredients.py --run runs/ab_compare/A_multilabel --threshold 0.96
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from foodkit import multilabel  # noqa: E402
from foodkit.config import DEFAULT_DATA  # noqa: E402
from foodkit.engine import get_device  # noqa: E402
from foodkit.multilabel import load_class_names  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="多标签模型的可读输出")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA / "foodseg103")
    parser.add_argument("--run", type=Path, default=Path("runs/ab_compare/A_multilabel"))
    parser.add_argument("--split", choices=["val", "test"], default="test")
    parser.add_argument("--index", type=int, default=None)
    parser.add_argument("--id", type=str, default=None, help="按图片 id 指定（即输出里 === 后面的那个）")
    parser.add_argument("--count", type=int, default=5)
    parser.add_argument("--threshold", type=float, default=None, help="默认读 rejection/scores 里的最优阈值")
    parser.add_argument("--device", default="auto")
    args = parser.parse_args()

    device = get_device(args.device)
    class_ids = multilabel.load_class_ids(args.data)
    names = load_class_names(args.data)

    weight = args.run / "best.pt"
    if not weight.is_file():
        raise SystemExit(f"缺少 {weight}")
    try:
        state = torch.load(weight, map_location="cpu", weights_only=True)
    except Exception:  # noqa: BLE001 - 早期权重里存了 Path 对象
        state = torch.load(weight, map_location="cpu", weights_only=False)
    saved = state.get("config", {}) if isinstance(state.get("config"), dict) else {}
    size = int(saved.get("size") or 256)
    known_ids = class_ids
    class_ids = state.get("class_ids") or class_ids
    model = multilabel.build_model(len(class_ids), pretrained=False)
    model.load_state_dict(state["model"])
    model.to(device).eval()

    threshold = args.threshold
    if threshold is None:
        metrics_file = args.run / "metrics.json"
        if metrics_file.is_file():
            threshold = float(json.loads(metrics_file.read_text(encoding="utf-8")).get("threshold", 0.58))
        else:
            threshold = 0.58
    print(f"权重：{args.run}（第 {state.get('epoch')} 轮，输入 {size}px，阈值 {threshold:.2f}）")

    dataset = multilabel.MultiLabelDataset(args.data, args.split, class_ids,
                                           multilabel.build_transforms(size)[1])
    if args.index is not None:
        indices = [args.index]
    elif args.id is not None:
        indices = [dataset.identifiers.index(str(args.id))]
    else:
        rng = np.random.default_rng(0)
        indices = rng.choice(len(dataset), size=min(args.count, len(dataset)), replace=False).tolist()

    use_amp = device.type == "cuda"
    known_count = len(known_ids)
    for index in indices:
        image, target = dataset[index]
        with torch.inference_mode(), torch.autocast(device_type=device.type,
                                                    dtype=torch.float16, enabled=use_amp):
            logits = model(image.unsqueeze(0).to(device)).float()[0].cpu().numpy()
        # 只看已知列：第 104 列是"未收录"，不是食材
        probabilities = 1.0 / (1.0 + np.exp(-logits[:known_count].astype("float64")))
        truth = {names.get(class_ids[i], str(class_ids[i]))
                 for i in np.nonzero(target.numpy()[:known_count] > 0.5)[0]}
        predicted = [(names.get(class_ids[i], str(class_ids[i])), float(probabilities[i]))
                     for i in np.argsort(-probabilities)[:8] if probabilities[i] >= threshold]
        predicted_names = {name for name, _ in predicted}
        print(f"\n=== {dataset.identifiers[index]} ===")
        print("  真值  :", "、".join(sorted(truth)) or "（空）")
        print("  预测  :", "、".join(f"{name} {score:.2f}" for name, score in predicted) or "（低于阈值，判为无）")
        print("  命中  :", "、".join(sorted(truth & predicted_names)) or "（无）")
        print("  漏报  :", "、".join(sorted(truth - predicted_names)) or "（无）")
        print("  多报  :", "、".join(sorted(predicted_names - truth)) or "（无）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())