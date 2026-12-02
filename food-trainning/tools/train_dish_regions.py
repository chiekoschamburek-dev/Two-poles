"""Train dish localization on DishSeg24k without adapting the ingredient heads."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import random
import tarfile
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

import numpy as np
import torch
from PIL import Image
from torchvision.ops import box_iou

from foodkit.dinov2_head import DINOV2_BACKBONE, build_transform, load_backbone
from foodkit.dish_regions import (CHECKPOINT_KIND, INPUT_SIZE, DishRegionHead, decode_regions, encode_targets,
                                  image_geometry, region_loss)
from foodkit.localized_ingredients import patch_features


@dataclass(frozen=True)
class Photo:
    path: Path
    boxes: list[list[float]]
    official_split: str


def tar_range_images(path: Path):
    """Read only complete, checksum-valid files from a 512-byte-aligned TAR range."""
    blob = path.read_bytes()
    offset = 0
    while offset + 512 <= len(blob):
        header = blob[offset:offset + 512]
        offset += 512
        if header[257:262] != b"ustar":
            continue
        try:
            member = tarfile.TarInfo.frombuf(header, "utf-8", "strict")
        except (tarfile.HeaderError, UnicodeError):
            continue
        end = offset + member.size
        if end > len(blob):
            return
        name = PurePosixPath(member.name)
        if member.isfile() and name.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}:
            yield name.name, blob[offset:end]
        offset += ((member.size + 511) // 512) * 512


def collect_images(root: Path) -> dict[str, Path]:
    image_dir = root / "images"
    if image_dir.is_dir():
        return {path.name: path for path in image_dir.iterdir() if path.is_file()}
    sources = sorted((root / "ranges").glob("*.tar-range"))
    archive = root / "DishSeg24k_images.tar"
    extracted = root / "sample-images"
    extracted.mkdir(parents=True, exist_ok=True)
    if archive.is_file():
        with tarfile.open(archive, "r:") as source:
            for member in source:
                name = PurePosixPath(member.name)
                if not member.isfile() or name.suffix.lower() not in {".jpg", ".jpeg", ".png", ".webp"}:
                    continue
                path = extracted / name.name
                if not path.is_file():
                    with source.extractfile(member) as handle:
                        path.write_bytes(handle.read())
    else:
        for source in sources:
            count = 0
            for name, data in tar_range_images(source):
                path = extracted / name
                if not path.is_file():
                    path.write_bytes(data)
                count += 1
            print(f"range {source.name}: {count} complete images", flush=True)
    indexed = {path.name: path for path in extracted.iterdir() if path.is_file()}
    if not indexed:
        raise FileNotFoundError(f"没有可用的 DishSeg24k 图片文件：{root}")
    return indexed


def read_coco(root: Path, split: str, images: dict[str, Path]) -> list[Photo]:
    path = root / f"instances_{split}.json"
    if not path.is_file():
        path = root / "annotations" / path.name
    data = json.loads(path.read_text(encoding="utf-8"))
    metadata = {row["id"]: row for row in data["images"] if row["file_name"] in images}
    boxes = defaultdict(list)
    for row in data["annotations"]:
        record = metadata.get(row["image_id"])
        if record is None or row.get("iscrowd"):
            continue
        x, y, width, height = row["bbox"]
        w, h = record["width"], record["height"]
        box = [max(0, x / w), max(0, y / h), min(1, (x + width) / w), min(1, (y + height) / h)]
        if box[2] > box[0] and box[3] > box[1]:
            boxes[row["image_id"]].append(box)
    return [Photo(images[row["file_name"]], boxes[key], split) for key, row in metadata.items() if boxes[key]]


def split_photos(train: list[Photo], test: list[Photo], seed: int, sizes: tuple[int, int, int]):
    rng = random.Random(seed)
    digests = set()
    hashes = []

    def select(rows: list[Photo], maximum: int) -> list[Photo]:
        ordered = sorted(rows, key=lambda row: row.path.name)
        rng.shuffle(ordered)
        selected = []
        for row in ordered:
            payload = row.path.read_bytes()
            digest = hashlib.sha256(payload).digest()
            if digest in digests:
                continue
            with Image.open(io.BytesIO(payload)) as source:
                thumb = np.asarray(source.convert("L").resize((9, 8), Image.Resampling.LANCZOS))
            hash_value = int.from_bytes(np.packbits(thumb[:, 1:] > thumb[:, :-1]).tobytes())
            if any((saved ^ hash_value).bit_count() <= 3 for saved in hashes):
                continue
            digests.add(digest)
            hashes.append(hash_value)
            selected.append(row)
            if len(selected) == maximum:
                break
        return selected

    train_limit, validation_limit, test_limit = sizes
    held_out = select(test, test_limit)
    learning = select(train, train_limit + validation_limit)
    val_size = min(validation_limit, max(1, len(learning) // 5))
    return learning[val_size:val_size + train_limit], learning[:val_size], held_out


@torch.inference_mode()
def encode(photos: list[Photo], backbone, device: torch.device, batch_size: int):
    transform = build_transform(INPUT_SIZE, framing="letterbox")
    features, targets, geometries = [], [], []
    for start in range(0, len(photos), batch_size):
        tensors = []
        for photo in photos[start:start + batch_size]:
            with Image.open(photo.path) as image:
                geometry = image_geometry(image.size)
                tensors.append(transform(image.convert("RGB")))
            geometries.append(geometry)
            sx, sy, left, top = geometry
            boxes = torch.tensor(photo.boxes) * torch.tensor([sx, sy, sx, sy]) + torch.tensor([left, top, left, top])
            targets.append(encode_targets(boxes))
        features.append(patch_features(backbone, torch.stack(tensors).to(device)).to("cpu", dtype=torch.float16))
        done = min(start + batch_size, len(photos))
        if done % 96 == 0 or done == len(photos):
            print(f"encoding {done}/{len(photos)}", flush=True)
    return torch.cat(features).clone(), torch.stack(targets).clone(), geometries


@torch.no_grad()
def predict(head, data, device: torch.device, min_score: float, limit: int = 8):
    features, _, geometries = data
    rows = []
    head.eval()
    for start in range(0, len(features), 64):
        output = head(features[start:start + 64].to(device, dtype=torch.float32)).cpu()
        rows.extend(decode_regions(row, geometries[start + i], min_score, limit=limit) for i, row in enumerate(output))
    return rows


def localization_metrics(photos: list[Photo], predictions: list, threshold: float) -> dict:
    """Greedy same-image matching. AP denominator includes missed instances."""
    distances = [
        box_iou(torch.tensor([box for box, _ in rows]).reshape(-1, 4), torch.tensor(photo.boxes)).numpy()
        for photo, rows in zip(photos, predictions, strict=True)
    ]
    ranked = sorted(((score, image, idx) for image, rows in enumerate(predictions)
                     for idx, (_, score) in enumerate(rows) if score >= threshold), reverse=True)
    unavailable = [np.zeros(len(photo.boxes), dtype=bool) for photo in photos]
    matches = []
    for _, image, index in ranked:
        overlap = np.where(unavailable[image], -1.0, distances[image][index])
        best = int(overlap.argmax())
        match = overlap[best] >= 0.5
        unavailable[image][best] |= match
        matches.append(match)
    total = sum(len(photo.boxes) for photo in photos)
    cumulative = np.cumsum(matches, dtype=float)
    precision_curve = cumulative / np.arange(1, len(matches) + 1)
    precision_envelope = np.maximum.accumulate(precision_curve[::-1])[::-1]
    tp = int(sum(matches))
    images_with_match = sum(bool(matched.any()) for matched in unavailable)
    return {"ap50": float(precision_envelope[np.array(matches, dtype=bool)].sum()) / max(total, 1),
            "precision": tp / max(1, len(matches)), "recall": tp / max(1, total),
            "f1": 2 * tp / max(1, len(matches) + total),
            "gt": total, "predictions": len(matches), "matched": tp, "images_with_match": images_with_match}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=Path("data/dishseg24k"))
    parser.add_argument("--out", type=Path, default=Path("runs/dish_regions"))
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--train", type=int, default=1100)
    parser.add_argument("--val", type=int, default=200)
    parser.add_argument("--test", type=int, default=280)
    parser.add_argument("--epochs", type=int, default=10)
    parser.add_argument("--encode-batch", type=int, default=4)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()
    if min(args.train, args.val, args.test, args.epochs, args.encode_batch) < 1:
        parser.error("数据数量、训练轮数和批大小必须为正")
    torch.manual_seed(args.seed)
    torch.set_num_threads(4)
    device = torch.device(args.device)
    images = collect_images(args.data)
    photos = split_photos(read_coco(args.data, "train", images), read_coco(args.data, "test", images),
                          args.seed, (args.train, args.val, args.test))
    if min(map(len, photos)) < 20:
        raise ValueError(f"至少需要三组各 20 张照片。当前为 {list(map(len, photos))}")
    args.out.mkdir(parents=True, exist_ok=True)
    manifest = {label: [photo.path.name for photo in split] for label, split in zip(("train", "validation", "test"), photos)}
    (args.out / "manifest.json").write_text(json.dumps({"seed": args.seed, **manifest}, indent=2), encoding="utf-8")
    print("photos", {key: len(value) for key, value in manifest.items()}, flush=True)
    backbone = load_backbone(device)
    feature_size = backbone.num_features
    train_features, val_features, test_features = [encode(split, backbone, device, args.encode_batch) for split in photos]
    del backbone
    head = DishRegionHead(feature_size).to(device)
    optimizer = torch.optim.AdamW(head.parameters(), lr=0.001, weight_decay=0.02)
    history = []
    best_ap = -1.0
    best_path = args.out / "best.pt"
    features, targets, _ = train_features
    for epoch in range(1, args.epochs + 1):
        head.train()
        losses = []
        for batch in torch.randperm(len(features)).split(24):
            optimizer.zero_grad(set_to_none=True)
            logits = head(features[batch].to(device, dtype=torch.float32))
            loss = region_loss(logits, targets[batch].to(device))
            loss.backward()
            optimizer.step()
            losses.append(float(loss.detach()))
        val_rows = predict(head, val_features, device, 0.05)
        val = localization_metrics(photos[1], val_rows, 0.05)
        threshold = max((0.12, 0.18, 0.24, 0.30, 0.36, 0.42, 0.48, 0.54, 0.60),
                        key=lambda cutoff: (localization_metrics(photos[1], val_rows, cutoff)["f1"], cutoff))
        result = {"epoch": epoch, "loss": sum(losses) / len(losses), "val_ap50_top8": val["ap50"], "threshold": threshold}
        print(result, flush=True)
        history.append(result)
        if val["ap50"] > best_ap:
            best_ap = val["ap50"]
            temporary = best_path.with_suffix(".tmp")
            torch.save({"kind": CHECKPOINT_KIND, "head": head.state_dict(), "size": INPUT_SIZE,
                        "backbone": DINOV2_BACKBONE, "score_threshold": threshold, "epoch": epoch}, temporary)
            temporary.replace(best_path)
    state = torch.load(best_path, map_location=device, weights_only=True)
    head.load_state_dict(state["head"])
    test = predict(head, test_features, device, 0.05)
    report = {"validation": history, "epoch": state["epoch"], "threshold": state["score_threshold"],
              "test_ap50_top8": localization_metrics(photos[2], test, 0.05)["ap50"],
              "test_operating_point": localization_metrics(photos[2], test, state["score_threshold"])}
    (args.out / "localization.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(report, flush=True)


if __name__ == "__main__":
    main()
