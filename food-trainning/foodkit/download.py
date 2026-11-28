"""Food-101 数据集下载与解压。

为什么要自己写下载器：本机实测 ETH 官方源**单流只有 1.0 MB/s**（4.65 GiB 需要 78 分钟），
而同一时刻开 16 个 Range 分段能到 **5.0 MB/s**（约 16–19 分钟）。torchvision 的
`download_and_extract_archive` 是单流下载，因此这里自己实现分段并发 + 断点续传。

只用标准库，不引入额外依赖。
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import tarfile
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from .config import (
    FOOD101_ARCHIVE,
    FOOD101_DIRNAME,
    FOOD101_MD5,
    FOOD101_URL,
)

USER_AGENT = "food-trainning/1.0 (python-urllib; local training project)"
READ_BLOCK = 1 << 20


# --------------------------------------------------------------------------- #
# 小工具
# --------------------------------------------------------------------------- #
def _log(message: str) -> None:
    print(message, flush=True)


def _human(size: float) -> str:
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(size) < 1024.0:
            return f"{size:.1f}{unit}"
        size /= 1024.0
    return f"{size:.1f}PB"


def _request(url: str, start: int | None = None, end: int | None = None, timeout: int = 120):
    headers = {"User-Agent": USER_AGENT}
    if start is not None:
        headers["Range"] = f"bytes={start}-{end}"
    return urllib.request.Request(url, headers=headers)


def fetch_remote_size(url: str, timeout: int = 30) -> int:
    """返回远端文件字节数；同时确认服务端是否接受 Range 请求。"""
    request = _request(url, timeout=timeout)
    response = urllib.request.urlopen(request, timeout=timeout)
    try:
        length = int(response.headers.get("Content-Length") or 0)
        if length:
            return length
        # 服务端没给 Content-Length（例如 chunked）时用 Range 探测：
        probe = urllib.request.urlopen(_request(url, 0, 0), timeout=timeout)
        try:
            content_range = probe.headers.get("Content-Range", "")
            if "/" in content_range:
                return int(content_range.rsplit("/", 1)[1])
        finally:
            probe.close()
        raise RuntimeError(f"无法获取远端文件大小：{url}")
    finally:
        response.close()


class _Progress:
    """后台打印下载进度（每 5 秒一行，写入日志文件也不会乱）。"""

    def __init__(self, total: int, done: int = 0) -> None:
        self.total = total
        self.done = done
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="progress", daemon=True)
        self._started = time.monotonic()
        self._base = done

    def start(self) -> None:
        self._thread.start()

    def add(self, count: int) -> None:
        with self._lock:
            self.done += count

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=5)

    def _run(self) -> None:
        while not self._stop.wait(5.0):
            with self._lock:
                done = self.done
            elapsed = max(1e-6, time.monotonic() - self._started)
            speed = (done - self._base) / elapsed
            ratio = done / self.total if self.total else 0.0
            eta = (self.total - done) / speed if speed > 0 else float("inf")
            _log(
                f"  下载中 {ratio * 100:5.1f}%  {_human(done)}/{_human(self.total)}"
                f"  {_human(speed)}/s  剩余约 {eta / 60:.1f} 分钟"
            )


# --------------------------------------------------------------------------- #
# 分段并发下载
# --------------------------------------------------------------------------- #
def _download_chunk(url: str, start: int, end: int, part: Path, progress: _Progress,
                    retries: int = 3) -> int:
    """下载 [start, end] 闭区间到 part 文件；成功返回字节数。"""
    expected = end - start + 1
    if part.is_file() and part.stat().st_size == expected:
        progress.add(expected)
        return expected

    temp = part.with_suffix(".tmp")
    last_error: Exception | None = None
    for attempt in range(1, retries + 1):
        written = 0
        try:
            request = _request(url, start, end)
            with urllib.request.urlopen(request, timeout=120) as response, temp.open("wb") as handle:
                if response.status != 206:
                    raise RuntimeError(f"服务端未返回 206（got {response.status}），该源可能不支持分段")
                while written < expected:
                    block = response.read(min(READ_BLOCK, expected - written))
                    if not block:
                        break
                    handle.write(block)
                    written += len(block)
                    progress.add(len(block))
            if written != expected:
                raise RuntimeError(f"分块长度不符：期望 {expected}，实际 {written}")
            temp.replace(part)
            return expected
        except Exception as error:  # noqa: BLE001 - 网络异常种类多，统一重试
            last_error = error
            progress.add(-written)  # 本次尝试计入的字节要回退，否则续传进度会虚高
            if temp.exists():
                temp.unlink(missing_ok=True)
            if attempt < retries:
                time.sleep(2.0 * attempt)
    raise RuntimeError(f"分块 {start}-{end} 下载失败：{last_error}")


def download_parallel(url: str, dest: Path, total: int | None = None, threads: int = 16,
                      chunk_size: int = 16 << 20, retries: int = 3) -> Path:
    """把 url 分段并发下载到 dest。已存在的分块会被跳过，因此天然支持续传。"""
    dest.parent.mkdir(parents=True, exist_ok=True)
    total = total or fetch_remote_size(url)
    parts_dir = dest.parent / f".{dest.name}.parts"
    parts_dir.mkdir(parents=True, exist_ok=True)

    ranges: list[tuple[int, int, Path]] = []
    for index, start in enumerate(range(0, total, chunk_size)):
        end = min(start + chunk_size - 1, total - 1)
        ranges.append((start, end, parts_dir / f"chunk_{index:05d}.part"))

    existing = sum(1 for _, _, part in ranges if part.is_file() and part.stat().st_size > 0)
    todo = [(start, end, part) for start, end, part in ranges
            if not (part.is_file() and part.stat().st_size == end - start + 1)]
    _log(f"  文件总大小 {_human(total)}，分 {len(ranges)} 块，已完成 {existing} 块，待下载 {len(todo)} 块")

    progress = _Progress(total, done=sum(p.stat().st_size for _, _, p in ranges if p.is_file()))
    progress.start()
    try:
        with ThreadPoolExecutor(max_workers=max(1, threads)) as pool:
            futures = {
                pool.submit(_download_chunk, url, start, end, part, progress, retries): index
                for index, (start, end, part) in enumerate(todo)
            }
            for future in as_completed(futures):
                future.result()  # 任一失败立即抛出，已完成的分块保留下来供续传
    finally:
        progress.stop()

    # 拼接（先写临时文件再原子替换，避免半成品被当成完整文件）
    if dest.is_file() and dest.stat().st_size == total:
        _log(f"  压缩包已存在且大小正确，跳过拼接：{dest}")
        return dest

    staged = dest.with_suffix(dest.suffix + ".concat")
    _log("  拼接分块…")
    with staged.open("wb") as out_handle:
        for _, _, part in ranges:
            with part.open("rb") as in_handle:
                shutil.copyfileobj(in_handle, out_handle, length=8 << 20)
    if staged.stat().st_size != total:
        raise RuntimeError(f"拼接后大小不符：{staged.stat().st_size} != {total}")
    staged.replace(dest)
    _log(f"  压缩包就绪：{dest}（{_human(dest.stat().st_size)}）")
    return dest


def verify_md5(path: Path, expected: str, block: int = 8 << 20) -> bool:
    digest = hashlib.md5()
    size = path.stat().st_size
    done = 0
    next_report = 256 << 20
    started = time.monotonic()
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(block)
            if not chunk:
                break
            digest.update(chunk)
            done += len(chunk)
            if done >= next_report:
                next_report += 256 << 20
                speed = done / max(1e-6, time.monotonic() - started)
                _log(f"  校验中 {done / size * 100:5.1f}%  {_human(speed)}/s")
    actual = digest.hexdigest()
    if actual != expected:
        _log(f"  MD5 不符：期望 {expected}，实际 {actual}")
        return False
    _log(f"  MD5 校验通过：{actual}")
    return True


# --------------------------------------------------------------------------- #
# 解压
# --------------------------------------------------------------------------- #
def extract_tar(archive: Path, dest: Path, progress_every: int = 20000) -> int:
    """流式解压 tar.gz 到 dest，返回解出的文件数。"""
    dest.mkdir(parents=True, exist_ok=True)
    count = 0
    started = time.monotonic()
    with tarfile.open(archive, "r:gz") as tar:
        members = tar.getmembers()
        total = len(members)
        _log(f"  压缩包内 {total} 个条目，开始解压…")
        for member in members:
            try:
                tar.extract(member, path=dest, filter="data")
            except TypeError:  # Python < 3.12 没有 filter 参数
                tar.extract(member, path=dest)
            if member.isfile():
                count += 1
            if count and count % progress_every == 0:
                elapsed = time.monotonic() - started
                _log(f"  解压中 {count}/{total}  {count / max(1e-6, elapsed):.0f} 文件/秒")
    _log(f"  解压完成：{count} 个文件，用时 {(time.monotonic() - started) / 60:.1f} 分钟")
    return count


# --------------------------------------------------------------------------- #
# Food-101 就绪判断与总入口
# --------------------------------------------------------------------------- #
def food101_paths(data_dir: Path) -> dict[str, Path]:
    root = data_dir / FOOD101_DIRNAME
    return {
        "root": root,
        "train_meta": root / "meta" / "train.json",
        "test_meta": root / "meta" / "test.json",
        "images": root / "images",
        "marker": root / ".extracted-ok.json",
    }


def food101_ready(data_dir: Path) -> bool:
    """判断 Food-101 是否已经完整解压。优先信任解压完成标记，避免每次扫 10 万文件。"""
    paths = food101_paths(data_dir)
    if not (paths["train_meta"].is_file() and paths["test_meta"].is_file() and paths["images"].is_dir()):
        return False
    if not paths["marker"].is_file():
        return False
    try:
        marker = json.loads(paths["marker"].read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    return int(marker.get("files", 0)) >= 100_000


def describe_food101(data_dir: Path) -> str:
    paths = food101_paths(data_dir)
    if not food101_ready(data_dir):
        return f"Food-101 未就绪（{paths['root']}）"
    marker = json.loads(paths["marker"].read_text(encoding="utf-8"))
    classes = len(list(paths["images"].iterdir()))
    return f"Food-101 就绪：{classes} 个类目录、{marker.get('files', 0)} 张图（{paths['root']}）"


def ensure_food101(data_dir: Path, threads: int = 16, keep_archive: bool = False,
                   skip_md5: bool = False, url: str = FOOD101_URL,
                   expected_md5: str = FOOD101_MD5) -> Path:
    """确保 data_dir/food-101 可用：缺什么补什么（下载 → 校验 → 解压）。"""
    data_dir.mkdir(parents=True, exist_ok=True)
    archive = data_dir / FOOD101_ARCHIVE
    paths = food101_paths(data_dir)

    if food101_ready(data_dir):
        _log(describe_food101(data_dir))
        return paths["root"]

    # 1) 下载
    if archive.is_file():
        _log(f"  已存在压缩包 {archive}（{_human(archive.stat().st_size)}），跳过下载")
    else:
        _log(f"  开始下载 {url}")
        download_parallel(url, archive, threads=threads)

    # 2) 校验
    if not skip_md5:
        if not verify_md5(archive, expected_md5):
            _log("  MD5 不一致，删除压缩包后重跑本命令即可重新下载（分块缓存已保留）")
            archive.unlink(missing_ok=True)
            raise SystemExit("Food-101 压缩包校验失败")
    else:
        _log("  --skip-md5：跳过校验")

    # 3) 解压
    if not (paths["train_meta"].is_file() and paths["test_meta"].is_file()):
        _log(f"  解压到 {data_dir}")
        files = extract_tar(archive, data_dir)
        marker_payload = {
            "files": files,
            "archive": archive.name,
            "md5": expected_md5,
            "extracted_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        }
        paths["root"].mkdir(parents=True, exist_ok=True)
        paths["marker"].write_text(json.dumps(marker_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    # 4) 清理
    parts_dir = data_dir / f".{FOOD101_ARCHIVE}.parts"
    if parts_dir.is_dir():
        shutil.rmtree(parts_dir, ignore_errors=True)
        _log(f"  已清理分块缓存 {parts_dir.name}")
    if not keep_archive and archive.is_file():
        archive.unlink()
        _log("  已删除压缩包（需要保留请加 --keep-archive）")

    if not food101_ready(data_dir):
        raise SystemExit("解压后仍未检测到完整的 Food-101，请检查 meta/train.json 与 images/ 目录")
    _log(describe_food101(data_dir))
    return paths["root"]


def main() -> None:
    """`python -m foodkit.download`：后台启动下载时用这个入口。"""
    import argparse

    from .config import DEFAULT_DATA

    parser = argparse.ArgumentParser(description="下载并解压 Food-101")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA)
    parser.add_argument("--threads", type=int, default=16)
    parser.add_argument("--keep-archive", action="store_true")
    parser.add_argument("--skip-md5", action="store_true")
    arguments = parser.parse_args()
    ensure_food101(arguments.data, threads=arguments.threads,
                   keep_archive=arguments.keep_archive, skip_md5=arguments.skip_md5)


if __name__ == "__main__":
    main()