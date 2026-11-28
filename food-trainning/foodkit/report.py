"""产物落盘与报告生成：CSV（带 BOM，Excel 直接双击不乱码）+ 训练曲线 + report.md。

刻意用英文标注重绘图，避免 matplotlib 缺少中文字体时出现方块；正文表格仍是中文。
"""

from __future__ import annotations

import csv
import platform
import sys
import time
from pathlib import Path
from typing import Sequence

import matplotlib

matplotlib.use("Agg")  # 无显示环境；图直接写文件
import matplotlib.pyplot as plt  # noqa: E402
import torch  # noqa: E402

from .checkpoint import read_json, write_json_atomic  # noqa: E402
from .config import PROJECT_ROOT, relative_to_project  # noqa: E402
from .metrics import confusion_pairs, fmt_percent  # noqa: E402


# --------------------------------------------------------------------------- #
# 环境信息
# --------------------------------------------------------------------------- #
def gather_environment() -> dict:
    info = {
        "python": sys.version.split()[0],
        "executable": sys.executable,
        "torch": torch.__version__,
        "cuda_build": torch.version.cuda,
        "cuda_available": torch.cuda.is_available(),
        "platform": platform.platform(),
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    try:
        import torchvision

        info["torchvision"] = torchvision.__version__
    except Exception:  # noqa: BLE001
        info["torchvision"] = "n/a"
    if torch.cuda.is_available():
        properties = torch.cuda.get_device_properties(0)
        info["gpu"] = f"{properties.name} ({properties.total_memory / 1e9:.1f} GB, sm_{properties.major}{properties.minor})"
        info["gpu_count"] = torch.cuda.device_count()
    else:
        info["gpu"] = "无（CPU 模式）"
    return info


# --------------------------------------------------------------------------- #
# CSV / JSON 落盘
# --------------------------------------------------------------------------- #
def write_confusion_csv(path: Path, matrix: torch.Tensor, classes: Sequence[str]) -> None:
    with Path(path).open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["真实\\预测", *classes])
        for class_name, row in zip(classes, matrix.tolist()):
            writer.writerow([class_name, *row])


def write_per_class_csv(path: Path, per_class: Sequence[dict]) -> None:
    with Path(path).open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["class", "support", "predicted", "precision", "recall", "f1"])
        for row in per_class:
            writer.writerow([row["class"], row["support"], row["predicted"],
                             f"{row['precision']:.4f}", f"{row['recall']:.4f}", f"{row['f1']:.4f}"])


def write_test_artifacts(run_dir: Path, metrics: dict, matrix: torch.Tensor, classes: Sequence[str]) -> dict:
    run_dir = Path(run_dir)
    write_json_atomic(run_dir / "test_metrics.json", metrics)
    write_confusion_csv(run_dir / "test_confusion.csv", matrix, classes)
    write_per_class_csv(run_dir / "test_per_class.csv", metrics["per_class"])
    write_json_atomic(run_dir / "rejection.json", metrics.get("rejection", {}))
    return metrics


def write_predictions_csv(path: Path, results: Sequence[dict], topk: int) -> None:
    with Path(path).open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["file", *[f"top{i + 1}_class" for i in range(topk)],
                         *[f"top{i + 1}_probability" for i in range(topk)], "below_threshold"])
        for result in results:
            top = result["top"][:topk]
            padded = top + [{"class": "", "probability": ""}] * (topk - len(top))
            writer.writerow([
                Path(result["path"]).name,
                *[item["class"] for item in padded],
                *[f"{item['probability']:.4f}" if item["probability"] != "" else "" for item in padded],
                result["below_threshold"],
            ])


# --------------------------------------------------------------------------- #
# 训练曲线
# --------------------------------------------------------------------------- #
def plot_curves(history: Sequence[dict], path: Path) -> Path | None:
    if not history:
        return None
    epochs = [row["epoch"] for row in history]
    figure, axes = plt.subplots(1, 2, figsize=(11, 3.8), dpi=130)
    axes[0].plot(epochs, [row["train_loss"] for row in history], marker="o", color="#a34d28")
    axes[0].set_title("Train loss")
    axes[0].set_xlabel("epoch")
    axes[0].grid(alpha=0.3)

    axes[1].plot(epochs, [row["top1"] for row in history], marker="o", label="Top-1", color="#0f766e")
    axes[1].plot(epochs, [row["macro_f1"] for row in history], marker="s", label="Macro-F1", color="#24586f")
    axes[1].set_ylim(0, 1.02)
    axes[1].set_title("Validation metrics")
    axes[1].set_xlabel("epoch")
    axes[1].grid(alpha=0.3)
    axes[1].legend(loc="lower right", framealpha=0.9)
    figure.tight_layout()
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    figure.savefig(path)
    plt.close(figure)
    return Path(path)


# --------------------------------------------------------------------------- #
# report.md
# --------------------------------------------------------------------------- #
def write_report(run_dir: Path, title: str | None = None, notes: Sequence[str] = ()) -> Path:
    run_dir = Path(run_dir)
    history_path = run_dir / "history.json"
    history = read_json(history_path) if history_path.is_file() else []
    test_metrics_path = run_dir / "test_metrics.json"
    test_metrics = read_json(test_metrics_path) if test_metrics_path.is_file() else None
    rejection_path = run_dir / "rejection.json"
    rejection = read_json(rejection_path) if rejection_path.is_file() else {}
    checkpoint_meta: dict = {}
    if (run_dir / "best.pt").is_file():
        try:
            checkpoint_meta = torch.load(run_dir / "best.pt", map_location="cpu", weights_only=True)
            checkpoint_meta = {"classes": checkpoint_meta.get("classes", []),
                               "config": checkpoint_meta.get("config", {}),
                               "epoch": checkpoint_meta.get("epoch"),
                               "arch": checkpoint_meta.get("arch")}
        except Exception:  # noqa: BLE001 - 报告不能因为权重读不出来就整体失败
            checkpoint_meta = {}

    environment = gather_environment()
    name = title or run_dir.name
    lines: list[str] = [f"# 训练报告 · {name}", ""]
    lines.append(f"> 生成时间 {environment['generated_at']}；"
                 f"本报告全部数字来自 `{relative_to_project(run_dir)}` 下的 history.json / test_metrics.json / test_confusion.csv。")
    lines.append("")

    # 1. 环境
    lines.append("## 1. 环境")
    lines.append("")
    lines.append("| 项 | 值 |")
    lines.append("| --- | --- |")
    for key in ("python", "executable", "torch", "torchvision", "cuda_build", "cuda_available", "gpu", "platform"):
        lines.append(f"| {key} | `{environment.get(key)}` |")
    lines.append("")

    # 2. 配置
    config = checkpoint_meta.get("config", {})
    if config or checkpoint_meta:
        lines.append("## 2. 训练配置")
        lines.append("")
        lines.append("| 项 | 值 |")
        lines.append("| --- | --- |")
        lines.append(f"| 架构 | `{checkpoint_meta.get('arch')}` |")
        lines.append(f"| 类别数 | {len(checkpoint_meta.get('classes', []))} |")
        lines.append(f"| 最佳轮次 | {checkpoint_meta.get('epoch')} |")
        for key, value in config.items():
            lines.append(f"| {key} | `{value}` |")
        lines.append("")

    # 3. 逐轮
    if history:
        lines.append("## 3. 逐轮结果")
        lines.append("")
        lines.append("| 轮 | 训练损失 | Top-1 | Top-5 | Macro-F1 | 耗时(秒) | 速度(img/s) | 主干冻结 |")
        lines.append("| ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |")
        for row in history:
            topk_value = row.get("top5")
            topk_text = f"{topk_value:.4f}" if isinstance(topk_value, (int, float)) else "—"
            lines.append(
                f"| {row['epoch']} | {row['train_loss']:.4f} | {row['top1']:.4f} | "
                f"{topk_text} | {row['macro_f1']:.4f} | "
                f"{row['seconds']} | {row.get('img_per_s', '—')} | {'是' if row.get('frozen') else '否'} |"
            )
        lines.append("")
        curves = plot_curves(history, run_dir / "curves.png")
        if curves is not None:
            lines.append(f"![训练曲线]({curves.name})")
            lines.append("")
        total_seconds = sum(row["seconds"] for row in history)
        lines.append(f"总训练耗时约 {total_seconds / 60:.1f} 分钟（{len(history)} 轮）。")
        lines.append("")

    # 4. 测试
    if test_metrics is None:
        lines.append("## 4. 独立测试")
        lines.append("")
        lines.append("尚未运行 `python food.py test`，没有独立测试结果。")
        lines.append("")
    else:
        lines.append("## 4. 独立测试结果")
        lines.append("")
        lines.append("| 指标 | 值 |")
        lines.append("| --- | --- |")
        lines.append(f"| 测试样本 | {test_metrics.get('samples')} |")
        lines.append(f"| Top-1 | **{fmt_percent(test_metrics.get('top1'))}** |")
        topk_key = f"top{test_metrics.get('topk_k')}"
        lines.append(f"| Top-{test_metrics.get('topk_k')} | {fmt_percent(test_metrics.get(topk_key))} |")
        lines.append(f"| Macro-F1 | **{fmt_percent(test_metrics.get('macro_f1'))}** |")
        lines.append(f"| TTA | `{test_metrics.get('tta', 'none')}` |")
        lines.append(f"| 权重轮次 | {test_metrics.get('best_epoch')} |")
        if rejection:
            lines.append(f"| 拒识阈值 | {rejection.get('threshold', 0):.4f}（覆盖率 {fmt_percent(rejection.get('coverage'))}，"
                         f"接受样本精度 {fmt_percent(rejection.get('precision'))}） |")
        lines.append("")

        per_class = sorted(test_metrics.get("per_class", []), key=lambda row: row["f1"])
        if per_class:
            lines.append("## 5. 逐类表现（F1 升序，最差在前）")
            lines.append("")
            lines.append("| 类别 | 精确率 | 召回率 | F1 | 测试支持数 |")
            lines.append("| --- | ---: | ---: | ---: | ---: |")
            for row in per_class:
                lines.append(f"| {row['class']} | {fmt_percent(row['precision'])} | "
                             f"{fmt_percent(row['recall'])} | {fmt_percent(row['f1'])} | {row['support']} |")
            lines.append("")

        confusion_path = run_dir / "test_confusion.csv"
        if confusion_path.is_file() and checkpoint_meta.get("classes"):
            lines.append("## 6. 最常混淆的类别对")
            lines.append("")
            matrix = _read_matrix(confusion_path, len(checkpoint_meta["classes"]))
            pairs = confusion_pairs(matrix, checkpoint_meta["classes"], top_n=15)
            if pairs:
                lines.append("| 真实类 | 被判为 | 次数 | 占该真实类比例 |")
                lines.append("| --- | --- | ---: | ---: |")
                for pair in pairs:
                    lines.append(f"| {pair['true']} | {pair['predicted']} | {pair['count']} | "
                                 f"{fmt_percent(pair['share_of_true'])} |")
            else:
                lines.append("没有出现跨类混淆。")
            lines.append("")

    # 7. 口径与限制
    lines.extend([
        "## 7. 口径与限制",
        "",
        "- 测试集只含**已知类别**。遇到没收录的菜，模型照样会给出一个置信度不低的结果；"
        "`rejection.json` 里的阈值只是同分布内的精度校准，**不是开集/未知识别检测**。",
        "- 单张照片不足以估计份量与热量，本模型只回答「是哪一类」，不产出营养数值。",
        "- 指标只在当前数据分布上有效。Food-101 的分数只衡量 Food-101；食堂/家常照片以自建测试集为准。",
        "- 每轮耗时受笔记本功耗策略与降频影响，横向比较时看 img/s 与同一台机器内的相对变化。",
        "",
    ])
    if notes:
        lines.append("## 8. 本次补充说明")
        lines.append("")
        lines.extend(f"- {note}" for note in notes)
        lines.append("")

    path = run_dir / "report.md"
    path.write_text("\n".join(lines), encoding="utf-8")
    return path


def _read_matrix(path: Path, size: int) -> torch.Tensor:
    rows: list[list[int]] = []
    with Path(path).open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.reader(handle)
        next(reader, None)
        for row in reader:
            rows.append([int(value) for value in row[1:]])
    return torch.tensor(rows, dtype=torch.long) if rows else torch.zeros(size, size, dtype=torch.long)


def default_run_dir(name: str) -> Path:
    return PROJECT_ROOT / "runs" / name