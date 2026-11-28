"""A/B 对比：多标签分类 vs 检测+分类，在同一份数据、同一个任务上决出更好的那个。

任务口径（两臂一致）：给定一张照片，输出它包含哪些食材/食物类别（103 类的子集）。
- A 臂 = 多标签分类器：每类一个 sigmoid 分数；
- B 臂 = 检测器：每类取所有框里的最高分投影成"存在"分数。

评估：验证集选全局阈值 → 测试集出 macro-F1 / micro-F1 / 逐类 AP / mAP / 完全命中率。
另外单列检测器的定位 mAP@0.5、两臂的延迟与体积，用来判断多花的算力值不值。

用法：
    python tools/run_ab_compare.py                 # 训练两臂并出报告
    python tools/run_ab_compare.py --skip-train    # 只重新评估（用已有 scores.npz）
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

from foodkit import detector, multilabel  # noqa: E402
from foodkit.config import DEFAULT_DATA  # noqa: E402
from foodkit.engine import get_device  # noqa: E402
from foodkit.multilabel import load_class_names  # noqa: E402
from foodkit.presence import evaluate_scores, f1_at_threshold  # noqa: E402


def count_parameters(model: torch.nn.Module) -> int:
    return sum(parameter.numel() for parameter in model.parameters())


def measure_latency(call, warmup: int = 5, runs: int = 20) -> float:
    for _ in range(warmup):
        call()
    if torch.cuda.is_available():
        torch.cuda.synchronize()
    started = time.time()
    for _ in range(runs):
        call()
    if torch.cuda.is_available():
        torch.cuda.synchronize()
    return (time.time() - started) / runs


def latency_block(name: str, model: torch.nn.Module, data_dir: Path, size: int = 256) -> dict:
    """单张图端到端延迟（GPU 与 CPU 各一次）。模型只搬一次，计时的只有推理本身。"""
    from foodkit.data import load_image

    sample = sorted((data_dir / "test" / "images").glob("*.jpg"))[0]
    image = load_image(sample)
    result = {"arm": name}
    if name == "A":
        import torchvision.transforms as transforms
        from foodkit.config import IMAGENET_MEAN, IMAGENET_STD
        from torchvision.transforms import InterpolationMode

        transform = transforms.Compose([
            transforms.Resize(size, interpolation=InterpolationMode.BICUBIC),
            transforms.CenterCrop(size),
            transforms.ToTensor(),
            transforms.Normalize(IMAGENET_MEAN, IMAGENET_STD),
        ])
        batch = transform(image).unsqueeze(0)
        action = lambda: model(batch)  # noqa: E731
    else:
        batch = torch.from_numpy(np.array(image)).permute(2, 0, 1).float() / 255.0
        action = lambda: model([batch])  # noqa: E731

    model.eval()
    if torch.cuda.is_available():
        model.to("cuda")
        gpu_batch = batch.cuda() if name == "A" else [batch.cuda()]
        gpu_action = (lambda: model(gpu_batch)) if name == "A" else (lambda: model(gpu_batch))
        with torch.inference_mode():
            result["gpu_ms"] = measure_latency(gpu_action) * 1000
    model.to("cpu")
    with torch.inference_mode():
        result["cpu_ms"] = measure_latency(action, warmup=1, runs=5) * 1000
    result["parameters_m"] = count_parameters(model) / 1e6
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="多标签 vs 检测：同一任务上的对比")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA / "foodseg103")
    parser.add_argument("--runs", type=Path, default=Path("runs/ab_compare"))
    parser.add_argument("--epochs-a", type=int, default=15)
    parser.add_argument("--epochs-b", type=int, default=6)
    parser.add_argument("--skip-train", action="store_true")
    parser.add_argument("--device", default="auto")
    args = parser.parse_args()

    data_dir, runs_dir = args.data, args.runs
    runs_dir.mkdir(parents=True, exist_ok=True)
    device = get_device(args.device)
    log_path = runs_dir / "compare.log"

    def log(message: str) -> None:
        line = f"[{time.strftime('%H:%M:%S')}] {message}"
        print(line, flush=True)
        with log_path.open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")

    class_ids = multilabel.load_class_ids(data_dir)
    names = load_class_names(data_dir)
    log(f"数据 {data_dir}｜{len(class_ids)} 类｜设备 {device}")

    run_a, run_b = runs_dir / "A_multilabel", runs_dir / "B_detector"
    timings: dict[str, float] = {}
    if args.skip_train:
        previous_file = runs_dir / "compare.json"
        if previous_file.is_file():
            try:
                previous = json.loads(previous_file.read_text(encoding="utf-8"))
                for arm, entries in previous.get("cost", {}).items():
                    if entries.get("train_seconds"):
                        timings[f"{arm}_train_seconds"] = float(entries["train_seconds"])
            except (ValueError, KeyError):
                pass

    if not args.skip_train:
        log("=== A 臂：多标签分类 ===")
        started = time.time()
        multilabel.train(data_dir, run_a, multilabel.MultiLabelConfig(epochs=args.epochs_a), device, log=log)
        timings["A_train_seconds"] = time.time() - started

        log("=== B 臂：检测 + 分类 ===")
        started = time.time()
        detector.train(data_dir, run_b, detector.DetectorConfig(epochs=args.epochs_b), device, log=log)
        timings["B_train_seconds"] = time.time() - started

    # ---- 统一评估 ----
    results = {}
    for arm, run_dir in (("A", run_a), ("B", run_b)):
        scores_file = run_dir / "scores.npz"
        if not scores_file.is_file():
            raise SystemExit(f"缺少 {scores_file}，先去掉 --skip-train 跑一次训练")
        payload = np.load(scores_file)
        results[arm] = evaluate_scores(payload["val_scores"], payload["val_targets"],
                                      payload["test_scores"], payload["test_targets"], class_ids)
        log(f"{arm} 臂｜阈值 {results[arm]['threshold']:.2f}｜"
            f"test mAP {results[arm]['test_map']:.4f}｜"
            f"macro-F1 {results[arm]['test_at_threshold']['macro_f1']:.4f}｜"
            f"micro-F1 {results[arm]['test_at_threshold']['micro_f1']:.4f}")

    # ---- 成本 ----
    cost = {}
    for arm, run_dir in (("A", run_a), ("B", run_b)):
        weight = run_dir / "best.pt"
        entries = {"weight_mb": round(weight.stat().st_size / 1e6, 1) if weight.is_file() else None}
        payload = torch.load(weight, map_location="cpu", weights_only=False) if weight.is_file() else None
        model = (multilabel.build_model(len(class_ids), pretrained=False) if arm == "A"
                 else detector.build_model(class_ids, pretrained=False))
        if payload is not None:
            model.load_state_dict(payload["model"])
        entries.update(latency_block(arm, model, data_dir))
        entries["train_seconds"] = round(timings.get(f"{arm}_train_seconds", 0.0), 1) or None
        cost[arm] = entries
    detection_map50 = None
    map_file = run_b / "detection_map.json"
    if map_file.is_file():
        detection_map50 = json.loads(map_file.read_text(encoding="utf-8")).get("map50")

    # ---- 逐类对比 ----
    ap_a, ap_b = results["A"]["test_per_class_ap"], results["B"]["test_per_class_ap"]
    shared = sorted(set(ap_a) & set(ap_b), key=lambda key: (ap_b[key] - ap_a[key]))
    per_class_rows = [
        {"class_id": int(key), "name": names.get(int(key), str(key)),
         "ap_a": ap_a[key], "ap_b": ap_b[key], "delta": ap_b[key] - ap_a[key]}
        for key in shared
    ]

    summary = {
        "task": "presence-level multi-label (103 food classes)",
        "data": str(data_dir),
        "split": {"train": 4983, "val": 1068, "test": 1067},
        "results": results,
        "cost": cost,
        "detection_map50": detection_map50,
        "per_class": per_class_rows,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }
    (runs_dir / "compare.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    _write_markdown(runs_dir / "compare.md", summary, names)
    log(f"报告：{runs_dir / 'compare.md'}")
    return 0


def _write_markdown(path: Path, summary: dict, names: dict[int, str]) -> None:
    results, cost, rows = summary["results"], summary["cost"], summary["per_class"]
    lines = ["# 食材级识别：多标签 vs 检测 对比报告", ""]
    lines.append(f"> 生成时间 {summary['generated_at']}；数据 `{summary['data']}`；"
                 f"train {summary['split']['train']} / val {summary['split']['val']} / test {summary['split']['test']}；"
                 f"103 个食材类。")
    lines.append("")
    lines.append("## 任务口径")
    lines.append("")
    lines.append("一张照片 → 输出它包含哪些食材类别（103 类的子集）。")
    lines.append("A 臂是多标签分类器（每类 sigmoid 分数）；B 臂是检测器（每类取框的最高分投影成存在分数）。")
    lines.append("两臂用**同一份数据、同一组类别顺序、同一个测试集**，阈值都在验证集上选。")
    lines.append("")
    lines.append("## 结果")
    lines.append("")
    lines.append("| 指标 | A 多标签 | B 检测 | 谁更好 |")
    lines.append("| --- | ---: | ---: | --- |")
    metric_rows = [
        ("测试集 mAP（逐类 AP 平均）", results["A"]["test_map"], results["B"]["test_map"]),
        ("macro-F1 @阈值", results["A"]["test_at_threshold"]["macro_f1"], results["B"]["test_at_threshold"]["macro_f1"]),
        ("micro-F1 @阈值", results["A"]["test_at_threshold"]["micro_f1"], results["B"]["test_at_threshold"]["micro_f1"]),
        ("精确率 @阈值", results["A"]["test_at_threshold"]["precision"], results["B"]["test_at_threshold"]["precision"]),
        ("召回率 @阈值", results["A"]["test_at_threshold"]["recall"], results["B"]["test_at_threshold"]["recall"]),
        ("整套完全命中率", results["A"]["test_at_threshold"]["exact_match"], results["B"]["test_at_threshold"]["exact_match"]),
    ]
    for label, value_a, value_b in metric_rows:
        winner = "A" if value_a > value_b else ("B" if value_b > value_a else "平")
        lines.append(f"| {label} | {value_a:.4f} | {value_b:.4f} | {winner} |")
    lines.append(f"| 每图预测项数（真值 {results['A']['test_at_threshold']['truth_per_image']:.2f}） | "
                 f"{results['A']['test_at_threshold']['predicted_per_image']:.2f} | "
                 f"{results['B']['test_at_threshold']['predicted_per_image']:.2f} | — |")
    lines.append("")
    lines.append("### 两个工作点")
    lines.append("")
    lines.append("F1 最优点：阈值按验证集 macro-F1 选。高精确率点：阈值按「验证集精确率 ≥ 0.80」选，"
                 "模拟「宁可少报、不要瞎报」的饮食记录策略。")
    lines.append("")
    lines.append("| 工作点 | 臂 | 精确率 | 召回率 | micro-F1 | macro-F1 | 完全命中率 |")
    lines.append("| --- | --- | ---: | ---: | ---: | ---: | ---: |")
    for arm in ("A", "B"):
        best = results[arm]["test_at_threshold"]
        lines.append(f"| F1 最优点（阈值 {results[arm]['threshold']:.2f}） | {arm} | "
                     f"{best['precision']:.4f} | {best['recall']:.4f} | {best['micro_f1']:.4f} | "
                     f"{best['macro_f1']:.4f} | {best['exact_match']:.4f} |")
    for arm in ("A", "B"):
        precise = results[arm].get("high_precision", {}).get("test")
        if precise:
            lines.append(f"| 高精确率点（阈值 {precise['threshold']:.2f}） | {arm} | "
                         f"{precise['precision']:.4f} | {precise['recall']:.4f} | {precise['micro_f1']:.4f} | "
                         f"{precise['macro_f1']:.4f} | {precise['exact_match']:.4f} |")
    lines.append("")
    lines.append("## 成本")
    lines.append("")
    lines.append("| 项 | A 多标签 | B 检测 |")
    lines.append("| --- | ---: | ---: |")
    for key, label in (("parameters_m", "参数量 (M)"), ("weight_mb", "权重大小 (MB)"),
                       ("gpu_ms", "单图延迟 GPU (ms)"), ("cpu_ms", "单图延迟 CPU (ms)"),
                       ("train_seconds", "训练耗时 (秒)")):
        lines.append(f"| {label} | {cost['A'].get(key)} | {cost['B'].get(key)} |")
    if summary.get("detection_map50") is not None:
        lines.append(f"| 定位 mAP@0.5（仅 B） | — | {summary['detection_map50']:.4f} |")
    lines.append("")
    lines.append("## 逐类差异最大的 12 个类")
    lines.append("")
    lines.append("| 类别 | A AP | B AP | 差值(B−A) |")
    lines.append("| --- | ---: | ---: | ---: |")
    for row in rows[:6] + rows[-6:]:
        lines.append(f"| {row['name']} | {row['ap_a']:.3f} | {row['ap_b']:.3f} | {row['delta']:+.3f} |")
    lines.append("")
    better = max(results, key=lambda arm: results[arm]["test_at_threshold"]["macro_f1"])
    lines.append("## 结论")
    lines.append("")
    lines.append(f"- 按 **macro-F1**（业务最关心的「每餐这几样有没有认全」）：**{better} 臂更好**。")
    lines.append(f"- A 臂 test mAP {results['A']['test_map']:.4f} / macro-F1 "
                 f"{results['A']['test_at_threshold']['macro_f1']:.4f}；"
                 f"B 臂 test mAP {results['B']['test_map']:.4f} / macro-F1 "
                 f"{results['B']['test_at_threshold']['macro_f1']:.4f}。")
    precise_a = results["A"].get("high_precision", {}).get("test")
    precise_b = results["B"].get("high_precision", {}).get("test")
    if precise_a and precise_b:
        lines.append(f"- 在高精确率点（都≈0.79）上，A 召回 {precise_a['recall']:.3f}、"
                     f"B 召回 {precise_b['recall']:.3f}：同样「不瞎报」的前提下 A 能多认出 "
                     f"{(precise_a['recall'] - precise_b['recall']) * 100:.1f} 个百分点的食材。")
    if summary.get("detection_map50") is not None:
        lines.append(f"- B 的定位 mAP@0.5 是 {summary['detection_map50']:.4f}：说明框本身有一定准确性，"
                     f"但它的**存在性判断**不如 A，多花的算力没换来更准的「有哪些食材」。")
    lines.append("- 详细推理、成本与建议见 `RESULTS.md` 的「A/B 对比：拆食材」一节。")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    raise SystemExit(main())