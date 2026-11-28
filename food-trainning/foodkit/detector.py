"""B 臂：检测 + 分类（一张图 → 若干框 → 投影成「有哪些食材」）。

与 A 臂共用同一份数据、同一个类别顺序、同一个测试集；比较时把检测结果按类取最高分投影成
「这类存在」的分数，再用 `foodkit/presence.py` 的同一套指标评分。
检测器额外的定位精度（mAP@0.5）单独算，用来回答「多花的算力值不值」。
"""

from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.utils.data import DataLoader, Dataset
from torchvision.models.detection import fasterrcnn_mobilenet_v3_large_320_fpn
from torchvision.models.detection.faster_rcnn import FastRCNNPredictor
from torchvision.transforms import functional as F

from .multilabel import load_class_ids


class DetectionDataset(Dataset):
    """返回 (图像张量, target)。box 由掩码连通域推出（见 tools/fetch_foodseg103.py）。"""

    def __init__(self, data_dir: Path, split: str) -> None:
        self.root = Path(data_dir) / split
        labels: dict[str, list[int]] = json.loads((self.root / "labels.json").read_text(encoding="utf-8"))
        boxes: dict[str, list[dict]] = json.loads((self.root / "boxes.json").read_text(encoding="utf-8"))
        self.identifiers = sorted(labels, key=lambda value: int(value))
        self.images = [self.root / "images" / f"{identifier}.jpg" for identifier in self.identifiers]
        # 掩码里没解出框的类，用整图框兜底（否则这类在图里就完全不可学）
        self.targets: list[dict] = []
        for identifier in self.identifiers:
            entries = boxes.get(identifier, [])
            present = set(labels[identifier])
            box_list, label_list = [], []
            for entry in entries:
                box_list.append([float(value) for value in entry["box"]])
                label_list.append(int(entry["class_id"]))
                present.discard(int(entry["class_id"]))
            for class_id in present:
                # 掩码里没解出独立连通域的类：用整图占位框（归一化坐标，稍后换算成像素）
                box_list.append([0.0, 0.0, 1.0, 1.0])
                label_list.append(int(class_id))
            target = {
                "boxes": torch.tensor(box_list, dtype=torch.float32) if box_list else torch.zeros((0, 4)),
                "labels": torch.tensor(label_list, dtype=torch.int64) if label_list else torch.zeros(0, dtype=torch.int64),
            }
            self.targets.append(target)

    def __len__(self) -> int:
        return len(self.images)

    def __getitem__(self, index: int):
        from .data import load_image

        image = load_image(self.images[index])
        width, height = image.size
        target = self.targets[index]
        boxes = target["boxes"].clone()
        if boxes.numel():
            # 归一化占位框（x2 ≤ 1）换算成整图像素坐标；真实框本来就是像素坐标，不受影响
            placeholder = (boxes[:, 2] <= 1.0) & (boxes[:, 3] <= 1.0)
            if bool(placeholder.any()):
                boxes[placeholder] = torch.tensor([0.0, 0.0, float(width), float(height)]).expand(
                    int(placeholder.sum()), 4)
        return F.pil_to_tensor(image).float() / 255.0, {
            "boxes": boxes,
            "labels": target["labels"],
        }


def build_model(class_ids: list[int], pretrained: bool = True) -> nn.Module:
    model = fasterrcnn_mobilenet_v3_large_320_fpn(weights="DEFAULT" if pretrained else None)
    in_features = model.roi_heads.box_predictor.cls_score.in_features
    model.roi_heads.box_predictor = FastRCNNPredictor(in_features, num_classes=len(class_ids) + 1)
    return model


def _collate(batch):
    images, targets = zip(*batch)
    return list(images), list(targets)


@dataclass
class DetectorConfig:
    epochs: int = 6
    batch_size: int = 6
    lr: float = 5e-4
    weight_decay: float = 1e-4
    warmup_iters: int = 200
    seed: int = 42
    extra: dict = field(default_factory=dict)


@torch.inference_mode()
def score_detector(model: nn.Module, loader, device: torch.device,
                   class_ids: list[int]) -> tuple[np.ndarray, np.ndarray]:
    """把检测结果投影成 (N, C) 存在性分数：每类取该图所有框里的最高分。"""
    model.eval()
    index = {int(class_id): position for position, class_id in enumerate(class_ids)}
    all_scores: list[np.ndarray] = []
    all_targets: list[np.ndarray] = []
    for images, targets in loader:
        images = [image.to(device) for image in images]
        outputs = model(images)
        for output, target in zip(outputs, targets):
            row = np.zeros(len(class_ids), dtype=np.float32)
            labels = output["labels"].cpu().numpy()
            scores = output["scores"].cpu().numpy()
            for label, confidence in zip(labels, scores):
                position = index.get(int(label))
                if position is not None and confidence > row[position]:
                    row[position] = confidence
            all_scores.append(row)
            truth = np.zeros(len(class_ids), dtype=np.float32)
            for label in target["labels"].tolist():
                position = index.get(int(label))
                if position is not None:
                    truth[position] = 1.0
            all_targets.append(truth)
    return np.stack(all_scores), np.stack(all_targets)


def _iou(box: np.ndarray, others: np.ndarray) -> np.ndarray:
    x1 = np.maximum(box[0], others[:, 0])
    y1 = np.maximum(box[1], others[:, 1])
    x2 = np.minimum(box[2], others[:, 2])
    y2 = np.minimum(box[3], others[:, 3])
    inter = np.clip(x2 - x1, 0, None) * np.clip(y2 - y1, 0, None)
    area_a = (box[2] - box[0]) * (box[3] - box[1])
    area_b = (others[:, 2] - others[:, 0]) * (others[:, 3] - others[:, 1])
    union = area_a + area_b - inter
    return np.where(union > 0, inter / np.maximum(union, 1e-9), 0.0)


@torch.inference_mode()
def detection_map(model: nn.Module, loader, device: torch.device, num_classes: int,
                  iou_threshold: float = 0.5) -> float:
    """单 IoU 的 mAP@0.5（与 COCO 的全 IoU 平均不同，但足够比较两臂与判断定位是否可用）。"""
    from .presence import _average_precision

    model.eval()
    per_class_detections: dict[int, list[tuple[float, int, np.ndarray]]] = {}
    per_class_ground_truth: dict[int, dict[int, np.ndarray]] = {}
    for image_index, (images, targets) in enumerate(loader):
        images = [image.to(device) for image in images]
        outputs = model(images)
        for output, target in zip(outputs, targets):
            boxes = output["boxes"].cpu().numpy()
            labels = output["labels"].cpu().numpy()
            scores = output["scores"].cpu().numpy()
            for box, label, confidence in zip(boxes, labels, scores):
                per_class_detections.setdefault(int(label), []).append((float(confidence), image_index, box))
            truth_boxes = target["boxes"].numpy()
            truth_labels = target["labels"].numpy()
            for label in np.unique(truth_labels):
                mask = truth_labels == label
                per_class_ground_truth.setdefault(int(label), {})[image_index] = truth_boxes[mask]

    average_precisions: list[float] = []
    for class_id, detections in per_class_detections.items():
        ground_truth = per_class_ground_truth.get(class_id)
        if not ground_truth:
            continue
        total_gt = sum(len(boxes) for boxes in ground_truth.values())
        if total_gt == 0:
            continue
        detections.sort(key=lambda item: -item[0])
        matched = {image_index: np.zeros(len(boxes), dtype=bool) for image_index, boxes in ground_truth.items()}
        flags = np.zeros(len(detections), dtype=bool)
        for index, (_, image_index, box) in enumerate(detections):
            boxes = ground_truth.get(image_index)
            if boxes is None or len(boxes) == 0:
                continue
            ious = _iou(box, boxes)
            ious[matched[image_index]] = -1.0
            best = int(np.argmax(ious))
            if ious[best] >= iou_threshold:
                flags[index] = True
                matched[image_index][best] = True
        average_precisions.append(_average_precision(np.asarray([item[0] for item in detections]), flags))
    return float(np.mean(average_precisions)) if average_precisions else 0.0


def train(data_dir: Path, run_dir: Path, config: DetectorConfig, device: torch.device,
          log=print, resume: bool = False) -> dict:
    data_dir, run_dir = Path(data_dir), Path(run_dir)
    run_dir.mkdir(parents=True, exist_ok=True)
    class_ids = load_class_ids(data_dir)
    train_set = DetectionDataset(data_dir, "train")
    val_set = DetectionDataset(data_dir, "val")
    test_set = DetectionDataset(data_dir, "test")

    train_loader = DataLoader(train_set, batch_size=config.batch_size, shuffle=True,
                              num_workers=0, collate_fn=_collate)
    val_loader = DataLoader(val_set, batch_size=config.batch_size, shuffle=False,
                            num_workers=0, collate_fn=_collate)
    test_loader = DataLoader(test_set, batch_size=config.batch_size, shuffle=False,
                             num_workers=0, collate_fn=_collate)
    log(f"B 臂｜train {len(train_set)} / val {len(val_set)} / test {len(test_set)} | "
        f"{len(class_ids)} 类 + background | 320px FasterRCNN-MobileNetV3")

    model = build_model(class_ids).to(device)
    params = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.SGD(params, lr=config.lr, momentum=0.9, weight_decay=config.weight_decay)
    total_iters = max(1, config.epochs * len(train_loader))
    scheduler = torch.optim.lr_scheduler.LambdaLR(
        optimizer,
        lambda step: (min(1.0, (step + 1) / max(1, config.warmup_iters))
                      * 0.5 * (1 + np.cos(np.pi * min(1.0, step / total_iters)))),
    )

    best_map, history = -1.0, []
    best_path = run_dir / "best.pt"
    start_epoch = 0
    if resume and (run_dir / "last.pt").is_file():
        state = torch.load(run_dir / "last.pt", map_location="cpu", weights_only=True)
        model.load_state_dict(state["model"])
        optimizer.load_state_dict(state["optimizer"])
        scheduler.load_state_dict(state["scheduler"])
        start_epoch = int(state.get("epoch", 0))
        history = list(state.get("history", []))
        best_map = max((row["val_map"] for row in history), default=-1.0)

    from .presence import average_precision_per_class, mean_average_precision

    for epoch in range(start_epoch, config.epochs):
        torch.manual_seed(config.seed + epoch)
        model.train()
        started = time.time()
        running, seen = 0.0, 0
        for step, (images, targets) in enumerate(train_loader):
            images = [image.to(device) for image in images]
            targets = [{key: value.to(device) for key, value in target.items()} for target in targets]
            loss_dict = model(images, targets)
            loss = sum(value for value in loss_dict.values())
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(params, 5.0)
            optimizer.step()
            scheduler.step()
            running += float(loss.detach())
            seen += 1
            if step % 100 == 0:
                log(f"  epoch {epoch + 1}/{config.epochs} step {step}/{len(train_loader)} "
                    f"loss {running / max(1, seen):.4f}")

        val_scores, val_targets = score_detector(model, val_loader, device, class_ids)
        val_map = mean_average_precision(average_precision_per_class(val_scores, val_targets, class_ids))
        row = {"epoch": epoch + 1, "train_loss": running / max(1, seen),
               "seconds": round(time.time() - started, 1), "val_map": val_map}
        history.append(row)
        log(json.dumps(row, ensure_ascii=False))
        payload = {"model": model.state_dict(), "class_ids": class_ids, "config": config.__dict__,
                   "epoch": epoch + 1, "history": history, "kind": "detector"}
        torch.save({**payload, "optimizer": optimizer.state_dict(),
                    "scheduler": scheduler.state_dict()}, run_dir / "last.pt")
        if val_map > best_map:
            best_map = val_map
            torch.save(payload, best_path)
        (run_dir / "history.json").write_text(json.dumps(history, ensure_ascii=False, indent=2), encoding="utf-8")

    if best_path.is_file():
        state = torch.load(best_path, map_location="cpu", weights_only=True)
        model.load_state_dict(state["model"])
        log(f"使用最佳权重（第 {state['epoch']} 轮，val mAP {best_map:.4f}）")
    val_scores, val_targets = score_detector(model, val_loader, device, class_ids)
    test_scores, test_targets = score_detector(model, test_loader, device, class_ids)
    np.savez_compressed(run_dir / "scores.npz", val_scores=val_scores, val_targets=val_targets,
                        test_scores=test_scores, test_targets=test_targets)
    localization = detection_map(model, test_loader, device, len(class_ids) + 1)
    (run_dir / "detection_map.json").write_text(json.dumps({"map50": localization}, indent=2), encoding="utf-8")
    log(f"B 臂训练结束：最佳存在性 val mAP {best_map:.4f} | 定位 mAP@0.5 {localization:.4f}")
    return {"history": history, "best_val_map": best_map, "class_ids": class_ids,
            "detection_map50": localization}