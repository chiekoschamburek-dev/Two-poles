"""全局常量、默认路径与运行时配置。

约定：
- 所有默认路径都相对本工程根目录（food-trainning/），因此在任何 cwd 下运行都能找到数据与产物。
- 所有写盘动作都落在工程目录内，不依赖系统临时目录（本机沙箱禁止写平台 temp）。
"""

from __future__ import annotations

import os
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

# food-trainning/foodkit/config.py -> food-trainning/
PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATA = PROJECT_ROOT / "data"
DEFAULT_RUNS = PROJECT_ROOT / "runs"

# 预训练权重缓存到工程内：本机沙箱不允许写用户缓存目录，且这样整个工程自包含、可整体删除。
# 放在这里而不是各个入口脚本里，是为了让 `food.py` / `tools/*.py` / pytest 都自动生效。
TORCH_HOME = PROJECT_ROOT / ".torch_home"
os.environ.setdefault("TORCH_HOME", str(TORCH_HOME))

# Food-101 官方发布（ETH Zurich CVL）。本机实测单流 1.0 MB/s、16 线程分段 5.0 MB/s。
FOOD101_URL = "https://data.vision.ee.ethz.ch/cvl/food-101.tar.gz"
FOOD101_MD5 = "85eeb15f3717b99a5da872d97d918f87"
FOOD101_SIZE = 4_996_278_331
FOOD101_ARCHIVE = "food-101.tar.gz"
FOOD101_DIRNAME = "food-101"

# 备用镜像：实测比 ETH 源慢，只在 ETH 源失败时手工启用。
FOOD101_MIRROR_NOTE = "https://huggingface.co/datasets/ethz/food101 （parquet 分片，需额外读取器，不默认使用）"

IMAGENET_MEAN = (0.485, 0.456, 0.406)
IMAGENET_STD = (0.229, 0.224, 0.225)

IMAGE_EXTENSIONS = (".jpg", ".jpeg", ".png", ".bmp", ".webp", ".tif", ".tiff")

# 训练时随机种子的默认值，与参考实现保持一致，便于对比。
DEFAULT_SEED = 42

# 验证集留出比例（Food-101 用官方 train 再切 10%）。
DEFAULT_VAL_FRACTION = 0.10

# 训练超参默认值（依据本机实测：bs64 时 605 img/s、峰值显存 3.07 GB）。
DEFAULT_BATCH_SIZE = 64
DEFAULT_WORKERS = 10  # 实测：线程载入 6→10 个更快（再往上收益递减，GIL 封顶）
DEFAULT_EPOCHS = 12
DEFAULT_LR_BACKBONE = 3e-4
DEFAULT_LR_HEAD = 1e-3
DEFAULT_WEIGHT_DECAY = 0.01
DEFAULT_LABEL_SMOOTHING = 0.1
DEFAULT_WARMUP_EPOCHS = 1

# 拒识阈值校准：接受样本的目标精度。仅在同分布测试集上校准，不能当开集检测。
DEFAULT_TARGET_PRECISION = 0.95

# 写入 checkpoint 的配置白名单：改变其中任何一项都应换一个新的 --run 目录。
CONFIG_KEYS = (
    "dataset",
    "arch",
    "seed",
    "epochs",
    "batch_size",
    "lr_backbone",
    "lr_head",
    "weight_decay",
    "label_smoothing",
    "warmup_epochs",
    "freeze_epochs",
    "aug",
    "val_fraction",
    "from_scratch",
    "select",
)


@dataclass
class RunConfig:
    """一次训练运行的完整配置，用于写进 checkpoint 并在续训时校验。"""

    dataset: str
    arch: str
    seed: int = DEFAULT_SEED
    epochs: int = DEFAULT_EPOCHS
    batch_size: int = DEFAULT_BATCH_SIZE
    lr_backbone: float = DEFAULT_LR_BACKBONE
    lr_head: float = DEFAULT_LR_HEAD
    weight_decay: float = DEFAULT_WEIGHT_DECAY
    label_smoothing: float = DEFAULT_LABEL_SMOOTHING
    warmup_epochs: int = DEFAULT_WARMUP_EPOCHS
    freeze_epochs: int = 0
    aug: str = "light"
    val_fraction: float = DEFAULT_VAL_FRACTION
    from_scratch: bool = False
    select: str = "macro_f1"
    data: str = ""
    extra: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        payload = {key: getattr(self, key) for key in CONFIG_KEYS}
        payload["data"] = self.data
        if self.extra:
            payload.update(self.extra)
        return payload

    def as_json(self) -> str:
        import json

        return json.dumps(self.to_dict(), ensure_ascii=False, indent=2)


def ensure_dir(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    return path


def relative_to_project(path: Path) -> str:
    """把绝对路径转成相对工程根目录的写法，便于写进文档与报告。"""
    try:
        return str(path.resolve().relative_to(PROJECT_ROOT))
    except ValueError:
        return str(path.resolve())


def is_image_file(path: Path) -> bool:
    return path.suffix.lower() in IMAGE_EXTENSIONS