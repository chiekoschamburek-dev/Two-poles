"""评估指标：Top-K、Macro-F1、逐类 P/R/F1、混淆矩阵、拒识阈值校准。

所有指标都从同一张混淆矩阵推出，保证 `report.md`、`test_metrics.json` 与
`test_confusion.csv` 三者口径一致、可互相复算。
"""

from __future__ import annotations

from typing import Sequence

import torch


class MetricAccumulator:
    """按 batch 累积概率与标签，最后一次性算出全部指标。"""

    def __init__(self, class_count: int, max_k: int = 5) -> None:
        if class_count < 2:
            raise ValueError("类别数至少为 2")
        self.class_count = class_count
        self.k = min(max_k, class_count)
        self.matrix = torch.zeros(class_count, class_count, dtype=torch.long)
        self.samples = 0
        self.topk_correct = 0
        self._confidences: list[torch.Tensor] = []
        self._correct: list[torch.Tensor] = []

    def update(self, probabilities: torch.Tensor, labels: torch.Tensor) -> None:
        """probabilities 是 softmax 之后的概率（TTA 时已在外部平均好）。"""
        probs = probabilities.detach().to(torch.float32).cpu()
        targets = labels.detach().cpu().long()
        values, indices = probs.topk(self.k, dim=1)
        self.topk_correct += int(indices.eq(targets[:, None]).any(dim=1).sum())

        predicted = indices[:, 0]
        pairs = targets * self.class_count + predicted
        counts = torch.bincount(pairs, minlength=self.class_count ** 2)
        self.matrix += counts.reshape(self.class_count, self.class_count)

        self._confidences.append(values[:, 0])
        self._correct.append(predicted.eq(targets))
        self.samples += int(targets.numel())

    def confidences_and_correctness(self) -> tuple[torch.Tensor, torch.Tensor]:
        if not self._confidences:
            return torch.zeros(0), torch.zeros(0, dtype=torch.bool)
        return torch.cat(self._confidences), torch.cat(self._correct)

    def compute(self, classes: Sequence[str]) -> dict:
        if len(classes) != self.class_count:
            raise ValueError(f"类名数量 {len(classes)} 与混淆矩阵 {self.class_count} 不符")
        if self.samples == 0:
            raise RuntimeError("没有任何样本被评估")

        correct = self.matrix.diag().to(torch.float64)
        support = self.matrix.sum(dim=1).to(torch.float64)
        predicted = self.matrix.sum(dim=0).to(torch.float64)
        precision = correct / predicted.clamp_min(1.0)
        recall = correct / support.clamp_min(1.0)
        f1 = 2 * precision * recall / (precision + recall).clamp_min(1e-12)

        present = support > 0
        macro_f1 = float(f1[present].mean()) if bool(present.any()) else 0.0
        per_class = []
        for index, name in enumerate(classes):
            per_class.append({
                "class": name,
                "support": int(support[index]),
                "predicted": int(predicted[index]),
                "precision": float(precision[index]),
                "recall": float(recall[index]),
                "f1": float(f1[index]),
            })

        top1 = float(correct.sum() / support.sum())
        return {
            "samples": int(self.samples),
            "classes": int(self.class_count),
            "top1": top1,
            f"top{self.k}": float(self.topk_correct / self.samples),
            "topk_k": self.k,
            "macro_f1": macro_f1,
            "per_class": per_class,
        }


def confusion_pairs(matrix: torch.Tensor, classes: Sequence[str], top_n: int = 15) -> list[dict]:
    """取混淆最严重的若干"真实类 → 预测类"对（不含对角线）。"""
    counts = matrix.to(torch.int64).clone()
    counts.fill_diagonal_(0)
    total = int(counts.sum())
    if total == 0:
        return []
    values, flat_indices = counts.flatten().topk(min(top_n, max(1, int((counts > 0).sum()))))
    pairs: list[dict] = []
    for value, flat in zip(values.tolist(), flat_indices.tolist()):
        if value <= 0:
            continue
        true_index, predicted_index = divmod(flat, counts.shape[1])
        support = int(matrix[true_index].sum())
        pairs.append({
            "true": classes[true_index],
            "predicted": classes[predicted_index],
            "count": value,
            "share_of_true": value / support if support else 0.0,
        })
    return pairs


def calibrate_rejection(confidences: torch.Tensor, correct: torch.Tensor,
                        target_precision: float = 0.95) -> dict:
    """在同分布验证集上找"接受样本精度 ≥ 目标"的最低置信度阈值。

    用途：`predict` 输出低于阈值时提示"可能是未收录菜品"。
    边界必须写清楚：这是**同分布内**的精度校准，不是开集/未知识别检测；
    真出现没收录的菜，模型照样会给出高置信的错误类别。
    """
    if confidences.numel() == 0:
        return {"threshold": 1.0, "coverage": 0.0, "precision": None, "target_precision": target_precision}
    order = torch.argsort(confidences, descending=True)
    sorted_confidence = confidences[order]
    sorted_correct = correct[order].to(torch.float64)
    cumulative_tp = torch.cumsum(sorted_correct, dim=0)
    ranks = torch.arange(1, sorted_confidence.numel() + 1, dtype=torch.float64)
    precision_curve = cumulative_tp / ranks
    accepted = torch.nonzero(precision_curve >= target_precision, as_tuple=False).flatten()
    if accepted.numel() == 0:
        return {
            "threshold": 1.0,
            "coverage": 0.0,
            "precision": None,
            "target_precision": target_precision,
            "note": "验证集上没有任何阈值能达到目标精度",
        }
    best = int(accepted.max())  # 覆盖率最大的那个点
    return {
        "threshold": float(sorted_confidence[best]),
        "coverage": float((best + 1) / sorted_confidence.numel()),
        "precision": float(precision_curve[best]),
        "target_precision": target_precision,
    }


def fmt_percent(value: float | None) -> str:
    if value is None:
        return "—"
    return f"{value * 100:.2f}%"