"""Recognize several cooked ingredients from spatial DINOv2 features."""

from __future__ import annotations

from pathlib import Path

import torch
from PIL import Image
from torch import nn
from torch.nn import functional as F

from .dinov2_head import DINOv2Predictor, build_transform

INPUT_SIZE = 280
PATCH_SIZE = 14
LABELS = ("other", "tomato", "egg", "potato", "leafy greens", "rice", "steak", "pork", "chicken duck")
TARGETS = ("tomato", "egg", "potato", "leafy greens")
SINGLE_CANDIDATE_SUPPORT = 0.25
LEAFY_LABELS = {"rape", "lettuce", "cabbage"}


class IngredientPatchHead(nn.Sequential):
    def __init__(self, feature_size: int):
        super().__init__(nn.Linear(feature_size, 128), nn.GELU(), nn.Linear(128, len(LABELS)))


def ingredient_views(image: Image.Image) -> list[tuple[int, int, int, int]]:
    width, height = image.size
    views = [(0, 0, width, height)]
    for columns, rows, overlap in ((3, 2, 0.18), (3, 3, 0.35), (2, 2, 0.18)):
        crop_width = max(1, round(width / columns * (1 + overlap)))
        crop_height = max(1, round(height / rows * (1 + overlap)))
        for row in range(rows):
            top = round(row * (height - crop_height) / (rows - 1))
            for col in range(columns):
                left = round(col * (width - crop_width) / (columns - 1))
                views.append((left, top, left + crop_width, top + crop_height))
    return list(dict.fromkeys(views))


def patch_features(backbone: nn.Module, images: torch.Tensor) -> torch.Tensor:
    return backbone.forward_features(images)[:, backbone.num_prefix_tokens:, :].float()


@torch.inference_mode()
def view_patch_features(backbone: nn.Module, transform, image: Image.Image,
                        views: list[tuple[int, int, int, int]], device: torch.device,
                        batch_size: int = 6) -> torch.Tensor:
    """Patch-token features for every crop, shared by the coarse and 9-class heads."""
    features = []
    for start in range(0, len(views), batch_size):
        batch = torch.stack([transform(image.crop(box)) for box in views[start:start + batch_size]])
        features.append(patch_features(backbone, batch.to(device)))
    return torch.cat(features)


def patch_support(logits: torch.Tensor, num_classes: int = len(LABELS)) -> torch.Tensor:
    """Require agreement in a neighborhood of visual patches within each view."""
    side = INPUT_SIZE // PATCH_SIZE
    probabilities = logits.softmax(-1).reshape(-1, side, side, num_classes)
    winners = F.one_hot(probabilities.argmax(-1), num_classes)
    heat = (probabilities * winners).permute(0, 3, 1, 2)
    return F.avg_pool2d(heat, kernel_size=2, stride=1)


def focus_box(image: Image.Image, view: tuple[int, int, int, int], index: int, map_width: int,
              radius: float) -> tuple[int, int, int, int]:
    left, top, right, bottom = view
    width, height = right - left, bottom - top
    factor = INPUT_SIZE / max(width, height)
    row, column = divmod(index, map_width)
    center_x = left + (PATCH_SIZE * (column + 1) - (INPUT_SIZE - round(width * factor)) // 2) / factor
    center_y = top + (PATCH_SIZE * (row + 1) - (INPUT_SIZE - round(height * factor)) // 2) / factor
    margin = radius * PATCH_SIZE / factor
    return (max(0, round(center_x - margin)), max(0, round(center_y - margin)),
            min(image.width, round(center_x + margin)), min(image.height, round(center_y + margin)))


class LocalizedIngredients:
    def __init__(self, checkpoint: Path, backbone: nn.Module, device: torch.device):
        self.backbone = backbone
        self.device = device
        state = torch.load(checkpoint, map_location="cpu", weights_only=True)
        if tuple(state["labels"]) != LABELS or int(state["input_size"]) != INPUT_SIZE:
            raise ValueError("局部食材权重的类别或输入尺寸不匹配")
        self.head = IngredientPatchHead(backbone.num_features).to(device).eval()
        self.head.load_state_dict(state["head"])
        self.thresholds = state["thresholds"]
        self.transform = build_transform(INPUT_SIZE, framing="letterbox")

    def patch_feature_map(self, image: Image.Image, views: list[tuple[int, int, int, int]]) -> torch.Tensor:
        return view_patch_features(self.backbone, self.transform, image, views, self.device)

    @torch.inference_mode()
    def evidence_from_features(self, features: torch.Tensor) -> torch.Tensor:
        return patch_support(self.head(features.to(self.device))).cpu()

    def evidence(self, image: Image.Image, views: list[tuple[int, int, int, int]]) -> torch.Tensor:
        return self.evidence_from_features(self.patch_feature_map(image, views))

    @torch.inference_mode()
    def predict(self, image: Image.Image, whole_image: DINOv2Predictor, *,
                views: list[tuple[int, int, int, int]] | None = None,
                features: torch.Tensor | None = None) -> list[tuple[str, float]]:
        if min(image.size) < 36:
            return []
        views = ingredient_views(image) if views is None else views
        if features is None:
            features = self.patch_feature_map(image, views)
        evidence = self.evidence_from_features(features)
        peaks, positions = evidence.flatten(2).max(-1)
        selected: dict[str, float] = {}
        for label in TARGETS:
            top = peaks[:, LABELS.index(label)].sort(descending=True).values
            rule = self.thresholds[label]
            if float(top[0]) >= rule.get("strong", 1.01) or float(top[1]) >= rule.get("repeated", 1.01):
                selected[label] = float(top[0])

        # The local egg head can be overconfident on cheese and desserts. Confirm the focused food with the second head.
        egg_index = LABELS.index("egg")
        rule = self.thresholds["egg"]
        order = peaks[:, egg_index].argsort(descending=True).tolist()
        if float(peaks[order[0], egg_index]) >= rule["refine_from"]:
            for label, score in self.recheck_egg_region(image, whole_image, views, order, peaks, positions).items():
                selected[label] = max(selected.get(label, 0), score)
        return list(selected.items())

    def recheck_egg_region(self, image: Image.Image, whole_image: DINOv2Predictor,
                           views: list[tuple[int, int, int, int]], order: list[int], peaks: torch.Tensor,
                           positions: torch.Tensor) -> dict[str, float]:
        egg_index = LABELS.index("egg")
        boxes = []
        for view in order[:2]:
            if float(peaks[view, egg_index]) < 0.7:
                continue
            for radius in (1.55, 2.5):
                box = focus_box(image, views[view], int(positions[view, egg_index]), INPUT_SIZE // PATCH_SIZE - 1, radius)
                if box not in boxes and min(box[2] - box[0], box[3] - box[1]) >= 24:
                    boxes.append(box)
        if not boxes:
            return {}
        refined = self.evidence(image, boxes)
        center = refined.shape[-1] // 2
        eggs = refined[:, egg_index, center-3:center+4, center-3:center+4].flatten(1).amax(-1)
        egg_score = float(eggs.max())
        if egg_score < self.thresholds["egg"]["refined"]:
            return {}

        nearby_tomato = refined[:, LABELS.index("tomato")].flatten(1).amax(-1)
        # Try crops with both kinds of local evidence first, then the strongest egg crop if no tomato is visible.
        ranks = torch.where(nearby_tomato >= 0.5, nearby_tomato + 1, eggs)
        crop_eggs = refined[:, egg_index].flatten(1).amax(-1)
        for index in ranks.argsort(descending=True).tolist()[:2]:
            if float(eggs[index]) < 0.6 or float(crop_eggs[index]) < 0.8:
                continue
            state, items, _, unknown = whole_image.predict(image.crop(boxes[index]), threshold=0.9, confirm_meat=True)
            if unknown is not None and 1 - unknown < float(state.get("unknown_threshold", 0.5)):
                continue
            confirmed = dict(items)
            if confirmed.get("egg", 0) >= 0.95:
                return {"egg": egg_score}
            if "tomato" in confirmed and float(nearby_tomato[index]) >= 0.5:
                return {"egg": egg_score, "tomato": confirmed["tomato"]}
        return {}


def merge_localized(global_items: list[tuple[str, float]], local_items: list[tuple[str, float]],
                    whole_scores: dict[str, float]) -> list[tuple[str, float]]:
    """A lone new ingredient needs additional evidence from the original image."""
    combined = dict(global_items)
    additional = {}
    for label, score in local_items:
        if label == "leafy greens" and combined.keys() & LEAFY_LABELS:
            continue
        if label not in combined:
            additional[label] = score
    if len(additional) == 1:
        label = next(iter(additional))
        names = ("rape", "lettuce") if label == "leafy greens" else (label,)
        if max(whole_scores.get(name, 0) for name in names) < SINGLE_CANDIDATE_SUPPORT:
            return global_items
    combined.update(additional)
    return sorted(combined.items(), key=lambda item: item[1], reverse=True)[:8]
