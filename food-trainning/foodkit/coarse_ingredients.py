"""六类粗粒度局部食材头：其他 / 肉类 / 蔬菜 / 主食 / 水果 / 饮品。

这是“全局细、局部粗”方案的局部侧：
- 复用冻结 DINOv2 的 patch token；
- 每个 patch 只判断粗类别，不区分具体食材；
- 训练标签由 FoodSeg103 掩码按业务类别合并得到。
"""

from __future__ import annotations

from pathlib import Path

import torch
from torch import nn

from .dinov2_head import build_transform
from .localized_ingredients import INPUT_SIZE, patch_support, view_patch_features
from .mapping import category_of

COARSE_LABELS = ("other", "meat", "vegetable", "staple", "fruit", "drink")
COARSE_INDEX = {name: index for index, name in enumerate(COARSE_LABELS)}
DRINK_CLASSES = frozenset({"wine", "milkshake", "coffee", "juice", "milk", "tea"})
CATEGORY_TO_COARSE = {
    "肉类": COARSE_INDEX["meat"],
    "蔬菜类": COARSE_INDEX["vegetable"],
    "谷薯类": COARSE_INDEX["staple"],
    "水果类": COARSE_INDEX["fruit"],
}


def coarse_of_class(name: str) -> int:
    """把 FoodSeg103 英文类名映射到六个粗类之一。"""
    normalized = name.strip().lower()
    if normalized in DRINK_CLASSES:
        return COARSE_INDEX["drink"]
    return CATEGORY_TO_COARSE.get(category_of(normalized), COARSE_INDEX["other"])


class CoarsePatchHead(nn.Sequential):
    def __init__(self, feature_size: int, num_classes: int = len(COARSE_LABELS)):
        super().__init__(nn.Linear(feature_size, 128), nn.GELU(), nn.Linear(128, num_classes))


class CoarseIngredients:
    """Load the trained coarse patch head for repeated inference."""

    def __init__(self, checkpoint: Path, backbone: nn.Module, device: torch.device):
        self.backbone = backbone
        self.device = device
        state = torch.load(checkpoint, map_location="cpu", weights_only=True)
        if tuple(state["labels"]) != COARSE_LABELS or int(state["input_size"]) != INPUT_SIZE:
            raise ValueError("粗类局部权重的类别或输入尺寸不匹配")
        self.head = CoarsePatchHead(backbone.num_features).to(device).eval()
        self.head.load_state_dict(state["head"])
        self.thresholds = state.get("thresholds", {})
        self.transform = build_transform(INPUT_SIZE, framing="letterbox")

    def patch_feature_map(self, image, views: list[tuple[int, int, int, int]]) -> torch.Tensor:
        return view_patch_features(self.backbone, self.transform, image, views, self.device)

    @torch.inference_mode()
    def evidence_from_features(self, features: torch.Tensor) -> torch.Tensor:
        return patch_support(self.head(features.to(self.device)),
                             num_classes=len(COARSE_LABELS)).cpu()

    def evidence(self, image, views: list[tuple[int, int, int, int]]) -> torch.Tensor:
        return self.evidence_from_features(self.patch_feature_map(image, views))

    @torch.inference_mode()
    def peaks(self, image, views: list[tuple[int, int, int, int]], *,
              features: torch.Tensor | None = None) -> tuple[torch.Tensor, torch.Tensor]:
        if features is None:
            features = self.patch_feature_map(image, views)
        evidence = self.evidence_from_features(features)
        peaks = evidence.flatten(2).max(-1).values
        top1 = peaks.max(0).values
        ordered = peaks.sort(dim=0, descending=True).values
        top2 = ordered[1] if ordered.shape[0] > 1 else top1
        return top1.cpu(), top2.cpu()