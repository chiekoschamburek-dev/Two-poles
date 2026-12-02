"""Mixed 313-image global head (CLS + patch mean) for production inference."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import torch
from PIL import Image

from .coarse_ingredients import coarse_of_class
from .dinov2_head import DINOV2_SIZE, MLPHead, build_transform


class MixedPredictor:
    """Expose the same predict(...) shape as DINOv2Predictor, using the mixed head.

    - 食材概率来自 313 张域混合的 CLS+patch-mean 头；
    - unknown 概率仍由原 hybrid 头提供；
    - confirm_meat=True 时用 hybrid 的肉类 veto 过滤。
    """

    def __init__(self, checkpoint: Path, backbone, hybrid, device: torch.device):
        state = torch.load(Path(checkpoint), map_location="cpu", weights_only=True)
        if state.get("feature_mode") != "cls_mean":
            raise ValueError("mixed checkpoint 必须是 cls_mean")
        self.device = device
        self.backbone = backbone
        self.hybrid = hybrid
        self.transform = build_transform(DINOV2_SIZE)
        self.source_classes = [name.strip() for name in state["source_classes"]]
        self.mean = np.asarray(state["scaler_mean"], dtype=np.float64)
        self.scale = np.asarray(state["scaler_scale"], dtype=np.float64)
        feature_dim = int(state.get("feature_dim") or len(state["scaler_mean"]))
        self.model = MLPHead(feature_dim, int(state["hidden"]),
                             float(state["dropout"]), len(self.source_classes)).to(device)
        self.model.load_state_dict(state["model"])
        self.model.eval()
        real_metrics = state.get("metrics", {}).get("real_test", {})
        self.threshold = float(real_metrics.get("threshold", 0.65))
        hybrid_state = getattr(hybrid, "state", {}) if hybrid is not None else {}
        self.state = {
            **hybrid_state,
            "source_classes": self.source_classes,
            "threshold": self.threshold,
            "unknown_threshold": float(hybrid_state.get("unknown_threshold", 0.585)),
        }

    @torch.inference_mode()
    def probabilities(self, image: Image.Image) -> np.ndarray:
        tensor = self.transform(image.convert("RGB")).unsqueeze(0).to(self.device)
        tokens = self.backbone.forward_features(tensor)
        patches = tokens[:, self.backbone.num_prefix_tokens:, :].float()
        patch_mean = patches.mean(1).cpu().numpy()[0]
        try:
            cls = self.backbone.forward_head(tokens, pre_logits=True).float().cpu().numpy()[0]
        except TypeError:
            cls = self.backbone(tensor).float().cpu().numpy()[0]
        feature = np.concatenate([cls, patch_mean]).astype(np.float64)
        feature = (feature - self.mean) / self.scale
        logits = self.model(torch.tensor(feature, dtype=torch.float32, device=self.device).unsqueeze(0))
        return torch.sigmoid(logits).cpu().numpy()[0]

    def predict(self, image: Image.Image, threshold: float | None = None, confirm_meat: bool = False):
        probabilities = self.probabilities(image)
        use_threshold = self.threshold if threshold is None else float(threshold)
        order = np.argsort(-probabilities)[:8]
        selected = [(self.source_classes[index].strip(), float(probabilities[index]))
                    for index in order if probabilities[index] >= use_threshold]
        unknown = None
        if self.hybrid is not None:
            _, _, _, unknown = self.hybrid.predict(image, confirm_meat=False)
            if confirm_meat:
                _, allowed, _, _ = self.hybrid.predict(image, confirm_meat=True)
                allowed_meat = {name.strip() for name, _ in allowed
                                if coarse_of_class(name) == 1}
                selected = [(name, score) for name, score in selected
                            if coarse_of_class(name) != 1 or name in allowed_meat]
        return self.state, selected, probabilities, unknown