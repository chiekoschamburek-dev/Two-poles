"""训练与评估循环。

设计要点（每条都能对应到本机实测数据或踩坑记录）：
- CUDA fp16 AMP + GradScaler，bs=64 实测 605 img/s、峰值显存 3.07 GB。
- 主干/分类头两组学习率 + warmup + 余弦退火，`--freeze-epochs` 可先只训分类头。
- 每轮写 `last.pt`/`history.json`（原子写），中断后用同参数 `--resume` 接着跑。
- 最佳轮次按 `--select`（默认 macro_f1）挑选：自建数据必然不均衡，只看 top-1 会漏掉小类。
"""

from __future__ import annotations

import csv
import math
import time
from pathlib import Path
from typing import Sequence

import torch
from torch import nn

from .checkpoint import (
    build_checkpoint,
    classes_mismatch,
    config_mismatch,
    load_checkpoint,
    prepare_run_dir,
    save_checkpoint,
    write_json_atomic,
)
from .data import load_image, make_loader
from .metrics import MetricAccumulator, calibrate_rejection
from .model import build_model, count_parameters, set_backbone_trainable, split_parameters


# --------------------------------------------------------------------------- #
# 基础设施
# --------------------------------------------------------------------------- #
class RunLogger:
    """同时写 stdout 和 run.log；后台跑训练时靠这个文件回看。"""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)

    def __call__(self, message: str) -> None:
        line = f"[{time.strftime('%H:%M:%S')}] {message}"
        print(line, flush=True)
        with self.path.open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")


def get_device(name: str = "auto") -> torch.device:
    if name == "auto":
        name = "cuda" if torch.cuda.is_available() else "cpu"
    if name == "cuda" and not torch.cuda.is_available():
        raise SystemExit("CUDA 不可用。用同一个 `python` 跑 `python food.py check` 确认环境。")
    return torch.device(name)


def describe_device(device: torch.device) -> str:
    if device.type == "cuda":
        properties = torch.cuda.get_device_properties(device)
        return f"cuda · {properties.name} · {properties.total_memory / 1e9:.1f} GB · sm_{properties.major}{properties.minor}"
    return "cpu"


def maybe_compile(model: nn.Module) -> nn.Module:
    """torch.compile 在 Windows 上依赖 Triton，默认不启用；留个钩子方便以后加。"""
    return model


# --------------------------------------------------------------------------- #
# 评估
# --------------------------------------------------------------------------- #
def evaluate(model: nn.Module, loader, device: torch.device, classes: Sequence[str],
             tta: str = "none") -> tuple[dict, torch.Tensor, MetricAccumulator]:
    """返回 (指标字典, 混淆矩阵, 累积器)。混淆矩阵行=真实类，列=预测类。"""
    model.eval()
    accumulator = MetricAccumulator(len(classes))
    use_amp = device.type == "cuda"
    with torch.inference_mode():
        for images, labels in loader:
            images = images.to(device, non_blocking=True)
            labels = labels.to(device, non_blocking=True)
            with torch.autocast(device_type=device.type, dtype=torch.float16, enabled=use_amp):
                probabilities = model(images).softmax(dim=1)
                if tta == "flip":
                    flipped = model(torch.flip(images, dims=[3])).softmax(dim=1)
                    probabilities = (probabilities + flipped) / 2
            accumulator.update(probabilities, labels)
    metrics = accumulator.compute(list(classes))
    metrics["tta"] = tta
    return metrics, accumulator.matrix.clone(), accumulator


# --------------------------------------------------------------------------- #
# 训练
# --------------------------------------------------------------------------- #
def fit(*, run_dir: Path, model: nn.Module, train_loader, val_loader, classes: Sequence[str],
        config: dict, device: torch.device, arch: str, epochs: int, lr_backbone: float,
        lr_head: float, weight_decay: float, label_smoothing: float, warmup_epochs: int,
        freeze_epochs: int, select: str = "macro_f1", resume: bool = False,
        force: bool = False, seed: int = 42, log_every: int = 100,
        gpu_augment=None) -> dict:
    run_dir = prepare_run_dir(Path(run_dir), resume=resume, force=force)
    log = RunLogger(run_dir / "run.log")
    select_key = "top1" if select == "top1" else "macro_f1"

    backbone_parameters, head_parameters = split_parameters(model)
    optimizer = torch.optim.AdamW(
        [
            {"params": backbone_parameters, "lr": lr_backbone},
            {"params": head_parameters, "lr": lr_head},
        ],
        weight_decay=weight_decay,
    )

    def lr_lambda(epoch_index: int) -> float:
        if warmup_epochs > 0 and epoch_index < warmup_epochs:
            return (epoch_index + 1) / warmup_epochs
        remaining = max(1, epochs - warmup_epochs)
        progress = min(1.0, max(0.0, (epoch_index - warmup_epochs) / remaining))
        return 0.5 * (1.0 + math.cos(math.pi * progress))

    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda)
    use_amp = device.type == "cuda"
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp)
    loss_function = nn.CrossEntropyLoss(label_smoothing=label_smoothing)

    start_epoch, history, best = 0, [], -1.0
    best_path, last_path = run_dir / "best.pt", run_dir / "last.pt"

    if resume:
        state = load_checkpoint(last_path)
        problems = config_mismatch(config, state.get("config", {}))
        class_problem = classes_mismatch(state.get("classes", []), list(classes))
        if problems or class_problem:
            raise SystemExit(
                "续训参数与保存的不一致，拒绝继续：\n  "
                + "\n  ".join(problems + ([class_problem] if class_problem else []))
            )
        model.load_state_dict(state["model"])
        optimizer.load_state_dict(state["optimizer"])
        scheduler.load_state_dict(state["scheduler"])
        if use_amp and state.get("scaler"):
            scaler.load_state_dict(state["scaler"])
        start_epoch = int(state.get("epoch", 0))
        history = list(state.get("history", []))
        best = max((row.get(select_key, -1.0) for row in history), default=-1.0)
        log(f"续训：已有 {len(history)} 轮，从第 {start_epoch + 1} 轮开始，当前最佳 {select_key}={best:.4f}")

    parameters = count_parameters(model)
    log(f"运行目录 {run_dir}")
    log(f"设备 {describe_device(device)} | {arch} | 参数 {parameters['total'] / 1e6:.1f}M | "
        f"{len(classes)} 类 | train {len(train_loader.dataset)} / val {len(val_loader.dataset)}")
    log(f"超参 epochs={epochs} bs={train_loader.batch_size} lr=({lr_backbone}, {lr_head}) "
        f"wd={weight_decay} ls={label_smoothing} warmup={warmup_epochs} freeze={freeze_epochs} "
        f"select={select_key} amp={use_amp}")

    history_path = run_dir / "history.json"
    history_csv_path = run_dir / "history.csv"
    _write_history_csv(history_csv_path, history)

    if start_epoch >= epochs:
        log(f"{epochs} 轮已经全部完成；最佳权重在 {best_path}")
        return {"history": history, "best": best, "best_epoch": _best_epoch(history, select_key)}

    for epoch in range(start_epoch, epochs):
        frozen = epoch < freeze_epochs
        set_backbone_trainable(model, not frozen)
        torch.manual_seed(seed + epoch)
        started = time.monotonic()

        model.train()
        if frozen:
            model.features.eval()  # 冻结期不改 BatchNorm 统计量
        running_loss = torch.zeros((), device=device)
        seen = 0
        for step, (images, labels) in enumerate(train_loader, start=1):
            images = images.to(device, non_blocking=True)
            labels = labels.to(device, non_blocking=True)
            if gpu_augment is not None:
                images = gpu_augment(images)
            optimizer.zero_grad(set_to_none=True)
            with torch.autocast(device_type=device.type, dtype=torch.float16, enabled=use_amp):
                loss = loss_function(model(images), labels)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            scaler.step(optimizer)
            scaler.update()

            seen += int(labels.size(0))
            running_loss += loss.detach() * labels.size(0)
            if step % log_every == 0 or step == len(train_loader):
                log(f"  epoch {epoch + 1}/{epochs} step {step}/{len(train_loader)} "
                    f"loss {running_loss.item() / max(1, seen):.4f}")

        train_loss = float(running_loss.item() / max(1, seen))
        metrics, _, _ = evaluate(model, val_loader, device, classes)
        scheduler.step()

        elapsed = time.monotonic() - started
        row = {
            "epoch": epoch + 1,
            "train_loss": train_loss,
            "seconds": round(elapsed, 1),
            "img_per_s": round(seen / elapsed, 1),
            "top1": metrics["top1"],
            "top5": metrics[f"top{metrics['topk_k']}"],
            "topk_k": metrics["topk_k"],
            "macro_f1": metrics["macro_f1"],
            "lr_backbone": optimizer.param_groups[0]["lr"],
            "frozen": frozen,
        }
        history.append(row)
        _write_history_csv(history_csv_path, history)
        write_json_atomic(history_path, history)
        log(f"epoch {epoch + 1}/{epochs} 完成：loss {train_loss:.4f} | top1 {row['top1']:.4f} | "
            f"macro_f1 {row['macro_f1']:.4f} | {row['seconds']}s ({row['img_per_s']} img/s)"
            + ("（主干冻结）" if frozen else ""))

        current = row[select_key]
        if current > best:
            best = current
            save_checkpoint(
                build_checkpoint(model, list(classes), config, epoch + 1,
                                 {"epoch": epoch + 1, **{k: metrics[k] for k in metrics if k != "per_class"}},
                                 arch),
                best_path,
            )
            log(f"  ↑ 新最佳：{select_key}={best:.4f} → 已写 {best_path.name}")

        save_checkpoint(
            {
                **build_checkpoint(model, list(classes), config, epoch + 1, metrics, arch),
                "history": history,
                "optimizer": optimizer.state_dict(),
                "scheduler": scheduler.state_dict(),
                "scaler": scaler.state_dict(),
            },
            last_path,
        )

    best_epoch = _best_epoch(history, select_key)
    summary = {"history": history, "best": best, "best_epoch": best_epoch, "select": select_key}
    write_json_atomic(run_dir / "train_summary.json", summary)
    log(f"训练结束：最佳 {select_key}={best:.4f}（第 {best_epoch} 轮）")
    return summary


def _best_epoch(history: list[dict], key: str) -> int | None:
    if not history:
        return None
    best_row = max(history, key=lambda row: row.get(key, -1.0))
    return int(best_row["epoch"])


def _write_history_csv(path: Path, history: list[dict]) -> None:
    """整表重写：每轮只有一行，重写比追加更能保证续训后 CSV 与 JSON 一致。"""
    columns = ("epoch", "train_loss", "seconds", "img_per_s", "top1", "top5", "macro_f1", "lr_backbone")
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(columns)
        for row in history:
            writer.writerow([row.get(column) for column in columns])


# --------------------------------------------------------------------------- #
# 测试与推理
# --------------------------------------------------------------------------- #
def load_model_for_run(run_dir: Path, device: torch.device) -> tuple[nn.Module, dict]:
    checkpoint = load_checkpoint(Path(run_dir) / "best.pt")
    model = build_model(checkpoint["arch"], len(checkpoint["classes"]), pretrained=False)
    model.load_state_dict(checkpoint["model"])
    model.to(device)
    model.eval()
    return model, checkpoint


def run_test(run_dir: Path, test_dataset, classes: Sequence[str], device: torch.device,
             batch_size: int = 128, workers: int = 4, tta: str = "flip",
             target_precision: float = 0.95, loader_mode: str = "auto") -> dict:
    """在独立测试集上评估最佳权重，并返回全部指标（落盘由 report 负责）。"""
    model, checkpoint = load_model_for_run(run_dir, device)
    saved_classes = checkpoint["classes"]
    if list(classes) != saved_classes:
        raise SystemExit(
            f"测试集类名与权重里的类名不一致（{len(classes)} vs {len(saved_classes)}）。\n"
            f"  权重类名前 5 个：{saved_classes[:5]}\n  当前数据类名前 5 个：{list(classes)[:5]}"
        )
    loader = make_loader(test_dataset, batch_size, workers, device, mode=loader_mode)
    metrics, matrix, accumulator = evaluate(model, loader, device, classes, tta=tta)
    confidences, correct = accumulator.confidences_and_correctness()
    rejection = calibrate_rejection(confidences, correct, target_precision)
    metrics.update({
        "best_epoch": checkpoint.get("epoch"),
        "arch": checkpoint.get("arch"),
        "trained_config": checkpoint.get("config", {}),
        "rejection": rejection,
    })
    return {"metrics": metrics, "matrix": matrix}


def predict_images(model: nn.Module, device: torch.device, classes: Sequence[str], transform,
                   paths: Sequence[Path], topk: int = 3,
                   threshold: float | None = None) -> list[dict]:
    """对一批图片推理，返回按置信度降序的 Top-K。"""
    model.eval()
    use_amp = device.type == "cuda"
    results: list[dict] = []
    k = min(topk, len(classes))
    with torch.inference_mode():
        for path in paths:
            image = transform(load_image(path)).unsqueeze(0).to(device)
            with torch.autocast(device_type=device.type, dtype=torch.float16, enabled=use_amp):
                probabilities = model(image).softmax(dim=1)[0]
            scores, indices = probabilities.float().topk(k)
            items = [
                {"class": classes[int(index)], "probability": float(score)}
                for score, index in zip(scores.tolist(), indices.tolist())
            ]
            suspicious = threshold is not None and items[0]["probability"] < threshold
            results.append({
                "path": str(path),
                "top": items,
                "below_threshold": suspicious,
                "threshold": threshold,
            })
    return results