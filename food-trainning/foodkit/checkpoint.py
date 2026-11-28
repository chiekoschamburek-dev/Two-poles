"""checkpoint 与 run 目录管理。

要点：
- 所有 JSON / 权重的写入都是"先写 .tmp 再 replace"，进程被杀也不会留下半个文件。
- `config` 与 `classes` 一起存进权重，续训时逐项比对，防止拿错目录继续训。
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import torch

from . import __version__


def write_json_atomic(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def write_text_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(text, encoding="utf-8")
    temporary.replace(path)


def read_json(path: Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def save_checkpoint(payload: dict, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    torch.save(payload, temporary)
    temporary.replace(path)


def load_checkpoint(path: Path, map_location: str = "cpu") -> dict:
    if not Path(path).is_file():
        raise SystemExit(f"找不到权重文件 {path}")
    return torch.load(path, map_location=map_location, weights_only=True)


def build_checkpoint(model: torch.nn.Module, classes: list[str], config: dict, epoch: int,
                     metrics: dict | None, arch: str) -> dict:
    payload = {
        "model": model.state_dict(),
        "classes": list(classes),
        "config": dict(config),
        "epoch": int(epoch),
        "arch": arch,
        "metrics": metrics or {},
        "tool": f"food-trainning {__version__}",
        "saved_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }
    return payload


def prepare_run_dir(run: Path, resume: bool = False, force: bool = False) -> Path:
    """检查 run 目录能否安全使用；返回 best.pt 是否存在。"""
    run = Path(run)
    run.mkdir(parents=True, exist_ok=True)
    best = run / "best.pt"
    last = run / "last.pt"
    if resume:
        if not last.is_file():
            raise SystemExit(f"--resume 需要 {last}，但该文件不存在")
        return run
    if (best.is_file() or last.is_file()) and not force:
        raise SystemExit(
            f"{run} 里已有训练产物（best.pt 或 last.pt）。\n"
            f"  继续训练：加 --resume（参数必须与首次一致）\n"
            f"  重新开始：加 --force 或换一个 --run 目录"
        )
    return run


def config_mismatch(expected: dict, actual: dict) -> list[str]:
    """比较两个配置字典，返回不一致的键说明（空列表表示一致）。"""
    problems: list[str] = []
    for key, value in expected.items():
        if key not in actual:
            problems.append(f"{key}: 缺少（保存的是 {value!r}）")
        elif actual[key] != value:
            problems.append(f"{key}: 本次 {value!r} != 保存的 {actual[key]!r}")
    return problems


def classes_mismatch(expected: list[str], actual: list[str]) -> str | None:
    if list(expected) == list(actual):
        return None
    if sorted(expected) == sorted(actual):
        return "类别集合相同但顺序不同；类序是权重的一部分，请保持与首次训练一致"
    return f"类别集合不同：本次 {len(actual)} 类，保存的 {len(expected)} 类"