"""在 GPU 上做训练增强。

为什么不在 CPU 上做：本机线程载入受 GIL 限制，实测「解码 + 随机缩放裁剪 + 翻转 + 张量化」
单张 2.7 ms，整个训练只能跑到 ~160–270 img/s，而 GPU 侧 bs=64 能吃 605 img/s —— 一半以上的
时间是 GPU 在等数据。把裁剪/翻转/亮度对比度搬到 GPU 后，CPU 只剩解码与张量化（~1.6 ms/张），
载入就能喂满 GPU。

实现用一个批量仿射采样（`affine_grid` + `grid_sample`）完成"随机缩放裁剪 + 水平翻转"：
每张图一个独立的仿射矩阵，整批一次算完，不需要 Python 循环。

前提：缓存图是**正方形**（`food.py cache` 默认产出短边 square 的正方形中心裁剪），
这样整批张量形状一致，可以直接 stack 后上 GPU。评估路径语义不变：
"短边缩放到 256 → 中心裁剪 224" 与 "中心正方形裁剪到 256 → 中心裁剪 224" 取到的原图区域相同。
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import torch
import torch.nn.functional as F

from .data import build_eval_transform  # noqa: F401  (保持导入路径一致，便于外部引用)


@dataclass
class GpuAugment:
    """批量 GPU 增强：随机缩放裁剪（含长宽比扰动）+ 水平翻转 + 轻量亮度/对比度抖动。"""

    resolution: int = 224
    scale: tuple[float, float] = (0.65, 1.0)
    ratio: tuple[float, float] = (0.8, 1.25)
    flip_probability: float = 0.5
    jitter: float = 0.2
    mean: tuple[float, float, float] = (0.485, 0.456, 0.406)
    std: tuple[float, float, float] = (0.229, 0.224, 0.225)
    enabled: bool = True

    def __post_init__(self) -> None:
        self._mean = None
        self._std = None

    def _stats(self, device: torch.device, dtype: torch.dtype):
        if self._mean is None or self._mean.device != device:
            self._mean = torch.tensor(self.mean, device=device, dtype=dtype).view(1, 3, 1, 1)
            self._std = torch.tensor(self.std, device=device, dtype=dtype).view(1, 3, 1, 1)
        return self._mean, self._std

    def __call__(self, batch: torch.Tensor) -> torch.Tensor:
        """batch: (B, 3, H, W) 已归一化到 [0,1]，位于目标设备。返回 (B, 3, res, res)。"""
        if batch.dim() != 4:
            raise ValueError(f"期望 (B,3,H,W)，收到 {tuple(batch.shape)}")
        mean, std = self._stats(batch.device, batch.dtype)
        if not self.enabled:
            cropped = self._center_crop(batch)
            return (cropped - mean) / std

        count = batch.shape[0]
        height, width = batch.shape[-2:]
        device = batch.device
        dtype = batch.dtype

        area = torch.empty(count, device=device, dtype=dtype).uniform_(self.scale[0], self.scale[1])
        log_ratio = torch.empty(count, device=device, dtype=dtype).uniform_(
            math.log(self.ratio[0]), math.log(self.ratio[1])
        )
        aspect = torch.exp(log_ratio)
        crop_h = torch.sqrt(area * height * width / aspect).clamp(1.0, float(height))
        crop_w = torch.sqrt(area * height * width * aspect).clamp(1.0, float(width))
        scale_x = crop_w / width
        scale_y = crop_h / height

        # 翻转 = 把 x 方向缩放取负号
        flip = torch.rand(count, device=device) < self.flip_probability
        scale_x = torch.where(flip, -scale_x, scale_x)

        # 随机平移：保证裁剪窗口落在图内。中心 cx ∈ [sx/2, 1-sx/2]，归一化坐标偏移 = 2*cx-1
        half_x = crop_w / (2 * width)
        half_y = crop_h / (2 * height)
        low_x = torch.minimum(half_x, 1 - half_x)
        low_y = torch.minimum(half_y, 1 - half_y)
        rand_x = torch.rand(count, device=device, dtype=dtype)
        rand_y = torch.rand(count, device=device, dtype=dtype)
        center_x = 2 * (low_x + (1 - 2 * low_x) * rand_x) - 1
        center_y = 2 * (low_y + (1 - 2 * low_y) * rand_y) - 1

        theta = torch.zeros(count, 2, 3, device=device, dtype=dtype)
        theta[:, 0, 0] = scale_x
        theta[:, 1, 1] = scale_y
        theta[:, 0, 2] = center_x
        theta[:, 1, 2] = center_y

        grid = F.affine_grid(theta, (count, 3, self.resolution, self.resolution), align_corners=False)
        augmented = F.grid_sample(batch, grid, mode="bilinear", padding_mode="reflection",
                                  align_corners=False)

        if self.jitter > 0:
            brightness = torch.empty(count, 1, 1, 1, device=device, dtype=dtype).uniform_(
                1 - self.jitter, 1 + self.jitter
            )
            contrast = torch.empty(count, 1, 1, 1, device=device, dtype=dtype).uniform_(
                1 - self.jitter, 1 + self.jitter
            )
            local_mean = augmented.mean(dim=(1, 2, 3), keepdim=True)
            augmented = (augmented - local_mean) * contrast + local_mean
            augmented = augmented * brightness
            augmented = augmented.clamp_(0.0, 1.0)

        return (augmented - mean) / std

    def _center_crop(self, batch: torch.Tensor) -> torch.Tensor:
        height, width = batch.shape[-2:]
        if height == self.resolution and width == self.resolution:
            return batch
        top = max(0, (height - self.resolution) // 2)
        left = max(0, (width - self.resolution) // 2)
        if height < self.resolution or width < self.resolution:
            batch = F.interpolate(batch, size=(max(height, self.resolution), max(width, self.resolution)),
                                  mode="bilinear", align_corners=False)
            height, width = batch.shape[-2:]
            top = max(0, (height - self.resolution) // 2)
            left = max(0, (width - self.resolution) // 2)
        return batch[:, :, top:top + self.resolution, left:left + self.resolution]