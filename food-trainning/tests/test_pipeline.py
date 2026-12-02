"""离线自检：不依赖 5 GB 数据、不联网，用合成图把整条链路跑一遍。

运行：
    python -m pytest tests -q

为什么不用 pytest 的 tmp_path：本机沙箱禁止写系统临时目录（实测 PermissionError），
所以所有临时文件都落在工程内的 `runs/_pytest/`，跑完自动清理。
"""

from __future__ import annotations

import os
import shutil
import time
import uuid
from pathlib import Path

import numpy as np
import pytest
import torch
from PIL import Image

import food
from foodkit.config import PROJECT_ROOT
from foodkit.data import stratified_holdout
from foodkit.metrics import MetricAccumulator, calibrate_rejection, confusion_pairs
from foodkit.prepare import check_tree, prepare

WORK_ROOT = PROJECT_ROOT / "runs" / "_pytest"


@pytest.fixture()
def workdir():
    directory = WORK_ROOT / f"{time.strftime('%H%M%S')}-{uuid.uuid4().hex[:6]}"
    directory.mkdir(parents=True, exist_ok=True)
    try:
        yield directory
    finally:
        shutil.rmtree(directory, ignore_errors=True)


def make_image(path: Path, size: tuple[int, int] = (256, 256), seed: int | None = None) -> None:
    rng = np.random.default_rng(seed)
    array = rng.integers(0, 255, (size[1], size[0], 3), dtype=np.uint8)
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(array).save(path, "JPEG", quality=88)


def make_dataset(root: Path, counts: dict[str, tuple[int, int, int]]) -> None:
    """counts: 类名 -> (train, val, test) 张数。"""
    for class_index, (name, (train_count, val_count, test_count)) in enumerate(sorted(counts.items())):
        for split, count in (("train", train_count), ("val", val_count), ("test", test_count)):
            for index in range(count):
                make_image(root / split / name / f"{index:03d}.jpg",
                           seed=hash((class_index, split, index)) % (2 ** 31))


# --------------------------------------------------------------------------- #
# 切分
# --------------------------------------------------------------------------- #
def test_holdout_is_deterministic_and_seed_independent():
    classes = ["a", "b", "c"]
    targets = [index for index in range(3) for _ in range(20)]

    first = stratified_holdout(targets, classes, 0.10)
    os.environ["PYTHONHASHSEED"] = "123"
    torch.manual_seed(999)
    import random

    random.seed(999)
    second = stratified_holdout(targets, classes, 0.10)

    assert first[0] == second[0] and first[1] == second[1], "验证集切分必须与全局 seed 无关"
    train_indices, val_indices = first
    assert len(train_indices) == 54 and len(val_indices) == 6
    # 每类正好留出 2 张
    for target in range(3):
        assert sum(1 for index in val_indices if targets[index] == target) == 2
    assert not set(train_indices) & set(val_indices)


# --------------------------------------------------------------------------- #
# 指标
# --------------------------------------------------------------------------- #
def test_metrics_math_and_confusion_pairs():
    classes = ["甲", "乙", "丙"]
    accumulator = MetricAccumulator(3)
    accumulator.matrix = torch.tensor([[2, 1, 0], [0, 2, 0], [0, 0, 3]], dtype=torch.long)
    accumulator.samples = 8
    accumulator.topk_correct = 8

    metrics = accumulator.compute(classes)
    assert metrics["samples"] == 8
    assert metrics["top1"] == pytest.approx(7 / 8)
    # 逐类 F1：甲 2/(3+2) → 0.8；乙 2/(2+3) → 0.8；丙 3/(3+3) → 1.0
    assert metrics["macro_f1"] == pytest.approx((0.8 + 0.8 + 1.0) / 3)
    assert metrics["per_class"][0]["recall"] == pytest.approx(2 / 3)
    assert metrics["per_class"][1]["precision"] == pytest.approx(2 / 3)
    assert metrics["per_class"][2]["f1"] == pytest.approx(1.0)

    pairs = confusion_pairs(accumulator.matrix, classes, top_n=5)
    assert pairs[0] == {"true": "甲", "predicted": "乙", "count": 1, "share_of_true": pytest.approx(1 / 3)}


def test_rejection_threshold_keeps_precision():
    confidences = torch.tensor([0.99, 0.97, 0.95, 0.90, 0.85, 0.60])
    correct = torch.tensor([True, True, True, False, True, False])
    outcome = calibrate_rejection(confidences, correct, target_precision=0.95)
    assert outcome["threshold"] == pytest.approx(0.95)
    assert outcome["coverage"] == pytest.approx(3 / 6)
    assert outcome["precision"] == pytest.approx(1.0)


# --------------------------------------------------------------------------- #
# prepare：去重与切分
# --------------------------------------------------------------------------- #
def test_prepare_falls_back_when_all_images_share_one_session(workdir):
    """没有 EXIF、修改时间又完全相同（例如整批下载的照片）时，不能让 train 变成空集。"""
    source = workdir / "flat"
    stamp = time.time()
    for class_name in ("炒饭", "饺子"):
        for index in range(9):
            path = source / class_name / f"{index:03d}.jpg"
            make_image(path, seed=5000 + index)
            os.utime(path, (stamp, stamp))  # 全部同一个场次

    out = workdir / "flat_out"
    result = prepare(src=source, out=out, val_ratio=0.2, test_ratio=0.2, seed=3,
                     min_per_class=8, warn_per_class=20)
    assert not result.errors, result.errors
    assert any("退化为逐张切分" in message for message in result.warnings)
    counts = result.counts["炒饭"]
    assert counts["train"] > 0 and counts["val"] > 0 and counts["test"] > 0
    assert check_tree(out, min_per_class=8, warn_per_class=20) == 0


def test_prepare_dedupes_and_splits_by_session(workdir):
    source = workdir / "photos"
    for class_index, class_name in enumerate(["番茄炒蛋", "宫保鸡丁"]):
        for index in range(6):
            path = source / class_name / f"IMG_{class_index}_{index}.jpg"
            make_image(path, seed=1000 + class_index * 10 + index)
            stamp = time.time() - (index * 3600)  # 每张相隔 1 小时 → 不同场次
            os.utime(path, (stamp, stamp))
        # 同一张图再存一份，用来验证精确去重
        shutil.copy2(source / class_name / f"IMG_{class_index}_0.jpg",
                     source / class_name / "copy_of_first.jpg")

    out = workdir / "prepared"
    result = prepare(src=source, out=out, val_ratio=0.2, test_ratio=0.2, seed=7,
                     min_per_class=4, warn_per_class=6)
    assert not result.errors, result.errors
    assert len(result.duplicates) == 2, "每个类里各有一张完全重复的图应被丢弃"
    for split in ("train", "val", "test"):
        for class_name in ("番茄炒蛋", "宫保鸡丁"):
            assert (out / split / class_name).is_dir(), f"{split}/{class_name} 应存在"
    assert (out / "dataset_report.md").is_file()
    assert (out / "dataset_manifest.csv").is_file()
    assert check_tree(out, min_per_class=4, warn_per_class=6) == 0


# --------------------------------------------------------------------------- #
# 端到端（CPU）
# --------------------------------------------------------------------------- #
@pytest.mark.slow
def test_end_to_end_train_test_predict(workdir):
    data = workdir / "mini_food"
    make_dataset(data, {"番茄炒蛋": (4, 2, 2), "宫保鸡丁": (4, 2, 2), "红烧肉": (4, 2, 2)})
    run = workdir / "run"

    code = food.main([
        "train", "--dataset", "folder", "--data", str(data), "--run", str(run),
        "--device", "cpu", "--batch-size", "4", "--workers", "0", "--epochs", "1",
        "--warmup-epochs", "0", "--from-scratch", "--log-every", "1000",
    ])
    assert code == 0
    assert (run / "best.pt").is_file()
    assert (run / "last.pt").is_file()
    history = (run / "history.json").read_text(encoding="utf-8")
    assert '"epoch": 1' in history

    code = food.main(["test", "--dataset", "folder", "--data", str(data), "--run", str(run),
                      "--device", "cpu", "--batch-size", "4", "--workers", "0", "--tta", "flip"])
    assert code == 0
    for name in ("test_metrics.json", "test_confusion.csv", "test_per_class.csv", "rejection.json", "report.md"):
        assert (run / name).is_file(), f"缺少产物 {name}"
    metrics = (run / "test_metrics.json").read_text(encoding="utf-8")
    assert '"top1"' in metrics and '"macro_f1"' in metrics

    sample = data / "test" / "红烧肉" / "000.jpg"
    code = food.main(["predict", "--run", str(run), str(sample), "--device", "cpu", "--json"])
    assert code == 0

    # 目录批量预测
    code = food.main(["predict", "--run", str(run), str(data / "test"), "--device", "cpu"])
    assert code == 0
    assert (run / "predictions.csv").is_file()


def test_end_to_end_rejects_bad_dataset(workdir):
    data = workdir / "broken"
    make_dataset(data, {"only": (3, 1, 1)})
    with pytest.raises(SystemExit):
        # 只有一个类别时必须拒绝训练（项目里用 SystemExit 表达"参数/数据不合规"）
        food.main(["train", "--dataset", "folder", "--data", str(data), "--run", str(workdir / "r2"),
                   "--device", "cpu", "--batch-size", "2", "--workers", "0", "--epochs", "1"])


# --------------------------------------------------------------------------- #
# 类别映射 / 开集
# --------------------------------------------------------------------------- #
def test_class_mapping_covers_every_segmentation_class():
    """映射表必须覆盖 FoodSeg103 的 103 个类，否则推理时会出现英文类名漏到界面上。"""
    from foodkit.mapping import FOOD_CATEGORIES, coverage_report

    seg_dir = PROJECT_ROOT / "data" / "foodseg103"
    if not (seg_dir / "meta.json").is_file():
        pytest.skip("没有 FoodSeg103 元数据，跳过映射覆盖检查")
    report = coverage_report(seg_dir)
    assert report["classes"] == 103
    assert report["missing"] == [], f"未映射的类：{report['missing']}"
    assert list(report["per_category"]) == list(FOOD_CATEGORIES)
    assert len(FOOD_CATEGORIES) == 10


def test_mapping_lookup_is_case_insensitive():
    """数据集里有 `French beans` 这种大写开头的类名。"""
    from foodkit.mapping import category_of, zh_name

    assert zh_name("French beans") == "四季豆"
    assert zh_name("french beans") == "四季豆"
    assert category_of("Tomato") == "蔬菜类"


def test_abstain_auroc_and_calibration():
    import numpy as np

    from foodkit.abstain import auroc, calibrate

    rng = np.random.default_rng(0)
    known = {"max_prob": rng.normal(0.9, 0.05, 500)}
    unknown = {"max_prob": rng.normal(0.7, 0.1, 500)}
    outcome = calibrate(known, unknown, target_accept=0.95)
    entry = outcome["scores"]["max_prob"]
    assert outcome["recommended_score"] == "max_prob"
    assert entry["auroc"] > 0.9
    assert 0.0 < entry["unknown_detection_rate"] <= 1.0
    assert auroc(np.array([1.0, 1.0]), np.array([0.0, 0.0])) == pytest.approx(1.0)
    # 并列分数：AUROC 应取平均秩，完全分不开时是 0.5
    assert auroc(np.array([1.0]), np.array([1.0])) == pytest.approx(0.5)
    assert auroc(np.array([1.0, 1.0]), np.array([1.0, 1.0])) == pytest.approx(0.5)
    assert auroc(np.array([1.0, 1.0, 1.0]), np.array([1.0, 1.0, 1.0])) == pytest.approx(0.5)

def test_dinov2_letterbox_preserves_landscape_edges():
    from foodkit.dinov2_head import build_transform

    image = Image.new("RGB", (90, 30), "blue")
    image.paste("red", (0, 0, 18, 30))
    center = build_transform(30)(image)
    letterbox = build_transform(30, framing="letterbox")(image)

    assert center.shape == letterbox.shape == (3, 30, 30)
    assert center[0, 15, 2] < 0 < letterbox[0, 15, 2]


def test_food_acceptance_rejects_shared_capture_session(workdir):
    import csv

    from tools.eval_food_acceptance import FIELDS, read_manifest

    make_image(workdir / "known.png", seed=1)
    manifest = workdir / "manifest.csv"
    with manifest.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerow({"file": "known.png", "split": "calibration", "session": "lunch-1",
                         "status": "known", "ingredients": "苹果", "annotation_source": "test"})
        writer.writerow({"file": "known.png", "split": "test", "session": "lunch-1",
                         "status": "known", "ingredients": "苹果", "annotation_source": "test"})
    with pytest.raises(ValueError, match="拍摄批次同时出现在两个划分"):
        read_manifest(manifest, workdir, {"苹果"})


def test_food_acceptance_marks_overlapping_score_distributions_infeasible():
    from tools.eval_demo_framing import Photo, Prediction
    from tools.eval_food_acceptance import select_thresholds

    known = Photo(Path("known.png"), "session", frozenset({"苹果"}), "known")
    unknown = Photo(Path("unknown.png"), "session", frozenset(), "unknown-food")
    calibration = [Prediction(known, [("苹果", 0.9)], 0.1),
                   Prediction(unknown, [("苹果", 0.9)], 0.9)]
    thresholds, feasible = select_thresholds(calibration, (0.7, 0.5), 0.2, 0.7)
    assert not feasible
    assert thresholds[1] == 0.0


def test_food_acceptance_checks_each_unknown_group():
    from tools.eval_demo_framing import Photo, Prediction
    from tools.eval_food_acceptance import select_thresholds

    known = Photo(Path("known.png"), "session", frozenset({"苹果"}), "known")
    unknown_food = Photo(Path("unknown-food.png"), "session", frozenset(), "unknown-food")
    non_food = Photo(Path("non-food.png"), "session", frozenset(), "non-food")
    calibration = [Prediction(known, [("苹果", 0.9)], 0.8),
                   Prediction(unknown_food, [("苹果", 0.8)], 0.9)]
    calibration.extend(Prediction(non_food, [], 0.1) for _ in range(9))
    _, feasible = select_thresholds(calibration, (0.7, 0.5), 0.2, 0.7)
    assert not feasible


def test_mixed_plate_calibration_enforces_group_reject_cap():
    from tools.calibrate_mixed_food import Decision, buckets, fit
    from tools.eval_demo_framing import Photo, Prediction

    mixed = Path("mixed.jpg")
    rows = [
        Prediction(Photo(mixed, "mixed-session", frozenset({"米饭"}), "known"), [("米饭", 0.9)], 0.2),
        Prediction(Photo(Path("known.jpg"), "known-session", frozenset({"米饭"}), "known"), [("米饭", 0.9)], 0.8),
        Prediction(Photo(Path("unknown.jpg"), "unknown-session", frozenset(), "unknown-food"), [], 0.3),
        Prediction(Photo(Path("non-food.jpg"), "non-food-session", frozenset(), "non-food"), [], 0.4),
    ]
    threshold_only = fit(rows, {mixed}, Decision(0.5), 0.7, (None,))
    group = buckets(rows, threshold_only.known_threshold, {mixed})
    assert group["fresh_mixed"]["rejected"] == 0
    assert group["unknown-food"]["rejected"] == 0

    rescued = fit(rows, {mixed}, Decision(0.5), 0.7, (0.9,))
    group = buckets(rescued.scores(rows), rescued.known_threshold, {mixed})
    assert group["fresh_mixed"]["rejected"] == 0
    assert group["unknown-food"]["rejected"] == group["non-food"]["rejected"] == 1


def test_rejection_candidate_replaces_only_last_unknown_output(workdir):
    from tools.train_food_rejection import save_candidate

    ingredient = torch.arange(12).reshape(4, 3)
    original_weight = torch.arange(12, dtype=torch.float32).reshape(4, 3)
    original_bias = torch.arange(4, dtype=torch.float32)
    state = {
        "ingredient_model": {"keep": ingredient},
        "unknown_model": {"net.0.weight": torch.ones(3, 3),
                          "net.8.weight": original_weight, "net.8.bias": original_bias},
        "unknown_threshold": 0.5,
        "unknown_auroc": 0.97,
        "metrics": {"ingredient_test_map": 0.7, "unknown_auroc": 0.97}
    }
    probe = torch.nn.Linear(3, 1)
    with torch.no_grad():
        probe.weight.fill_(0.9)
        probe.bias.fill_(-0.3)
    path = workdir / "candidate.pt"
    save_candidate(state, probe, 0.4, path, {"method": "test"})
    candidate = torch.load(path, weights_only=True)
    assert torch.equal(candidate["ingredient_model"]["keep"], ingredient)
    assert torch.equal(candidate["unknown_model"]["net.8.weight"][:-1], original_weight[:-1])
    assert torch.equal(candidate["unknown_model"]["net.8.weight"][-1:], probe.weight)
    assert torch.equal(candidate["unknown_model"]["net.8.bias"][:-1], original_bias[:-1])
    assert torch.equal(candidate["unknown_model"]["net.8.bias"][-1:], probe.bias)
    assert candidate["unknown_threshold"] == 0.4
    assert candidate["metrics"] == {"ingredient_test_map": 0.7}


def test_demo_meat_candidates_require_support_from_both_heads():
    from PIL import Image

    from foodkit.demo_server import FoodServer
    from foodkit.dinov2_head import DINOv2Predictor

    def fixed_scores(probabilities):
        logits = torch.logit(torch.tensor([probabilities]))
        return lambda _: logits

    predictor = DINOv2Predictor.__new__(DINOv2Predictor)
    predictor.device = torch.device("cpu")
    predictor.state = {
        "kind": "dinov2_hybrid", "known_count": 3, "threshold": 0.7, "unknown_threshold": 0.585,
        "class_names": ["rice", "chicken duck", "pork"], "source_classes": ["rice", "chicken duck", "pork"],
    }
    predictor.transform = lambda _: torch.zeros(3, 8, 8)
    predictor.backbone = lambda _: torch.zeros(1, 4)
    predictor.mean = predictor.scale = torch.ones(4).numpy()
    predictor.ingredient_head = fixed_scores([0.96, 0.86, 0.78])
    predictor.unknown_head = fixed_scores([0.08, 0.08, 0.32, 0.15])
    server = FoodServer.__new__(FoodServer)
    server.predictor = predictor
    server.localized = None

    image = Image.new("RGB", (8, 8))
    result = server.recognize(image)
    assert not result["unknown"]
    assert [item["source_class"] for item in result["ingredients"]] == ["rice", "pork"]


def test_demo_combines_local_ingredients_after_the_image_passes_rejection():
    from PIL import Image

    from foodkit.demo_server import FoodServer

    class WholeImagePredictor:
        unknown_probability = 0.1
        tomato_score = 0.3

        def predict(self, image, *, confirm_meat):
            return ({"unknown_threshold": 0.58, "source_classes": ["tomato"]},
                    [("rice", 0.95), ("rape", 0.82)], [self.tomato_score], self.unknown_probability)

    class LocalPredictor:
        calls = 0

        def predict(self, image, whole_image):
            self.calls += 1
            return [("tomato", 0.85), ("leafy greens", 0.88)]

    server = FoodServer.__new__(FoodServer)
    server.predictor = WholeImagePredictor()
    server.localized = LocalPredictor()
    image = Image.new("RGB", (8, 8))

    result = server.recognize(image)
    assert [item["source_class"] for item in result["ingredients"]] == ["rice", "tomato", "rape"]
    server.predictor.tomato_score = 0.1
    result = server.recognize(image)
    assert [item["source_class"] for item in result["ingredients"]] == ["rice", "rape"]
    server.predictor.unknown_probability = 0.9
    assert server.recognize(image) == {"unknown": True, "ingredients": []}
    assert server.localized.calls == 2


def test_tta_keeps_ingredients_when_unknown_is_triggered():
    from PIL import Image

    from foodkit.tta_inference import tta_recognize

    class FakePredictor:
        state = {"source_classes": ["rice", "egg", "pork"],
                 "threshold": 0.55, "unknown_threshold": 0.5}
        probabilities = np.array([0.95, 0.93, 0.91], dtype=np.float32)

        def predict_batch(self, images, *, confirm_meat=False):
            return {
                "state": self.state,
                "probabilities": np.tile(self.probabilities, (len(images), 1)),
                "unknown": np.full(len(images), 0.9, dtype=np.float32),
                "meat_evidence": None,
            }

    predictor = FakePredictor()
    selected, unknown = tta_recognize(predictor, None, Image.new("RGB", (8, 8)))
    assert unknown is True
    assert [name for name, _ in selected] == ["rice", "egg", "pork"]

    # unknown 只标记低置信度，不应清空食材头已过阈值的候选。
    predictor.probabilities = np.array([0.95, 0.80, 0.70], dtype=np.float32)
    selected, unknown = tta_recognize(predictor, None, Image.new("RGB", (8, 8)))
    assert unknown is True
    assert [name for name, _ in selected] == ["rice", "egg", "pork"]

    predictor.probabilities = np.array([0.50, 0.40, 0.30], dtype=np.float32)
    selected, unknown = tta_recognize(predictor, None, Image.new("RGB", (8, 8)))
    assert unknown is True
    assert selected == []
