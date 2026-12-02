"""评估局部 patch 头的肉类输出能否充当全局肉类候选的复核信号。

只读取现有 9 类局部头（steak / pork / chicken duck 已在输出里），不改模型：
1. 在 FoodSeg103 val 上提取每张图的局部峰值和全局肉类概率；
2. 按 key 的稳定哈希切成校准/测试两半；
3. 报告三个肉类的图像级 AUROC/F1、肉类细分类、以及“全局候选 + 局部否决”的效果。

用法（在 food-trainning 目录）：
    python -m tools.eval_localized_meat --split val
    python -m tools.eval_localized_meat --analyze-only runs/localized-meat-eval/val_scores.json
"""

from __future__ import annotations

import argparse
import json
import zlib
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from sklearn.metrics import roc_auc_score

from foodkit.dinov2_head import DINOv2Predictor
from foodkit.localized_ingredients import LABELS, LocalizedIngredients, ingredient_views
from foodkit.mapping import category_of

LABEL_BY_ID = {73: 1, 24: 2, 70: 3, 77: 4, 80: 4, 66: 5, 46: 6, 47: 7, 48: 8}
MEAT_LABELS = ("steak", "pork", "chicken duck")
GLOBAL_MEAT_THRESHOLD = 0.70
LOCAL_MEAT_INDEX = {name: LABELS.index(name) for name in MEAT_LABELS}


def split_of(key: str) -> str:
    return "calibration" if zlib.crc32(key.encode("utf-8")) % 2 == 0 else "test"


def extract(args: argparse.Namespace) -> None:
    device = torch.device(args.device)
    predictor = DINOv2Predictor(Path(args.checkpoint), device)
    localized = LocalizedIngredients(Path(args.localized_checkpoint), predictor.backbone, device)
    source_names = [name.strip() for name in predictor.state["source_classes"]]
    global_meat_names = [name for name in source_names if category_of(name) == "肉类"]
    global_meat_index = {name: source_names.index(name) for name in global_meat_names}
    global_three_index = {name: source_names.index(name) for name in MEAT_LABELS}

    data_dir = Path(args.data)
    labels = json.loads((data_dir / args.split / "labels.json").read_text(encoding="utf-8"))
    keys = sorted(labels, key=lambda key: int(key) if key.isdigit() else key)
    if args.limit:
        keys = keys[: args.limit]

    results = []
    for number, key in enumerate(keys, 1):
        image_path = data_dir / args.split / "images" / f"{key}.jpg"
        with Image.open(image_path) as image:
            image = image.convert("RGB")
            views = ingredient_views(image)
            with torch.inference_mode():
                evidence = localized.evidence(image, views)
            peaks = evidence.flatten(2).max(-1).values
            top1 = peaks.max(0).values.tolist()
            ordered = peaks.sort(dim=0, descending=True).values
            top2 = ordered[1].tolist() if ordered.shape[0] > 1 else top1

        state, selected, probabilities, unknown = predictor.predict(image, confirm_meat=False)
        global_meat = {name: float(probabilities[global_meat_index[name]]) for name in global_meat_names}
        order = np.argsort(-probabilities)[:5]
        global_top = [[source_names[index], float(probabilities[index])] for index in order]

        gt_ids = {int(value) for value in labels[key]}
        gt_local = sorted({LABEL_BY_ID[value] for value in gt_ids if value in LABEL_BY_ID})
        results.append({
            "key": key,
            "split": split_of(key),
            "gt_local": gt_local,
            "local_top1": top1,
            "local_top2": top2,
            "global_meat": global_meat,
            "global_three": {name: float(probabilities[global_three_index[name]]) for name in MEAT_LABELS},
            "global_unknown": unknown,
            "global_top": global_top,
        })
        if number % 50 == 0 or number == len(keys):
            print(f"[{number}/{len(keys)}] {key}", flush=True)

    payload = {
        "split": args.split,
        "labels": list(LABELS),
        "meat_labels": list(MEAT_LABELS),
        "images": results,
    }
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {output} ({len(results)} images)")


def best_threshold(y: np.ndarray, scores: np.ndarray) -> tuple[float, float]:
    best = (0.0, -1.0)
    for threshold in np.linspace(0.0, 1.0, 201):
        predicted = scores >= threshold
        tp = int(np.sum(predicted & (y == 1)))
        fp = int(np.sum(predicted & (y == 0)))
        fn = int(np.sum(~predicted & (y == 1)))
        if tp == 0:
            f1 = 0.0
        else:
            f1 = 2 * tp / (2 * tp + fp + fn)
        if f1 > best[1] + 1e-12:
            best = (float(threshold), float(f1))
    return best


def prf(y: np.ndarray, scores: np.ndarray, threshold: float) -> tuple[float, float, float, int, int, int]:
    predicted = scores >= threshold
    tp = int(np.sum(predicted & (y == 1)))
    fp = int(np.sum(predicted & (y == 0)))
    fn = int(np.sum(~predicted & (y == 1)))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return precision, recall, f1, tp, fp, fn


def auc(y: np.ndarray, scores: np.ndarray) -> float | None:
    if y.min() == y.max():
        return None
    return float(roc_auc_score(y, scores))


def image_scores(item: dict, names: tuple[str, ...]) -> np.ndarray:
    return np.asarray([item["local_top1"][LOCAL_MEAT_INDEX[name]] for name in names], dtype=np.float64)


def analyze(path: Path) -> None:
    payload = json.loads(path.read_text(encoding="utf-8"))
    items = payload["images"]
    calibration = [item for item in items if item["split"] == "calibration"]
    test = [item for item in items if item["split"] == "test"]
    print(f"images: {len(items)} (calibration {len(calibration)}, test {len(test)})")

    # 1. 每个肉类单独做图像级检测：局部 top1 峰值 vs 真值。
    print("\n== per-class image-level detection (local top1) ==")
    print("class            pos/neg   cal_t   cal_f1   test_auc   test_p   test_r   test_f1")
    for name in MEAT_LABELS:
        index = LOCAL_MEAT_INDEX[name]
        train_y = np.asarray([int(index in item["gt_local"]) for item in calibration])
        train_s = np.asarray([item["local_top1"][index] for item in calibration])
        test_y = np.asarray([int(index in item["gt_local"]) for item in test])
        test_s = np.asarray([item["local_top1"][index] for item in test])
        threshold, cal_f1 = best_threshold(train_y, train_s)
        precision, recall, f1, tp, fp, fn = prf(test_y, test_s, threshold)
        test_auc = auc(test_y, test_s)
        print(f"{name:15s} {int(train_y.sum()):3d}/{len(train_y)-int(train_y.sum()):3d}   "
              f"{threshold:.3f}   {cal_f1:.3f}    {f'{test_auc:.3f}' if test_auc is not None else 'n/a':>8s}   "
              f"{precision:.3f}   {recall:.3f}   {f1:.3f}")

    # 2. 任意一种肉：局部 / 全局 / 规则融合。
    print("\n== any-of-three meat detection ==")
    train_y = np.asarray([int(bool(set(item["gt_local"]) & {LOCAL_MEAT_INDEX[n] for n in MEAT_LABELS}))
                          for item in calibration])
    test_y = np.asarray([int(bool(set(item["gt_local"]) & {LOCAL_MEAT_INDEX[n] for n in MEAT_LABELS}))
                         for item in test])
    train_local = np.asarray([image_scores(item, MEAT_LABELS).max() for item in calibration])
    test_local = np.asarray([image_scores(item, MEAT_LABELS).max() for item in test])
    train_global = np.asarray([max(item["global_three"].values()) for item in calibration])
    test_global = np.asarray([max(item["global_three"].values()) for item in test])

    print("signal       cal_t   cal_f1   test_auc   test_p   test_r   test_f1")
    for label, train_s, test_s in (("local", train_local, test_local), ("global", train_global, test_global)):
        threshold, cal_f1 = best_threshold(train_y, train_s)
        precision, recall, f1, tp, fp, fn = prf(test_y, test_s, threshold)
        test_auc = auc(test_y, test_s)
        print(f"{label:11s} {threshold:.3f}   {cal_f1:.3f}    {f'{test_auc:.3f}' if test_auc is not None else 'n/a':>8s}   "
              f"{precision:.3f}   {recall:.3f}   {f1:.3f}")

    # 固定全局阈值，在校准集上挑局部阈值，再在测试集上看规则效果。
    local_threshold, cal_f1 = best_threshold(
        train_y[train_global >= GLOBAL_MEAT_THRESHOLD],
        train_local[train_global >= GLOBAL_MEAT_THRESHOLD],
    )
    predicted = (test_global >= GLOBAL_MEAT_THRESHOLD) & (test_local >= local_threshold)
    tp = int(np.sum(predicted & (test_y == 1)))
    fp = int(np.sum(predicted & (test_y == 0)))
    fn = int(np.sum(~predicted & (test_y == 1)))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    print(f"rule global>={GLOBAL_MEAT_THRESHOLD:.2f} & local>={local_threshold:.3f}: "
          f"test p={precision:.3f} r={recall:.3f} f1={f1:.3f} (tp={tp} fp={fp} fn={fn})")

    # 3. 细分类：只含一种目标肉类的图，局部 argmax 是否选对。
    print("\n== fine-grained top-1 among three meat classes ==")
    counts = {"local": [0, 0], "global": [0, 0]}
    for item in test:
        present = [name for name in MEAT_LABELS if LOCAL_MEAT_INDEX[name] in item["gt_local"]]
        if len(present) != 1:
            continue
        truth = present[0]
        local_name = MEAT_LABELS[int(np.argmax(image_scores(item, MEAT_LABELS)))]
        global_scores = [item["global_three"][name] for name in MEAT_LABELS]
        global_name = MEAT_LABELS[int(np.argmax(global_scores))]
        counts["local"][0] += int(local_name == truth)
        counts["local"][1] += 1
        counts["global"][0] += int(global_name == truth)
        counts["global"][1] += 1
    for label, (correct, total) in counts.items():
        print(f"{label:8s} {correct}/{total} = {correct / total if total else 0:.3f}")

    # 4. 候选级否决：全局肉候选（>=0.70）经局部同类别证据过滤。
    print("\n== candidate-level meat veto ==")
    cal = candidate_rows(calibration)
    tst = candidate_rows(test)
    threshold, cal_f1 = best_threshold(
        np.asarray([row["positive"] for row in cal]),
        np.asarray([row["local"] for row in cal]),
    )
    print(f"calibrated local candidate threshold: {threshold:.3f} (cal f1={cal_f1:.3f})")
    for label, rows in (("test", tst),):
        kept = [row for row in rows if row["local"] >= threshold]
        tp = sum(row["positive"] for row in kept)
        fp = len(kept) - tp
        before_tp = sum(row["positive"] for row in rows)
        before_fp = len(rows) - before_tp
        true_instances = before_tp + sum(
            1 for item in test for name in MEAT_LABELS
            if LOCAL_MEAT_INDEX[name] in item["gt_local"] and item["global_three"][name] < GLOBAL_MEAT_THRESHOLD
        )
        precision = tp / len(kept) if kept else 0.0
        recall = tp / true_instances if true_instances else 0.0
        before_precision = before_tp / len(rows) if rows else 0.0
        before_recall = before_tp / true_instances if true_instances else 0.0
        print(f"{label}: candidates={len(rows)} tp={before_tp} fp={before_fp} "
              f"precision={before_precision:.3f} recall_vs_all_truth={before_recall:.3f}")
        print(f"{label} after veto: kept={len(kept)} tp={tp} fp={fp} "
              f"precision={precision:.3f} recall_vs_all_truth={recall:.3f} "
              f"dropped_tp={before_tp - tp} dropped_fp={before_fp - fp}")


def candidate_rows(items: list[dict]) -> list[dict]:
    rows = []
    for item in items:
        for name in MEAT_LABELS:
            if item["global_three"][name] < GLOBAL_MEAT_THRESHOLD:
                continue
            rows.append({
                "key": item["key"],
                "class": name,
                "positive": int(LOCAL_MEAT_INDEX[name] in item["gt_local"]),
                "global": item["global_three"][name],
                "local": item["local_top1"][LOCAL_MEAT_INDEX[name]],
            })
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=Path("data/foodseg103"))
    parser.add_argument("--split", default="val")
    parser.add_argument("--checkpoint", type=Path, default=Path("runs/ing_dinov2_hybrid/best.pt"))
    parser.add_argument("--localized-checkpoint", type=Path, default=Path("runs/ing_dinov2_localized/best.pt"))
    parser.add_argument("--output", type=Path, default=Path("runs/localized-meat-eval/val_scores.json"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--analyze-only", type=Path, default=None)
    args = parser.parse_args()

    if args.analyze_only:
        analyze(args.analyze_only)
        return
    extract(args)
    analyze(Path(args.output))


if __name__ == "__main__":
    main()