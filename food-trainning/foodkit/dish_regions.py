"""A class-agnostic dish locator on the existing frozen DINOv2 patch features."""

from __future__ import annotations

from pathlib import Path

import torch
from PIL import Image
from torch import nn
from torch.nn import functional as F
from torchvision.ops import generalized_box_iou_loss, nms, sigmoid_focal_loss

from .dinov2_head import DINOV2_BACKBONE, build_transform
from .localized_ingredients import PATCH_SIZE, patch_features

INPUT_SIZE = 336
GRID = INPUT_SIZE // PATCH_SIZE
CHECKPOINT_KIND = "dinov2_dish_regions_v1"


def image_geometry(size: tuple[int, int]) -> tuple[float, float, float, float]:
    """Integer resize and padding used by the existing letterbox transform."""
    width, height = size
    factor = INPUT_SIZE / max(width, height)
    fitted_width = max(1, round(width * factor))
    fitted_height = max(1, round(height * factor))
    return (fitted_width / INPUT_SIZE, fitted_height / INPUT_SIZE,
            ((INPUT_SIZE - fitted_width) // 2) / INPUT_SIZE,
            ((INPUT_SIZE - fitted_height) // 2) / INPUT_SIZE)


def grid_centers(device: torch.device) -> torch.Tensor:
    axis = (torch.arange(GRID, device=device, dtype=torch.float32) + 0.5) / GRID
    rows, cols = torch.meshgrid(axis, axis, indexing="ij")
    return torch.stack((cols, rows), dim=-1).reshape(-1, 2)


class DishRegionHead(nn.Module):
    def __init__(self, feature_size: int):
        super().__init__()
        self.layers = nn.Sequential(
            nn.Conv2d(feature_size, 96, 1), nn.GELU(),
            nn.Conv2d(96, 96, 3, padding=1), nn.GELU(),
            nn.Conv2d(96, 6, 1),
        )
        with torch.no_grad():
            self.layers[-1].bias.copy_(torch.tensor([-2.0, 0.0, -1.8, -1.8, -1.8, -1.8]))

    def forward(self, features: torch.Tensor) -> torch.Tensor:
        grid = features.transpose(1, 2).reshape(len(features), -1, GRID, GRID)
        return self.layers(grid).flatten(2).transpose(1, 2)


def encode_targets(boxes: torch.Tensor) -> torch.Tensor:
    """Assign a patch near a dish center to the smallest covering dish."""
    points = grid_centers(boxes.device)
    target = points.new_zeros((len(points), 6))
    if not len(boxes):
        return target
    lo, hi = boxes[:, :2], boxes[:, 2:]
    centers = (lo + hi) / 2
    distances = torch.cat((points[:, None] - lo, hi - points[:, None]), dim=-1)
    inside = distances.amin(-1) > 0
    near_center = (points[:, None] - centers).abs().amax(-1) <= 2.5 / GRID
    area = (hi - lo).prod(-1)
    eligible_area = area.expand(len(points), -1).masked_fill(~(inside & near_center), torch.inf)
    best_area, best_index = eligible_area.min(dim=1)
    rows = torch.where(best_area.isfinite())[0]
    chosen = distances[rows, best_index[rows]]
    ratios = torch.minimum(chosen[:, :2], chosen[:, 2:]) / torch.maximum(chosen[:, :2], chosen[:, 2:])
    target[rows, 0] = 1
    target[rows, 1] = ratios.prod(-1).sqrt()
    target[rows, 2:] = chosen
    return target


def boxes_from_distances(points: torch.Tensor, distances: torch.Tensor) -> torch.Tensor:
    return torch.cat((points - distances[..., :2], points + distances[..., 2:]), dim=-1)


def region_loss(output: torch.Tensor, target: torch.Tensor) -> torch.Tensor:
    positives = target[..., 0].bool()
    count = positives.sum().clamp_min(1)
    classification = sigmoid_focal_loss(output[..., 0], target[..., 0], reduction="sum") / count
    if not positives.any():
        return classification
    quality = F.binary_cross_entropy_with_logits(output[..., 1][positives], target[..., 1][positives])
    points = grid_centers(output.device).expand(len(output), -1, -1)[positives]
    predicted = boxes_from_distances(points, output[..., 2:][positives].sigmoid())
    expected = boxes_from_distances(points, target[..., 2:][positives])
    regression = generalized_box_iou_loss(predicted, expected, reduction="mean")
    return classification + quality + 2 * regression


def decode_regions(output: torch.Tensor, geometry: tuple[float, float, float, float],
                   score_threshold: float, limit: int = 8) -> list[tuple[tuple[float, float, float, float], float]]:
    """Decode one image to normalized boxes in its original coordinates."""
    scores = (output[:, 0].sigmoid() * output[:, 1].sigmoid()).sqrt()
    confidence, order = scores.topk(min(160, len(scores)))
    keep = confidence >= score_threshold
    confidence, order = confidence[keep], order[keep]
    boxes = boxes_from_distances(grid_centers(output.device)[order], output[order, 2:].sigmoid())
    sx, sy, left, top = geometry
    boxes = ((boxes - boxes.new_tensor([left, top, left, top])) / boxes.new_tensor([sx, sy, sx, sy])).clamp(0, 1)
    sizes = boxes[:, 2:] - boxes[:, :2]
    valid = (sizes.amin(-1) > 0.025) & (sizes.prod(-1) < 0.95)
    boxes, confidence = boxes[valid], confidence[valid]
    chosen = nms(boxes, confidence, 0.45)[:limit]
    return [(tuple(box), score) for box, score in zip(boxes[chosen].tolist(), confidence[chosen].tolist())]


class DishRegionLocator:
    def __init__(self, checkpoint: Path, backbone: nn.Module, device: torch.device):
        state = torch.load(checkpoint, map_location="cpu", weights_only=True)
        if (state.get("kind"), state.get("backbone"), state.get("size")) != (CHECKPOINT_KIND, DINOV2_BACKBONE, INPUT_SIZE):
            raise ValueError("菜品定位权重与当前特征主干不匹配")
        self.head = DishRegionHead(backbone.num_features).to(device).eval()
        self.head.load_state_dict(state["head"])
        self.backbone = backbone
        self.device = device
        self.threshold = float(state["score_threshold"])
        self.transform = build_transform(INPUT_SIZE, framing="letterbox")

    @torch.inference_mode()
    def predict(self, image: Image.Image) -> list[tuple[tuple[float, float, float, float], float]]:
        tensor = self.transform(image.convert("RGB")).unsqueeze(0).to(self.device)
        output = self.head(patch_features(self.backbone, tensor))[0]
        return decode_regions(output, image_geometry(image.size), self.threshold)
