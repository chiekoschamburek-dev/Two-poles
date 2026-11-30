"""开集拒识：判断「这张照片里的菜不在已知类别里」。

为什么必须做：多标签模型对任何输入都会给出 103 个分数里最高的几个，遇到没收录的菜照样
输出一堆自信的错答案。现有 `rejection.json` 只是**同分布**的精度校准（把"已知类里哪些能接受"
调出来），它无法回答"这些食材我一个都不认识"。

做法：图像级未知分数（越大越像已知）→ 在验证集上按"接受 95% 已知图"选阈值 → 用独立未知集测 TPR。
- max_prob  : 该图所有类的最大 sigmoid 概率
- max_logit : 最大 logit（未过 sigmoid，对峰度不敏感）
- top3_sum  : 前 3 个概率之和（多标签图里"好几样都挺像"应该更高）
三种都算，用 AUROC 选表现最好的那个。
"""

from __future__ import annotations

import numpy as np


SCORE_NAMES = ("max_prob", "max_logit", "top3_sum")


def image_scores(logits: np.ndarray) -> dict[str, np.ndarray]:
    """logits: (N, C) 未过 sigmoid 的分数矩阵。"""
    probabilities = 1.0 / (1.0 + np.exp(-logits.astype(np.float64)))
    top3 = np.sort(probabilities, axis=1)[:, -3:].sum(axis=1)
    return {
        "max_prob": probabilities.max(axis=1),
        "max_logit": logits.astype(np.float64).max(axis=1),
        "top3_sum": top3,
    }


def auroc(known: np.ndarray, unknown: np.ndarray) -> float:
    """已知图分数应高于未知图；AUROC=0.5 表示完全分不开。"""
    if len(known) == 0 or len(unknown) == 0:
        return float("nan")
    all_scores = np.concatenate([known, unknown])
    order = np.argsort(all_scores, kind="stable")
    sorted_scores = all_scores[order]
    # 并列分数必须取平均秩；直接按位置给 1..N 会把完全相同的两组算成 0（或 0.33），
    # 而正确值应是 0.5。
    ranks = np.empty(len(all_scores), dtype=np.float64)
    start = 0
    while start < len(sorted_scores):
        end = start + 1
        while end < len(sorted_scores) and sorted_scores[end] == sorted_scores[start]:
            end += 1
        ranks[order[start:end]] = (start + 1 + end) / 2.0
        start = end
    n_known, n_unknown = len(known), len(unknown)
    statistic = ranks[:n_known].sum() - n_known * (n_known + 1) / 2.0
    return float(statistic / (n_known * n_unknown))


def calibrate(known_scores: dict[str, np.ndarray], unknown_scores: dict[str, np.ndarray],
              target_accept: float = 0.95) -> dict:
    """每种分数各标一次，按 AUROC 选出推荐的那一个。"""
    report: dict[str, dict] = {}
    for name in known_scores:
        known = known_scores[name]
        if name not in unknown_scores:
            continue
        unknown = unknown_scores[name]
        threshold = float(np.quantile(known, 1.0 - target_accept))
        accept_rate = float((known >= threshold).mean())
        unknown_detected = float((unknown < threshold).mean())
        report[name] = {
            "auroc": auroc(known, unknown),
            "threshold": threshold,
            "known_accept_rate": accept_rate,
            "unknown_detection_rate": unknown_detected,
        }
    best = max(report, key=lambda key: report[key]["auroc"] if not np.isnan(report[key]["auroc"]) else -1)
    return {
        "target_accept": target_accept,
        "recommended_score": best,
        "scores": report,
        "note": "阈值=已知集分数的 (1-target_accept) 分位；TPR 是未知集被判为未知的比例。同分布校准之外的一层开集保护，但不是万能的。",
    }


def score_report(logits: np.ndarray) -> dict:
    return image_scores(logits)


def is_unknown(score: float, threshold: float) -> bool:
    return bool(score < threshold)


class FeatureStats:
    """在倒数第二层特征上做马氏距离（class-agnostic 版本）。

    这是开集检测里比 max_prob 强的经典做法：softmax 分数会被模型「过度自信」污染，
    而特征空间里没见过的菜离训练分布更远。用共享协方差 + 收缩（shrinkage）保证可逆。
    """

    def __init__(self, shrinkage: float = 0.1) -> None:
        self.shrinkage = shrinkage
        self.mean: np.ndarray | None = None
        self.precision: np.ndarray | None = None

    def fit(self, features: np.ndarray) -> "FeatureStats":
        features = features.astype(np.float64)
        self.mean = features.mean(axis=0)
        centered = features - self.mean
        covariance = np.cov(centered, rowvar=False)
        dimension = covariance.shape[0]
        covariance = (1.0 - self.shrinkage) * covariance + self.shrinkage * np.trace(covariance) / dimension * np.eye(dimension)
        self.precision = np.linalg.inv(covariance)
        return self

    def distance(self, features: np.ndarray) -> np.ndarray:
        """返回马氏距离；越大越"不像已知"。"""
        if self.mean is None or self.precision is None:
            raise RuntimeError("先 fit()")
        centered = features.astype(np.float64) - self.mean
        return np.einsum("nc,cc,nc->n", centered, self.precision, centered) ** 0.5

    def known_score(self, features: np.ndarray) -> np.ndarray:
        """转成"越大越像已知"的分数，方便与 max_prob 用同一套阈值逻辑。"""
        return -self.distance(features)