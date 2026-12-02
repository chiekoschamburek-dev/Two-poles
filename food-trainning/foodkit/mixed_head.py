"""Domain-mixed global head (CLS + patch mean) for production inference."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import torch
from PIL import Image

from .coarse_ingredients import coarse_of_class
from .dinov2_head import (DINOV2_SIZE, MLPHead, allowed_meat_candidates, build_transform,
                          select_candidates, sigmoid)


class MixedPredictor:
    """Expose the same predict(...) shape as DINOv2Predictor, using the mixed head.

    - 食材概率来自 325 张域混合的 CLS+patch-mean 头；
    - unknown 概率与肉类 veto 由共享同一次前向的 hybrid 食物头给出；
    - `predict_batch` 让 TTA 的多个视角共用一次 backbone 前向。
    """

    def __init__(self, checkpoint: Path, backbone, hybrid, device: torch.device):
        state = torch.load(Path(checkpoint), map_location="cpu", weights_only=True)
        if state.get("feature_mode") != "cls_mean":
            raise ValueError("mixed checkpoint 必须是 cls_mean")
        if hybrid is not None and int(getattr(hybrid, "input_size", DINOV2_SIZE)) != DINOV2_SIZE:
            raise ValueError("mixed 与 hybrid 的输入尺寸不一致，无法共享 backbone 前向")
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
    def _predict_batch(self, images: list[Image.Image], *, confirm_meat: bool = False):
        """One backbone pass for the batch; mixed and hybrid heads share the CLS tokens."""
        tensors = torch.stack([self.transform(image.convert("RGB")) for image in images]).to(self.device)
        tokens = self.backbone.forward_features(tensors)
        patches = tokens[:, self.backbone.num_prefix_tokens:, :].float()
        patch_mean = patches.mean(1)
        try:
            cls = self.backbone.forward_head(tokens, pre_logits=True).float()
        except TypeError:  # older timm without pre_logits on forward_head
            cls = self.backbone(tensors).float()
        mixed_feature = torch.cat([cls, patch_mean], dim=1).cpu().numpy()
        mixed_feature = (mixed_feature.astype(np.float64) - self.mean) / self.scale
        logits = self.model(torch.tensor(mixed_feature, dtype=torch.float32, device=self.device))
        probabilities = sigmoid(logits.float().cpu().numpy())

        if self.hybrid is None:
            return probabilities, None, None, None
        hybrid_probabilities, unknown_probability, meat_evidence = self.hybrid.head_outputs(
            cls.cpu().numpy(), confirm_meat=confirm_meat)
        return probabilities, hybrid_probabilities, unknown_probability, meat_evidence

    def probabilities(self, image: Image.Image) -> np.ndarray:
        probabilities, _, _, _ = self._predict_batch([image])
        return probabilities[0]

    def predict_batch(self, images: list[Image.Image], *, confirm_meat: bool = False):
        probabilities, hybrid_probabilities, unknown_probability, meat_evidence = self._predict_batch(
            images, confirm_meat=confirm_meat)
        return {
            "state": self.state,
            "probabilities": probabilities,
            "unknown": unknown_probability,
            "meat_evidence": meat_evidence,
            "veto_state": None if self.hybrid is None else self.hybrid.state,
            "veto_probabilities": hybrid_probabilities,
        }

    def predict(self, image: Image.Image, threshold: float | None = None, confirm_meat: bool = False):
        probabilities, hybrid_probabilities, unknown_probability, meat_evidence = self._predict_batch(
            [image], confirm_meat=confirm_meat)
        selected = select_candidates(probabilities[0], self.state, threshold=threshold)
        if confirm_meat and self.hybrid is not None:
            allowed_meat = allowed_meat_candidates(
                hybrid_probabilities[0], self.hybrid.state,
                None if meat_evidence is None else meat_evidence[0])
            selected = [(name, score) for name, score in selected
                        if coarse_of_class(name) != 1 or name in allowed_meat]
        return (self.state, selected, probabilities[0],
                None if unknown_probability is None else float(unknown_probability[0]))