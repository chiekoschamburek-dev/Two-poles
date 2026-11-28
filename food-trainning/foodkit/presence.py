"""食材级「存在性」评估：把多标签分类与目标检测拉到同一个任务上比较。

为什么必须统一到这个口径：业务要的是「这张照片里有哪几样食材」，不是框有多准。
- 多标签分类器（A 臂）天然输出每类的分数；
- 检测器（B 臂）输出若干框，按类取最高分投影成「这类存在」的分数。

于是两臂都落到同一张 (N, C) 分数矩阵上，用同一套指标、同一个测试集比较。
检测器额外的框精度（mAP@IoU）单独报告，用来判断它是否值得多花的算力。
"""

from __future__ import annotations

from typing import Sequence

import numpy as np


def average_precision_per_class(scores: np.ndarray, targets: np.ndarray,
                                class_ids: Sequence[int]) -> dict[str, float]:
    """逐类 AP（all-point 插值，与 sklearn.average_precision_score 同口径）。

    scores / targets 都是 (N, C) 矩阵，列为 class_ids 的顺序。
    """
    out: dict[str, float] = {}
    for column, class_id in enumerate(class_ids):
        positive = targets[:, column]
        count = int(positive.sum())
        if count == 0:
            continue
        out[str(class_id)] = float(_average_precision(scores[:, column], positive))
    return out


def _average_precision(scores: np.ndarray, positive: np.ndarray) -> float:
    if positive.sum() == 0:
        return 0.0
    order = np.argsort(-scores, kind="stable")
    sorted_positive = positive[order].astype(np.float64)
    cumulative = np.cumsum(sorted_positive)
    ranks = np.arange(1, len(sorted_positive) + 1, dtype=np.float64)
    precision = cumulative / ranks
    recall = cumulative / sorted_positive.sum()
    # all-point 插值：precision 包络
    precision_envelope = np.maximum.accumulate(precision[::-1])[::-1]
    recall_points = np.concatenate([[0.0], recall])
    precision_points = np.concatenate([[1.0], precision_envelope])
    return float(np.sum(np.diff(recall_points) * precision_points[1:]))


def mean_average_precision(per_class: dict[str, float]) -> float:
    return float(np.mean(list(per_class.values()))) if per_class else 0.0


def f1_at_threshold(scores: np.ndarray, targets: np.ndarray, threshold: float) -> dict:
    predicted = scores >= threshold
    truth = targets.astype(bool)
    tp = int((predicted & truth).sum())
    fp = int((predicted & ~truth).sum())
    fn = int((~predicted & truth).sum())
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    micro_f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0

    per_class_f1 = []
    for column in range(truth.shape[1]):
        column_tp = int((predicted[:, column] & truth[:, column]).sum())
        column_fp = int((predicted[:, column] & ~truth[:, column]).sum())
        column_fn = int((~predicted[:, column] & truth[:, column]).sum())
        if column_tp + column_fn + column_fp == 0:
            continue
        denominator = 2 * column_tp + column_fp + column_fn
        per_class_f1.append(2 * column_tp / denominator if denominator else 0.0)

    exact_match = float((predicted == truth).all(axis=1).mean())
    return {
        "threshold": float(threshold),
        "precision": precision,
        "recall": recall,
        "micro_f1": micro_f1,
        "macro_f1": float(np.mean(per_class_f1)) if per_class_f1 else 0.0,
        "exact_match": exact_match,
        "predicted_per_image": float(predicted.sum(axis=1).mean()),
        "truth_per_image": float(truth.sum(axis=1).mean()),
    }


def tune_threshold(scores: np.ndarray, targets: np.ndarray,
                   low: float = 0.02, high: float = 0.96, step: float = 0.02) -> tuple[float, dict]:
    """在验证集上按 macro-F1 选一个全局阈值（两臂共用同一套流程，避免口径差异）。"""
    best_threshold, best_report = low, {}
    best_score = -1.0
    threshold = low
    while threshold <= high + 1e-9:
        report = f1_at_threshold(scores, targets, threshold)
        if report["macro_f1"] > best_score:
            best_score = report["macro_f1"]
            best_threshold, best_report = threshold, report
        threshold += step
    return best_threshold, best_report


def threshold_for_precision(scores: np.ndarray, targets: np.ndarray,
                            min_precision: float = 0.80) -> float | None:
    """找"精确率达到目标"的最低阈值 —— 也就是在保证不瞎报的前提下能多召回多少。

    对饮食记录来说这两种错法代价不同：漏了一项（假阴性）用户自己补一下即可，
    多报一项（假阳性）会让记录里凭空多出食物。所以除了 F1 最优点，再给一个高精确率工作点。
    扫描上界要到 0.99：实测不同配置的分数"峰度"不同，有的模型要到 0.97 以上才够 0.80 精度。
    """
    threshold = 0.02
    while threshold <= 0.99 + 1e-9:
        report = f1_at_threshold(scores, targets, threshold)
        if report["precision"] >= min_precision and predicted_nonempty(report):
            return float(threshold)
        threshold += 0.01
    return None


def predicted_nonempty(report: dict) -> bool:
    return report.get("predicted_per_image", 0.0) > 0.0


def evaluate_scores(val_scores: np.ndarray, val_targets: np.ndarray,
                    test_scores: np.ndarray, test_targets: np.ndarray,
                    class_ids: Sequence[int], min_precision: float = 0.80) -> dict:
    """一个臂的完整评估：验证集选阈值 → 测试集出全部指标。"""
    threshold, val_report = tune_threshold(val_scores, val_targets)
    test_report = f1_at_threshold(test_scores, test_targets, threshold)
    per_class_ap = average_precision_per_class(test_scores, test_targets, class_ids)

    precise_threshold = threshold_for_precision(val_scores, val_targets, min_precision)
    precise_report = None
    if precise_threshold is not None:
        precise_report = f1_at_threshold(test_scores, test_targets, precise_threshold)
    return {
        "threshold": threshold,
        "val_at_threshold": val_report,
        "test_at_threshold": test_report,
        "test_map": mean_average_precision(per_class_ap),
        "test_per_class_ap": per_class_ap,
        "test_classes_with_support": len(per_class_ap),
        "high_precision": {
            "target_precision": min_precision,
            "val_threshold": precise_threshold,
            "test": precise_report,
        },
    }


def multi_hot(label_lists: Sequence[Sequence[int]], class_ids: Sequence[int]) -> np.ndarray:
    index = {int(class_id): position for position, class_id in enumerate(class_ids)}
    matrix = np.zeros((len(label_lists), len(class_ids)), dtype=np.float32)
    for row, labels in enumerate(label_lists):
        for class_id in labels:
            position = index.get(int(class_id))
            if position is not None:
                matrix[row, position] = 1.0
    return matrix