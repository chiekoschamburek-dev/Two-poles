"""图像预缩放缓存。

为什么需要：实测单张「解码 + 训练增强」要 **10.3 ms**（其中 bicubic 缩放约 7.8 ms），
线程并行又受 GIL 限制封顶约 235 img/s，而 GPU 侧 bs=64 能吃 605 img/s —— 数据载入成为瓶颈。

把图片一次性缩到短边 256 再存 JPEG 后，解码降到 ~1 ms、缩放目标更小，端到端能喂满 GPU。
评估路径的语义不变：原流程本来就是「短边缩放到 256 → 中心裁剪 224」，缓存后 `Resize(256)` 变成恒等操作。

缓存目录结构与源目录一一对应，只改扩展名为 .jpg：
    data/food-101/images/pizza/123.jpg → data/cache-256/images/pizza/123.jpg
"""

from __future__ import annotations

import time
import warnings
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image, ImageOps

from .checkpoint import read_json, write_json_atomic
from .config import is_image_file


def cache_root_for(data_dir: Path, source: Path) -> Path:
    """默认缓存位置：数据目录下、名字带源目录名，避免互相覆盖。"""
    return Path(data_dir) / f"cache-256-{Path(source).name}"


def _target_path(source_root: Path, target_root: Path, path: Path) -> Path:
    relative = path.relative_to(source_root)
    return (target_root / relative).with_suffix(".jpg")


def _resize_one(source_root: Path, target_root: Path, path: Path, short_side: int, quality: int,
                force: bool, square: bool = True) -> tuple[str, int]:
    target = _target_path(source_root, target_root, path)
    if target.is_file() and not force:
        return "skipped", target.stat().st_size
    target.parent.mkdir(parents=True, exist_ok=True)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")  # Food-101 里有截断的 TIFF/坏 EXIF，警告对解码无影响
        with Image.open(path) as image:
            image = ImageOps.exif_transpose(image).convert("RGB")
        width, height = image.size
        if square:
            # 中心正方形裁剪再缩放：与"短边缩放到 N → 中心裁剪"取到的原图区域一致，
            # 但得到形状统一的张量，可以整批上 GPU 做增强。
            side = min(width, height)
            left, top = (width - side) // 2, (height - side) // 2
            image = image.crop((left, top, left + side, top + side))
            image = image.resize((short_side, short_side), Image.Resampling.BICUBIC)
        else:
            scale = short_side / min(width, height)
            if scale < 1.0:
                image = image.resize((max(1, round(width * scale)), max(1, round(height * scale))),
                                     Image.Resampling.BICUBIC)
        temporary = target.with_suffix(".tmp.jpg")
        image.save(temporary, "JPEG", quality=quality, optimize=False)
    temporary.replace(target)
    return "written", target.stat().st_size


def cache_is_ready(target_root: Path, source_root: Path, short_side: int, square: bool = True) -> bool:
    marker = Path(target_root) / ".cache-ok.json"
    if not marker.is_file():
        return False
    try:
        payload = read_json(marker)
    except (OSError, ValueError):
        return False
    return (int(payload.get("files", 0)) > 0
            and int(payload.get("short_side", -1)) == short_side
            and bool(payload.get("square", False)) == square
            and payload.get("source") == str(Path(source_root).resolve()))


def build_cache(source_root: Path, target_root: Path, short_side: int = 256, quality: int = 88,
                threads: int = 8, force: bool = False, square: bool = True, log=print) -> dict:
    source_root = Path(source_root)
    target_root = Path(target_root)
    if not source_root.is_dir():
        raise SystemExit(f"源目录不存在：{source_root}")

    files = sorted(path for path in source_root.rglob("*") if path.is_file() and is_image_file(path))
    if not files:
        raise SystemExit(f"{source_root} 下没有图片")

    if cache_is_ready(target_root, source_root, short_side, square) and not force:
        marker = read_json(target_root / ".cache-ok.json")
        log(f"缓存已就绪：{target_root}（{marker.get('files', 0)} 张，{short_side}px"
            f"{'，正方形' if square else ''}）")
        return marker

    log(f"建立图像缓存：{len(files)} 张 → {target_root}（{short_side}px"
        f"{'，中心正方形' if square else '，短边'}，线程 ×{threads}）")
    started = time.time()
    total_bytes = 0
    written = 0

    def work(path: Path):
        return _resize_one(source_root, target_root, path, short_side, quality, force, square)

    with ThreadPoolExecutor(max_workers=max(1, threads)) as pool:
        for index, (status, size) in enumerate(pool.map(work, files), start=1):
            total_bytes += size
            written += status == "written"
            if index % 10000 == 0:
                elapsed = time.time() - started
                log(f"  {index}/{len(files)}  {index / elapsed:.0f} 张/秒，"
                    f"预计剩余 {(len(files) - index) / max(1e-6, index / elapsed) / 60:.1f} 分钟")

    elapsed = time.time() - started
    marker_payload = {
        "source": str(source_root.resolve()),
        "files": len(files),
        "written": written,
        "short_side": short_side,
        "square": square,
        "quality": quality,
        "bytes": total_bytes,
        "seconds": round(elapsed, 1),
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }
    write_json_atomic(target_root / ".cache-ok.json", marker_payload)
    log(f"缓存完成：{len(files)} 张，新增 {written}，共 {total_bytes / 1e9:.2f} GB，"
        f"用时 {elapsed / 60:.1f} 分钟")
    return marker_payload