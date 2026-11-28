"""自建菜品数据准备：去重 → 按拍摄场次分组 → 70/15/15 切分 → 体检报告。

为什么必须按"场次"分组切分：同一份饭连拍 10 张、或同一张原图裁 3 次，如果被分到
train 和 test 两边，测试分数会虚高几个百分点，而且完全不能反映"换一份新拍的菜"的表现。

用法（把手机照片按菜名放进目录）：
    照片/
      番茄炒蛋/IMG_0001.jpg …
      宫保鸡丁/IMG_0002.jpg …
    python food.py prepare --src 照片 --out data/my_food

产出：
    data/my_food/{train,val,test}/<菜名>/*.jpg
    data/my_food/dataset_report.md   （每类张数、丢弃的重复图、切分依据）
    data/my_food/dataset_manifest.csv（逐图清单，注明来自哪个场次）
"""

from __future__ import annotations

import csv
import random
import shutil
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Iterable, Sequence

from PIL import Image, UnidentifiedImageError

from .config import IMAGE_EXTENSIONS, is_image_file

EXIF_DATETIME_ORIGINAL = 36867
EXIF_DATETIME = 306
EXIF_IFD = 0x8769
SESSION_MINUTES = 10  # 同一"拍摄场次"的判定粒度
NEAR_DUPLICATE_DISTANCE = 5  # dHash 汉明距离阈值
NEAR_DUPLICATE_MAX_PER_CLASS = 3000  # 超过这个量级放弃 O(n²) 近重复比对


# --------------------------------------------------------------------------- #
# 数据结构
# --------------------------------------------------------------------------- #
@dataclass
class ImageRecord:
    path: Path
    class_name: str
    sha256: str
    dhash: int
    session: str
    width: int
    height: int
    split: str = ""
    origin: str = ""  # 保留重复/被丢弃时的说明


@dataclass
class PrepareResult:
    out: Path
    classes: list[str]
    val_ratio: float = 0.15
    test_ratio: float = 0.15
    counts: dict[str, dict[str, int]] = field(default_factory=dict)
    duplicates: list[dict] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


# --------------------------------------------------------------------------- #
# 扫描与指纹
# --------------------------------------------------------------------------- #
def discover_classes(src: Path) -> tuple[dict[str, list[Path]], list[str]]:
    """一个子目录 = 一个类别；src 下没有子目录时，把 src 自身当成一个类别。"""
    src = Path(src)
    if not src.is_dir():
        raise SystemExit(f"照片目录不存在：{src}")
    subdirs = [entry for entry in sorted(src.iterdir()) if entry.is_dir()]
    mapping: dict[str, list[Path]] = {}
    ignored: list[str] = []
    if subdirs:
        for directory in subdirs:
            files = [path for path in sorted(directory.rglob("*")) if path.is_file() and is_image_file(path)]
            mapping[directory.name.strip()] = files
            for path in sorted(directory.rglob("*")):
                if path.is_file() and not is_image_file(path):
                    ignored.append(str(path.relative_to(src)))
    else:
        files = [path for path in sorted(src.rglob("*")) if path.is_file() and is_image_file(path)]
        mapping[src.name.strip()] = files
        for path in sorted(src.rglob("*")):
            if path.is_file() and not is_image_file(path):
                ignored.append(str(path.relative_to(src)))
    return mapping, ignored


def _exif_timestamp(image: Image.Image) -> datetime | None:
    import warnings

    try:
        with warnings.catch_warnings():
            # 部分 Food-101 图片的 EXIF 是坏的，PIL 会反复告警；这里只关心能否读到时间
            warnings.simplefilter("ignore")
            exif = image.getexif()
    except Exception:  # noqa: BLE001 - 坏 EXIF 不应中断整个流程
        return None
    candidates = []
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        try:
            candidates.append(exif.get_ifd(EXIF_IFD).get(EXIF_DATETIME_ORIGINAL))
        except Exception:  # noqa: BLE001
            pass
    candidates.append(exif.get(EXIF_DATETIME_ORIGINAL))
    candidates.append(exif.get(EXIF_DATETIME))
    for value in candidates:
        if not value:
            continue
        if isinstance(value, bytes):
            value = value.decode("ascii", "ignore")
        text = str(value).strip()
        for pattern in ("%Y:%m:%d %H:%M:%S", "%Y-%m-%d %H:%M:%S"):
            try:
                return datetime.strptime(text, pattern)
            except ValueError:
                continue
    return None


def _dhash(image: Image.Image, size: int = 8) -> int:
    """64 位差异哈希，用来抓"同一张图重拍/裁剪/改尺寸"。"""
    gray = image.convert("L").resize((size + 1, size), Image.Resampling.LANCZOS)
    pixels = list(gray.tobytes())
    bits = 0
    for row in range(size):
        base = row * (size + 1)
        for column in range(size):
            bits = (bits << 1) | (1 if pixels[base + column] > pixels[base + column + 1] else 0)
    return bits


def fingerprint(path: Path, class_name: str, verbose_every: int = 200) -> ImageRecord | None:
    import hashlib
    import warnings

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")  # 坏 EXIF/截断 TIFF 的警告不影响能否读取
            with Image.open(path) as image:
                image.load()
                width, height = image.size
                stamp = _exif_timestamp(image)
                near = _dhash(image)
    except (UnidentifiedImageError, OSError):
        return None
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if stamp is not None:
        minutes = (stamp.minute // SESSION_MINUTES) * SESSION_MINUTES
        session = f"exif:{stamp.strftime('%Y%m%d%H')}{minutes:02d}"
    else:
        try:
            modified = datetime.fromtimestamp(path.stat().st_mtime)
        except OSError:
            modified = datetime.now()
        minutes = (modified.minute // SESSION_MINUTES) * SESSION_MINUTES
        session = f"mtime:{modified.strftime('%Y%m%d%H')}{minutes:02d}"
    return ImageRecord(path=path, class_name=class_name, sha256=digest, dhash=near,
                       session=session, width=width, height=height)


# --------------------------------------------------------------------------- #
# 去重
# --------------------------------------------------------------------------- #
def deduplicate(records: Sequence[ImageRecord], result: PrepareResult) -> list[ImageRecord]:
    """先按 SHA-256 去重（完全相同），再按 dHash 汉明距离去重（近重复）。"""
    kept: list[ImageRecord] = []
    seen_digest: dict[str, ImageRecord] = {}
    for record in records:
        previous = seen_digest.get(record.sha256)
        if previous is not None:
            result.duplicates.append({
                "class": record.class_name,
                "dropped": str(record.path),
                "kept": str(previous.path),
                "reason": "SHA-256 完全相同",
            })
            continue
        seen_digest[record.sha256] = record
        kept.append(record)

    by_class: dict[str, list[ImageRecord]] = defaultdict(list)
    for record in kept:
        by_class[record.class_name].append(record)

    survivors: list[ImageRecord] = []
    for class_name, group in by_class.items():
        if len(group) > NEAR_DUPLICATE_MAX_PER_CLASS:
            result.warnings.append(
                f"{class_name} 有 {len(group)} 张图，超过 {NEAR_DUPLICATE_MAX_PER_CLASS} 张，"
                f"跳过近重复比对（只做精确去重）"
            )
            survivors.extend(group)
            continue
        accepted: list[ImageRecord] = []
        for record in group:
            duplicate_of = None
            for other in accepted:
                if (record.dhash ^ other.dhash).bit_count() <= NEAR_DUPLICATE_DISTANCE:
                    duplicate_of = other
                    break
            if duplicate_of is None:
                accepted.append(record)
            else:
                result.duplicates.append({
                    "class": class_name,
                    "dropped": str(record.path),
                    "kept": str(duplicate_of.path),
                    "reason": f"dHash 汉明距离 ≤ {NEAR_DUPLICATE_DISTANCE}",
                })
        survivors.extend(accepted)
    return survivors


# --------------------------------------------------------------------------- #
# 切分
# --------------------------------------------------------------------------- #
def assign_splits(records: Sequence[ImageRecord], val_ratio: float, test_ratio: float,
                  seed: int = 42) -> tuple[dict[str, list[ImageRecord]], list[str]]:
    """按"场次"整体分配：同一场次的图只会进同一个 split。

    分配用"缺口最大优先"的贪心：每来一个场次，就投给目前离目标比例差得最远的 split。
    这样能避免"第一个大场次全进 test、train 被掏空"这类在小数据集上很致命的问题。
    另外：场次少于 3 个的类无法既按场次隔离又切三份，退化为逐张切分并给出警告
    （没有 EXIF、图都是从同一处下载的照片就属于这种情况）。
    """
    by_class: dict[str, list[ImageRecord]] = defaultdict(list)
    for record in records:
        by_class[record.class_name].append(record)

    splits: dict[str, list[ImageRecord]] = {"train": [], "val": [], "test": []}
    warnings: list[str] = []
    targets = {"train": 1.0 - val_ratio - test_ratio, "val": val_ratio, "test": test_ratio}

    for class_name in sorted(by_class):
        members = by_class[class_name]
        grouped: dict[str, list[ImageRecord]] = defaultdict(list)
        for record in members:
            grouped[record.session].append(record)
        sessions = sorted(grouped)
        if len(sessions) < 3:
            warnings.append(
                f"{class_name} 只有 {len(sessions)} 个拍摄场次，无法既按场次隔离又切成三份；"
                f"退化为逐张切分（同一场次的连拍图可能跨组，测试分数会偏乐观）"
            )
            sessions = [f"{record.session}#{index}" for index, record in enumerate(members)]
            grouped = {key: [record] for key, record in zip(sessions, members)}

        random.Random(f"{seed}:{class_name}").shuffle(sessions)
        total = len(members)
        target_px = {name: targets[name] * total for name in splits}
        assigned = {name: 0 for name in splits}
        blocks: dict[str, list[list[ImageRecord]]] = {name: [] for name in splits}

        for session in sessions:
            block = grouped[session]
            # 平手时优先喂 train，保证训练集不会被 val/test 抢空
            pick = max(splits, key=lambda name: (target_px[name] - assigned[name], name == "train"))
            blocks[pick].append(block)
            assigned[pick] += len(block)

        if len(sessions) >= 3:
            for name in splits:
                if not blocks[name]:
                    donor = max(splits, key=lambda other: len(blocks[other]))
                    if len(blocks[donor]) > 1:
                        blocks[name].append(blocks[donor].pop())
                        warnings.append(f"{class_name} 的 {name} 原本为空，已从 {donor} 挪一个场次补上")

        for name in splits:
            for block in blocks[name]:
                for record in block:
                    record.split = name
                splits[name].extend(block)
    return splits, warnings


# --------------------------------------------------------------------------- #
# 落盘与报告
# --------------------------------------------------------------------------- #
def materialize(splits: dict[str, list[ImageRecord]], out: Path, move: bool = False) -> None:
    for split, records in splits.items():
        for record in records:
            destination = Path(out) / split / record.class_name / record.path.name
            destination.parent.mkdir(parents=True, exist_ok=True)
            if destination.exists():
                destination = destination.with_name(f"{record.path.stem}_{abs(hash(record.path)) % 10000}"
                                                    f"{record.path.suffix}")
            if move:
                shutil.move(str(record.path), destination)
            else:
                shutil.copy2(record.path, destination)


def write_manifest(out: Path, splits: dict[str, list[ImageRecord]]) -> None:
    path = Path(out) / "dataset_manifest.csv"
    with path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["split", "class", "file", "source", "session", "sha256", "width", "height"])
        for split, records in splits.items():
            for record in records:
                writer.writerow([split, record.class_name, (Path(out) / split / record.class_name / record.path.name).name,
                                 str(record.path), record.session, record.sha256,
                                 record.width, record.height])


def render_report(result: PrepareResult) -> str:
    lines = ["# 自建菜品数据集体检报告", ""]
    lines.append(f"- 输出目录：`{result.out}`")
    lines.append(f"- 类别数：{len(result.classes)}")
    total = sum(sum(counts.values()) for counts in result.counts.values())
    lines.append(f"- 保留图片：{total} 张（去重丢弃 {len(result.duplicates)} 张）")
    lines.append("")
    lines.append("## 每类张数")
    lines.append("")
    lines.append("| 类别 | train | val | test | 合计 | 状态 |")
    lines.append("| --- | ---: | ---: | ---: | ---: | --- |")
    for class_name in result.classes:
        counts = result.counts.get(class_name, {})
        train = counts.get("train", 0)
        val = counts.get("val", 0)
        test = counts.get("test", 0)
        subtotal = train + val + test
        if subtotal < 8:
            status = "❌ 太少（<8）"
        elif subtotal < 20:
            status = "⚠️ 偏少（<20）"
        elif min(train, val, test) == 0:
            status = "⚠️ 有切分为空"
        else:
            status = "✅"
        lines.append(f"| {class_name} | {train} | {val} | {test} | {subtotal} | {status} |")
    lines.append("")
    if result.errors:
        lines.append("## 错误（必须先修）")
        lines.append("")
        lines.extend(f"- {message}" for message in result.errors)
        lines.append("")
    if result.warnings:
        lines.append("## 警告（可以跑，但结果可信度打折）")
        lines.append("")
        lines.extend(f"- {message}" for message in result.warnings)
        lines.append("")
    if result.duplicates:
        lines.append(f"## 去重明细（共 {len(result.duplicates)} 张，只列前 20 条）")
        lines.append("")
        lines.append("| 类别 | 丢弃 | 保留 | 原因 |")
        lines.append("| --- | --- | --- | --- |")
        for item in result.duplicates[:20]:
            lines.append(f"| {item['class']} | `{Path(item['dropped']).name}` | "
                         f"`{Path(item['kept']).name}` | {item['reason']} |")
        lines.append("")
    lines.extend([
        "## 切分口径",
        "",
        f"- 同一拍摄场次（EXIF 时间取整 {SESSION_MINUTES} 分钟；无 EXIF 时用文件修改时间）的图片整体进入同一个 split。",
        f"- 比例：train / val / test ≈ {1 - result.val_ratio - result.test_ratio:.0%} / "
        f"{result.val_ratio:.0%} / {result.test_ratio:.0%}（按场次成组分配，因此每类实际比例会有偏差）。",
        "- 测试集才是验收依据；验证集只用于挑最佳轮次，不能当成绩汇报。",
        "",
    ])
    return "\n".join(lines)


# --------------------------------------------------------------------------- #
# 既有目录树检查
# --------------------------------------------------------------------------- #
def check_tree(root: Path, min_per_class: int = 8, warn_per_class: int = 20) -> int:
    """检查已有的 train/val/test 目录树；返回退出码（0 正常，1 有错误）。"""
    import hashlib

    root = Path(root)
    problems: list[str] = []
    warnings: list[str] = []
    class_sets: dict[str, set[str]] = {}
    counts: dict[str, dict[str, int]] = {}
    digests: dict[str, list[tuple[str, Path]]] = defaultdict(list)

    for split in ("train", "val", "test"):
        split_dir = root / split
        if not split_dir.is_dir():
            problems.append(f"缺少目录 {split_dir}")
            continue
        classes = sorted(entry.name for entry in split_dir.iterdir() if entry.is_dir())
        class_sets[split] = set(classes)
        counts[split] = {}
        for class_name in classes:
            files = [path for path in sorted((split_dir / class_name).rglob("*"))
                     if path.is_file() and is_image_file(path)]
            counts[split][class_name] = len(files)
            if len(files) == 0:
                problems.append(f"{split}/{class_name} 是空目录（ImageFolder 会直接报错）")
            for path in files:
                try:
                    with Image.open(path) as image:
                        image.load()
                except Exception as error:  # noqa: BLE001
                    problems.append(f"无法读取 {path}：{error}")
                    continue
                digests[hashlib.sha256(path.read_bytes()).hexdigest()].append((split, path))

    if len(class_sets) == 3:
        reference = class_sets["train"]
        for split, classes in class_sets.items():
            if classes != reference:
                problems.append(f"{split} 的类名与 train 不一致：缺失 {sorted(reference - classes)[:5]}，"
                                f"多出 {sorted(classes - reference)[:5]}")

    leaked = {digest: entries for digest, entries in digests.items()
              if len({split for split, _ in entries}) > 1}
    if leaked:
        for digest, entries in list(leaked.items())[:10]:
            split_names = sorted({split for split, _ in entries})
            warnings.append(f"同一张图出现在多个 split（{split_names}）："
                            f"{[str(path).split(str(root))[-1] for _, path in entries][:3]}")

    totals = defaultdict(int)
    for split, per_class in counts.items():
        for class_name, count in per_class.items():
            totals[class_name] += count
    for class_name, total in sorted(totals.items()):
        if total < min_per_class:
            problems.append(f"{class_name} 只有 {total} 张，少于 {min_per_class} 张")
        elif total < warn_per_class:
            warnings.append(f"{class_name} 只有 {total} 张，少于建议的 {warn_per_class} 张")
        train_count = counts.get("train", {}).get(class_name, 0)
        if train_count == 0 and total > 0:
            problems.append(f"{class_name} 在 train 里没有图片")

    print(f"检查目录：{root}")
    print(f"类别数：{len(totals)}  图片总数：{sum(totals.values())}")
    for class_name in sorted(totals):
        row = [counts.get(split, {}).get(class_name, 0) for split in ("train", "val", "test")]
        print(f"  {class_name:<20} train {row[0]:>4}  val {row[1]:>4}  test {row[2]:>4}")
    for message in warnings:
        print(f"  [警告] {message}")
    for message in problems:
        print(f"  [错误] {message}")
    if not problems:
        print("结论：目录结构可用。")
    return 0 if not problems else 1


# --------------------------------------------------------------------------- #
# 主流程
# --------------------------------------------------------------------------- #
def prepare(src: Path, out: Path, val_ratio: float = 0.15, test_ratio: float = 0.15,
            seed: int = 42, min_per_class: int = 8, warn_per_class: int = 20,
            move: bool = False, dry_run: bool = False, overwrite: bool = False) -> PrepareResult:
    mapping, ignored = discover_classes(Path(src))
    result = PrepareResult(
        out=Path(out),
        classes=sorted(name for name, files in mapping.items() if files),
        val_ratio=val_ratio,
        test_ratio=test_ratio,
    )

    if ignored:
        result.warnings.append(f"忽略了 {len(ignored)} 个非图片文件（示例：{ignored[:3]}）")

    for class_name, files in sorted(mapping.items()):
        if not files:
            result.errors.append(f"类别 {class_name} 里没有图片")
        elif len(files) < min_per_class:
            result.errors.append(f"{class_name} 只有 {len(files)} 张，少于 {min_per_class} 张")
        elif len(files) < warn_per_class:
            result.warnings.append(f"{class_name} 只有 {len(files)} 张，少于建议的 {warn_per_class} 张")
    if len(result.classes) < 2:
        result.errors.append(f"至少需要 2 个类别，当前 {len(result.classes)} 个")
    if val_ratio + test_ratio >= 0.9:
        result.errors.append("val + test 比例过大（≥0.9），训练集会被掏空")
    if result.errors:
        return result

    records: list[ImageRecord] = []
    unreadable: list[Path] = []
    for index, (class_name, files) in enumerate(sorted(mapping.items()), start=1):
        for path in files:
            record = fingerprint(path, class_name)
            if record is None:
                unreadable.append(path)
                continue
            records.append(record)
        print(f"  指纹 {index}/{len(mapping)} {class_name}: {len(files)} 张（累计 {len(records)}）", flush=True)
    if unreadable:
        result.warnings.append(f"{len(unreadable)} 个文件无法作为图片读取，已跳过（示例：{unreadable[:3]}）")

    kept = deduplicate(records, result)
    splits, split_warnings = assign_splits(kept, val_ratio, test_ratio, seed)
    result.warnings.extend(split_warnings)

    for class_name in result.classes:
        result.counts[class_name] = {
            split: sum(1 for record in splits[split] if record.class_name == class_name)
            for split in ("train", "val", "test")
        }
    for class_name, per_split in result.counts.items():
        empty = [split for split, count in per_split.items() if count == 0]
        if empty:
            result.warnings.append(f"{class_name} 的 {empty} 切分为空（场次太少时会出现），"
                                   f"验证/测试可能不稳定")

    print(f"  去重后 {len(kept)} 张；train {len(splits['train'])} / val {len(splits['val'])} / "
          f"test {len(splits['test'])}")
    if dry_run:
        print("  --dry-run：只出报告，不写图片")
    else:
        if Path(out).exists() and any(Path(out).iterdir()) and not overwrite:
            result.errors.append(f"{out} 已存在且非空；加 --overwrite 才会覆盖")
            return result
        if overwrite and Path(out).is_dir():
            for split in ("train", "val", "test"):
                shutil.rmtree(Path(out) / split, ignore_errors=True)
        materialize(splits, Path(out), move=move)
        write_manifest(Path(out), splits)
        print(f"  已写入 {out}")

    report_text = render_report(result)
    if dry_run:
        print(report_text)
    else:
        Path(out).mkdir(parents=True, exist_ok=True)
        (Path(out) / "dataset_report.md").write_text(report_text, encoding="utf-8")
        print(f"  报告：{Path(out) / 'dataset_report.md'}")
    return result