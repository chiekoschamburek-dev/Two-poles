"""DINOv2 冻结特征 + MLP 食材头 / 双头（食材 + 未收录）。

设计：
- 主干固定为 timm 的 `vit_base_patch14_dinov2.lvd142m`，不微调；
- `dinov2_mlp`：103 类食材 MLP；
- `dinov2_unknown`：104 类 MLP（103 食材 + 未收录）；
- `dinov2_dual`：103 类食材 MLP + 独立二分类未知头，共享同一次 DINOv2 前向；
- 特征标准化参数、类别名、阈值都随 checkpoint 保存，推理不依赖训练环境。
"""

from __future__ import annotations

from functools import partial
from pathlib import Path

import numpy as np
import torch
from PIL import Image, ImageOps
from torch import nn
from torchvision import transforms

from .mapping import category_of

DINOV2_BACKBONE = "vit_base_patch14_dinov2.lvd142m"
DINOV2_SIZE = 336
DINOV2_MEAN = (0.485, 0.456, 0.406)
DINOV2_STD = (0.229, 0.224, 0.225)
MEAT_CONFIRMATION_THRESHOLD = 0.20


class MLPHead(nn.Module):
    def __init__(self, d_in: int = 768, hidden: int = 512, dropout: float = 0.3, d_out: int = 103):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(d_in, hidden), nn.BatchNorm1d(hidden), nn.GELU(), nn.Dropout(dropout),
            nn.Linear(hidden, hidden // 2), nn.BatchNorm1d(hidden // 2), nn.GELU(), nn.Dropout(dropout),
            nn.Linear(hidden // 2, d_out),
        )

    def forward(self, x):
        return self.net(x)


class BinaryHead(nn.Module):
    def __init__(self, d_in: int = 768, hidden: int = 256, dropout: float = 0.3):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(d_in, hidden), nn.BatchNorm1d(hidden), nn.GELU(), nn.Dropout(dropout),
            nn.Linear(hidden, 1),
        )

    def forward(self, x):
        return self.net(x).squeeze(-1)


def letterbox(image: Image.Image, size: int) -> Image.Image:
    fitted = ImageOps.contain(image, (size, size), Image.Resampling.BICUBIC)
    background = Image.new("RGB", (size, size), tuple(round(channel * 255) for channel in DINOV2_MEAN))
    background.paste(fitted, ((size - fitted.width) // 2, (size - fitted.height) // 2))
    return background


def build_transform(size: int = DINOV2_SIZE, *, framing: str = "center"):
    if framing == "center":
        framing_steps = [
            transforms.Resize(size, interpolation=transforms.InterpolationMode.BICUBIC),
            transforms.CenterCrop(size),
        ]
    elif framing == "letterbox":
        framing_steps = [transforms.Lambda(partial(letterbox, size=size))]
    else:
        raise ValueError(f"Unknown framing mode: {framing}")
    return transforms.Compose([*framing_steps, transforms.ToTensor(), transforms.Normalize(DINOV2_MEAN, DINOV2_STD)])


def load_checkpoint(path: Path, device: torch.device):
    """返回 (state, ingredient_head, unknown_head)。unknown_head 可能为 None。"""
    state = torch.load(Path(path), map_location="cpu", weights_only=True)
    d_in = len(state["scaler_mean"])
    if state.get("kind") == "dinov2_hybrid":
        ingredient = MLPHead(d_in, int(state["hidden"]), float(state["dropout"]),
                             len(state["class_names"])).to(device)
        ingredient.load_state_dict(state["ingredient_model"])
        ingredient.eval()
        unknown = MLPHead(d_in, int(state.get("unknown_hidden", 512)),
                          float(state.get("unknown_dropout", 0.3)),
                          int(state.get("unknown_classes", 104))).to(device)
        unknown.load_state_dict(state["unknown_model"])
        unknown.eval()
        return state, ingredient, unknown
    if state.get("kind") == "dinov2_dual":
        ingredient = MLPHead(d_in, int(state["hidden"]), float(state["dropout"]),
                             len(state["class_names"])).to(device)
        ingredient.load_state_dict(state["ingredient_model"])
        ingredient.eval()
        unknown = BinaryHead(d_in, int(state.get("unknown_hidden", 256)),
                             float(state.get("unknown_dropout", 0.3))).to(device)
        unknown.load_state_dict(state["unknown_model"])
        unknown.eval()
        return state, ingredient, unknown
    head = MLPHead(d_in, int(state["hidden"]), float(state["dropout"]),
                   len(state["class_names"])).to(device)
    head.load_state_dict(state["model"])
    head.eval()
    return state, head, None


def load_backbone(device: torch.device):
    try:
        import timm
    except ImportError as exc:  # noqa: BLE001
        raise SystemExit("dinov2_mlp backend 需要 timm：.venv\\Scripts\\python.exe -m pip install timm") from exc
    model = timm.create_model(DINOV2_BACKBONE, pretrained=True, num_classes=0, dynamic_img_size=True)
    model.to(device)
    model.eval()
    return model


class DINOv2Predictor:
    """Load the trained heads and frozen backbone once for repeated image inference."""

    def __init__(self, checkpoint: Path, device: torch.device):
        self.device = device
        self.state, self.ingredient_head, self.unknown_head = load_checkpoint(checkpoint, device)
        self.backbone = load_backbone(device)
        self.input_size = int(self.state.get("input_size", DINOV2_SIZE))
        self.transform = build_transform(self.input_size)
        self.mean = np.asarray(self.state["scaler_mean"], dtype=np.float64)
        self.scale = np.asarray(self.state["scaler_scale"], dtype=np.float64)

    def predict(self, image: Image.Image, threshold: float | None = None, topk: int = 8, *, transform=None,
                confirm_meat: bool = False):
        """返回 (state, selected[(source_class, prob)], known_probabilities, unknown_probability)。"""
        state = self.state
        preprocess = self.transform if transform is None else transform
        tensor = preprocess(image.convert("RGB")).unsqueeze(0).to(self.device)
        with torch.inference_mode():
            feature = self.backbone(tensor).float().cpu().numpy()[0]
        feature = (feature.astype(np.float64) - self.mean) / self.scale
        is_hybrid = state.get("kind") == "dinov2_hybrid"
        is_dual = state.get("kind") == "dinov2_dual"
        has_unknown = bool(state.get("has_unknown", len(state["class_names"]) > 103))
        known_count = int(state.get("known_count") or (
            len(state["class_names"]) - (1 if len(state["class_names"]) > 103 else 0)))
        feature_tensor = torch.tensor(feature, dtype=torch.float32, device=self.device).unsqueeze(0)
        with torch.inference_mode():
            logits = self.ingredient_head(feature_tensor).float().cpu().numpy()[0]
            unknown_values = None
            if is_hybrid:
                unknown_values = self.unknown_head(feature_tensor).float().cpu().numpy()[0]
            elif self.unknown_head is not None:
                unknown_values = float(self.unknown_head(feature_tensor).float().cpu().numpy()[0])
        probabilities = 1.0 / (1.0 + np.exp(-logits.astype(np.float64)))
        known_probabilities = probabilities[:known_count]
        if is_hybrid:
            unknown_probability = float(1.0 / (1.0 + np.exp(-float(unknown_values[-1]))))
        elif is_dual:
            unknown_probability = float(1.0 / (1.0 + np.exp(-float(unknown_values))))
        elif has_unknown:
            unknown_probability = float(probabilities[known_count])
        else:
            unknown_probability = None
        order = np.argsort(-known_probabilities)
        default_threshold = float(state.get("threshold", 0.5))
        use_threshold = default_threshold if threshold is None else float(threshold)
        meat_evidence = None
        if confirm_meat and is_hybrid:
            # The hybrid checkpoint aligns the first 103 outputs of both heads.
            meat_evidence = 1.0 / (1.0 + np.exp(-unknown_values[:known_count].astype(np.float64)))
        selected = []
        for index in order[:topk]:
            score = float(known_probabilities[index])
            if not score >= use_threshold:
                continue
            name = state["source_classes"][index].strip()
            if meat_evidence is not None and category_of(name) == "肉类" and meat_evidence[index] < MEAT_CONFIRMATION_THRESHOLD:
                continue
            selected.append((name, score))
        return state, selected, known_probabilities, unknown_probability


def predict(image_path: Path, run_dir: Path, device: torch.device,
            threshold: float | None = None, topk: int = 8):
    image_path = Path(image_path)
    if not image_path.is_file():
        raise SystemExit(f"图片不存在：{image_path}")
    predictor = DINOv2Predictor(Path(run_dir) / "best.pt", device)
    with Image.open(image_path) as image:
        return predictor.predict(image, threshold=threshold, topk=topk)
