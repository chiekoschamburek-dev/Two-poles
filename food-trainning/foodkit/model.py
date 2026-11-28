"""模型构建：默认 EfficientNet-B0，可选 B2 / ConvNeXt-Tiny。

选 B0 的理由（本机实测）：bs64 时 605 img/s、峰值显存 3.07 GB，8 GB 显存下留足余量，
参数量 5.3 M，ImageNet 预训练权重只有 21 MB。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

from torch import nn
from torchvision.models import (
    ConvNeXt_Tiny_Weights,
    EfficientNet_B0_Weights,
    EfficientNet_B2_Weights,
    convnext_tiny,
    efficientnet_b0,
    efficientnet_b2,
)


@dataclass(frozen=True)
class ArchSpec:
    factory: Callable
    weights: object
    resolution: int
    default_batch_size: int
    note: str


ARCHS: dict[str, ArchSpec] = {
    "efficientnet_b0": ArchSpec(efficientnet_b0, EfficientNet_B0_Weights.IMAGENET1K_V1, 224, 64,
                                "默认档：5.3M 参数，实测 605 img/s / 3.07 GB"),
    "efficientnet_b2": ArchSpec(efficientnet_b2, EfficientNet_B2_Weights.IMAGENET1K_V1, 260, 32,
                                "更准但更慢，260 输入，显存占用更高"),
    "convnext_tiny": ArchSpec(convnext_tiny, ConvNeXt_Tiny_Weights.IMAGENET1K_V1, 224, 32,
                              "ConvNeXt 小模型，参数量 28M，训练更吃显存"),
}


def arch_names() -> list[str]:
    return list(ARCHS)


def resolution_of(arch: str) -> int:
    return _spec(arch).resolution


def _spec(arch: str) -> ArchSpec:
    if arch not in ARCHS:
        raise SystemExit(f"未知架构 {arch}，可选：{', '.join(ARCHS)}")
    return ARCHS[arch]


def build_model(arch: str, class_count: int, pretrained: bool = True) -> nn.Module:
    spec = _spec(arch)
    model = spec.factory(weights=spec.weights if pretrained else None)
    if arch.startswith("efficientnet"):
        in_features = model.classifier[1].in_features
        model.classifier[1] = nn.Linear(in_features, class_count)
    elif arch.startswith("convnext"):
        in_features = model.classifier[2].in_features
        model.classifier[2] = nn.Linear(in_features, class_count)
    else:  # pragma: no cover - 目前没有其它架构
        raise SystemExit(f"未实现分类头替换：{arch}")
    return model


def split_parameters(model: nn.Module) -> tuple[list[nn.Parameter], list[nn.Parameter]]:
    """把参数分成（主干, 分类头）。分类头用更大学习率，这是小数据集微调的标准做法。"""
    head_parameters = list(model.classifier.parameters())
    head_ids = {id(parameter) for parameter in head_parameters}
    backbone_parameters = [p for p in model.parameters() if id(p) not in head_ids]
    return backbone_parameters, head_parameters


def set_backbone_trainable(model: nn.Module, trainable: bool) -> None:
    for parameter in model.features.parameters():
        parameter.requires_grad = trainable


def count_parameters(model: nn.Module) -> dict[str, int]:
    total = sum(p.numel() for p in model.parameters())
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    return {"total": total, "trainable": trainable}