"""下载并展开 FoodSeg103（103 个食材级类别 + 像素掩码）。

用途：为「多标签识别食材」与「检测+分类」两种做法提供**同一套标注**，这样两条路线能在
同一个"这张图里有哪些食材"的任务上直接比较。

产出结构（全部在 data/foodseg103/ 下）：
    train/images/<id>.jpg      原图
    train/masks/<id>.png       像素级类别掩码（灰度，像素值 = 类别 id）
    train/labels.json          {id: [该图出现的类别 id]}（来自数据集自带 classes_on_image）
    train/boxes.json           {id: [{"class_id": c, "box": [x1,y1,x2,y2]}]}（由掩码连通域推出）
    val/... test/...           同上（HF 只给 train/validation，这里把 validation 按 id 奇偶对半分）
    meta.json                  类别表、划分尺寸、来源、生成时间

用法：python tools/fetch_foodseg103.py
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from foodkit.config import DEFAULT_DATA  # noqa: E402
from foodkit.download import download_parallel  # noqa: E402

REPO = "https://huggingface.co/datasets/EduardoPacheco/FoodSeg103/resolve/main"
FILES = {
    "train": [f"data/train-0000{i}-of-00003.parquet" for i in range(3)],
    "validation": ["data/validation-00000-of-00001.parquet"],
}
MIN_BOX_AREA = 64  # 小于这个像素面积的连通域不当作一个实例


def fetch_parquet(raw_dir: Path, skip_md5: bool = True) -> dict[str, list[Path]]:
    raw_dir.mkdir(parents=True, exist_ok=True)
    paths: dict[str, list[Path]] = {}
    for split, names in FILES.items():
        paths[split] = []
        for name in names:
            target = raw_dir / Path(name).name
            if not target.is_file() or target.stat().st_size < 1024:
                print(f"下载 {name}", flush=True)
                download_parallel(f"{REPO}/{name}", target, threads=16)
            else:
                print(f"已存在 {target.name}（{target.stat().st_size / 1e6:.0f} MB）", flush=True)
            paths[split].append(target)
    return paths


def _decode_image(cell) -> Image.Image:
    if isinstance(cell, dict) and cell.get("bytes"):
        import io

        return Image.open(io.BytesIO(cell["bytes"]))
    if isinstance(cell, str):
        return Image.open(cell)
    raise TypeError(f"无法解析的图片列：{type(cell)}")


def _boxes_from_mask(mask: np.ndarray, min_area: int = MIN_BOX_AREA) -> list[dict]:
    """把类别掩码拆成 per-class 连通域的包围框。"""
    import cv2

    boxes: list[dict] = []
    for class_id in np.unique(mask):
        class_id = int(class_id)
        if class_id == 0:  # 0 = background
            continue
        binary = (mask == class_id).astype(np.uint8)
        count, _, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
        for index in range(1, count):
            x, y, width, height, area = stats[index]
            if int(area) < min_area:
                continue
            boxes.append({"class_id": class_id,
                          "box": [int(x), int(y), int(x + width), int(y + height)],
                          "area": int(area)})
    return boxes


def extract(parquet_paths: list[Path], out_dir: Path, split_name: str, row_limit: int | None = None) -> dict:
    images_dir = out_dir / "images"
    masks_dir = out_dir / "masks"
    images_dir.mkdir(parents=True, exist_ok=True)
    masks_dir.mkdir(parents=True, exist_ok=True)

    labels: dict[str, list[int]] = {}
    boxes: dict[str, list[dict]] = {}
    written = 0
    started = time.time()

    for path in parquet_paths:
        parquet = pq.ParquetFile(path)
        for batch in parquet.iter_batches(batch_size=32):
            data = batch.to_pydict()
            for index in range(len(data["id"])):
                identifier = str(data["id"][index])
                image = _decode_image(data["image"][index]).convert("RGB")
                mask_image = _decode_image(data["label"][index])
                mask = np.array(mask_image)
                if mask.ndim == 3:
                    mask = mask[..., 0]

                image.save(images_dir / f"{identifier}.jpg", "JPEG", quality=92)
                Image.fromarray(mask.astype(np.uint8), mode="L").save(masks_dir / f"{identifier}.png")

                from_mask = sorted({int(v) for v in np.unique(mask) if int(v) != 0})
                declared = sorted({int(v) for v in data["classes_on_image"][index] if int(v) != 0})
                present = declared or from_mask
                labels[identifier] = present
                boxes[identifier] = _boxes_from_mask(mask)
                written += 1
                if row_limit and written >= row_limit:
                    break
                if written % 500 == 0:
                    elapsed = time.time() - started
                    print(f"  {split_name} {written} 张（{written / elapsed:.1f} 张/秒）", flush=True)
            if row_limit and written >= row_limit:
                break
        if row_limit and written >= row_limit:
            break

    (out_dir / "labels.json").write_text(json.dumps(labels, ensure_ascii=False), encoding="utf-8")
    (out_dir / "boxes.json").write_text(json.dumps(boxes, ensure_ascii=False), encoding="utf-8")
    multi = sum(1 for value in labels.values() if len(value) > 1)
    print(f"{split_name}: {written} 张，其中 {multi} 张含 ≥2 类，"
          f"用时 {(time.time() - started) / 60:.1f} 分钟", flush=True)
    return {"images": written, "multi_label_images": multi}


def main() -> int:
    parser = argparse.ArgumentParser(description="下载并展开 FoodSeg103")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA / "foodseg103")
    parser.add_argument("--limit", type=int, default=None, help="每份只取前 N 张（调试用）")
    args = parser.parse_args()

    data_dir: Path = args.data
    raw_dir = data_dir / "raw"
    paths = fetch_parquet(raw_dir)

    id2label_path = raw_dir / "id2label.json"
    if not id2label_path.is_file() or id2label_path.stat().st_size == 0:
        import urllib.request

        request = urllib.request.Request(f"{REPO}/id2label.json", headers={"User-Agent": "fetch"})
        id2label_path.write_bytes(urllib.request.urlopen(request, timeout=30).read())
    id2label = json.loads(id2label_path.read_text(encoding="utf-8"))

    # 训练用 HF 的 train；HF 只给了 train/validation，把 validation 按 id 奇偶对半分出 val / test
    split_plan = {"train": paths["train"], "val": paths["validation"], "test": paths["validation"]}
    summary = {}
    if args.limit:
        summary["train"] = extract(paths["train"], data_dir / "train", "train", row_limit=args.limit)
        summary["all"] = extract(paths["validation"], data_dir / "all", "all", row_limit=args.limit * 2)
    else:
        summary["train"] = extract(paths["train"], data_dir / "train", "train")
        summary["all"] = extract(paths["validation"], data_dir / "all", "all")

    # 把 validation 拆成 val / test：按 id 哈希对半分，两边类别分布近似
    import shutil

    all_dir = data_dir / "all"
    labels_all = json.loads((all_dir / "labels.json").read_text(encoding="utf-8"))
    boxes_all = json.loads((all_dir / "boxes.json").read_text(encoding="utf-8"))
    buckets = {"val": {"labels": {}, "boxes": {}}, "test": {"labels": {}, "boxes": {}}}
    for identifier in sorted(labels_all, key=lambda value: int(value)):
        bucket = "val" if int(identifier) % 2 == 0 else "test"
        buckets[bucket]["labels"][identifier] = labels_all[identifier]
        buckets[bucket]["boxes"][identifier] = boxes_all[identifier]
        target = data_dir / bucket
        (target / "images").mkdir(parents=True, exist_ok=True)
        (target / "masks").mkdir(parents=True, exist_ok=True)
        shutil.copy2(all_dir / "images" / f"{identifier}.jpg", target / "images" / f"{identifier}.jpg")
        shutil.copy2(all_dir / "masks" / f"{identifier}.png", target / "masks" / f"{identifier}.png")
    for bucket, payload in buckets.items():
        target = data_dir / bucket
        (target / "labels.json").write_text(json.dumps(payload["labels"], ensure_ascii=False), encoding="utf-8")
        (target / "boxes.json").write_text(json.dumps(payload["boxes"], ensure_ascii=False), encoding="utf-8")
        summary[bucket] = {"images": len(payload["labels"]),
                           "multi_label_images": sum(1 for v in payload["labels"].values() if len(v) > 1)}
    shutil.rmtree(all_dir, ignore_errors=True)

    train_labels = json.loads((data_dir / "train" / "labels.json").read_text(encoding="utf-8"))
    per_class: dict[str, int] = {}
    for values in train_labels.values():
        for class_id in values:
            per_class[str(class_id)] = per_class.get(str(class_id), 0) + 1
    meta = {
        "source": "https://huggingface.co/datasets/EduardoPacheco/FoodSeg103",
        "classes": len(id2label),
        "id2label": id2label,
        "splits": summary,
        "train_images_per_class": dict(sorted(per_class.items(), key=lambda kv: -kv[1])),
        "min_box_area": MIN_BOX_AREA,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }
    (data_dir / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    print(f"完成：{data_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())