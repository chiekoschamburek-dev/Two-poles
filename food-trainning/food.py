#!/usr/bin/env python
"""独立食物识别模型训练 / 评估 / 推理的命令行入口。

常用命令（在 food-trainning 目录下执行）：
    python food.py check
    python food.py download
    python food.py train --dataset food101 --run runs/food101
    python food.py test  --dataset food101 --run runs/food101
    python food.py predict --run runs/food101 "D:\\照片\\午饭.jpg"
    python food.py prepare --src 照片 --out data/my_food
    python food.py train --dataset folder --data data/my_food --run runs/my_food
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

# 预训练权重缓存到工程内：本机沙箱不允许写用户缓存目录，且这样整个工程自包含、可整体删除。
# 必须在任何 torchvision 模型构建之前设置（torch.hub 读取该环境变量是惰性的）。
os.environ.setdefault("TORCH_HOME", str(Path(__file__).resolve().parent / ".torch_home"))

# Windows 控制台默认可能不是 UTF-8，中文类名打印时会炸；这里显式改为 UTF-8。
for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001 - 重定向到文件/管道时可能不支持
        pass

from foodkit import __version__  # noqa: E402
from foodkit.checkpoint import load_checkpoint, read_json, write_json_atomic  # noqa: E402
from foodkit.config import (  # noqa: E402
    DEFAULT_BATCH_SIZE,
    DEFAULT_DATA,
    DEFAULT_EPOCHS,
    DEFAULT_LR_BACKBONE,
    DEFAULT_LR_HEAD,
    DEFAULT_RUNS,
    DEFAULT_SEED,
    DEFAULT_TARGET_PRECISION,
    DEFAULT_VAL_FRACTION,
    DEFAULT_WARMUP_EPOCHS,
    DEFAULT_WEIGHT_DECAY,
    DEFAULT_WORKERS,
    DEFAULT_LABEL_SMOOTHING,
    RunConfig,
    ensure_dir,
    relative_to_project,
)


# --------------------------------------------------------------------------- #
# check
# --------------------------------------------------------------------------- #
def cmd_check(args) -> int:
    from foodkit.download import describe_food101, food101_ready
    from foodkit.model import arch_names
    from foodkit.report import gather_environment

    environment = gather_environment()
    print(f"food-trainning {__version__}")
    print(f"  python      {environment['python']}  ({environment['executable']})")
    print(f"  torch       {environment['torch']}  (CUDA build {environment['cuda_build']})")
    print(f"  torchvision {environment['torchvision']}")
    print(f"  GPU         {environment['gpu']}")
    print(f"  平台        {environment['platform']}")

    import torch

    if torch.cuda.is_available():
        probe = torch.ones((16, 16), device="cuda")
        value = float((probe @ probe)[0, 0])
        print(f"  CUDA 自检   {value:.0f}（应为 16）")
    else:
        probe = torch.ones((16, 16))
        print(f"  CPU 自检    {float((probe @ probe)[0, 0]):.0f}（应为 16）")

    print(f"  架构可选    {', '.join(arch_names())}")
    print(f"  数据目录    {relative_to_project(args.data)}")
    if args.dataset == "food101":
        print(f"  Food-101    {describe_food101(args.data)}")
        if not food101_ready(args.data):
            print("               → 运行 `python food.py download` 下载（约 4.65 GiB）")
    else:
        root = Path(args.data)
        for split in ("train", "val", "test"):
            path = root / split
            classes = len([entry for entry in path.iterdir() if entry.is_dir()]) if path.is_dir() else 0
            print(f"  {split:<10}  {path}  类别 {classes}")

    runs_dir = DEFAULT_RUNS
    if runs_dir.is_dir():
        completed = sorted(entry.name for entry in runs_dir.iterdir() if (entry / "best.pt").is_file())
        print(f"  已有运行    {', '.join(completed) if completed else '（无）'}")
    return 0


# --------------------------------------------------------------------------- #
# download
# --------------------------------------------------------------------------- #
def cmd_download(args) -> int:
    from foodkit.download import ensure_food101

    ensure_food101(Path(args.data), threads=args.threads,
                   keep_archive=args.keep_archive, skip_md5=args.skip_md5)
    return 0


# --------------------------------------------------------------------------- #
# prepare
# --------------------------------------------------------------------------- #
def cmd_prepare(args) -> int:
    from foodkit.prepare import check_tree, prepare

    if args.check:
        return check_tree(Path(args.out), min_per_class=args.min_per_class,
                          warn_per_class=args.warn_per_class)
    if args.src is None:
        raise SystemExit("prepare 需要 --src（照片根目录）或 --check（检查既有目录树）")
    result = prepare(
        src=Path(args.src),
        out=Path(args.out),
        val_ratio=args.val_ratio,
        test_ratio=args.test_ratio,
        seed=args.seed,
        min_per_class=args.min_per_class,
        warn_per_class=args.warn_per_class,
        move=args.move,
        dry_run=args.dry_run,
        overwrite=args.overwrite,
    )
    for message in result.errors:
        print(f"[错误] {message}")
    for message in result.warnings:
        print(f"[警告] {message}")
    return 0 if not result.errors else 1


def cmd_cache(args) -> int:
    from foodkit.cache import build_cache, cache_root_for
    from foodkit.config import FOOD101_DIRNAME

    data = Path(args.data)
    source = data / FOOD101_DIRNAME if args.dataset == "food101" else data
    out = Path(args.out) if args.out else cache_root_for(data, source)
    build_cache(source, out, short_side=args.short_side, quality=args.quality,
                threads=args.threads, force=args.force, square=not args.no_square)
    relative = relative_to_project(out)
    print(f"缓存目录：{relative}")
    print(f"训练/测试时加参数：--image-cache {relative}")
    return 0


# --------------------------------------------------------------------------- #
# train
# --------------------------------------------------------------------------- #
def _resolve_gpu_aug(args, device) -> bool:
    """决定训练增强放在 CPU 还是 GPU 上做（GPU 增强需要正方形缓存图）。"""
    from foodkit.checkpoint import read_json

    if args.gpu_aug == "off":
        return False
    if args.gpu_aug in ("auto", "on") and args.image_cache is None:
        if args.gpu_aug == "on":
            raise SystemExit("--gpu-aug on 需要 --image-cache（先跑 `python food.py cache`）")
        return False
    if device.type != "cuda":
        return False
    marker_path = Path(args.image_cache) / ".cache-ok.json"
    if not marker_path.is_file():
        raise SystemExit(f"{args.image_cache} 里没有 .cache-ok.json，不是完整缓存；先跑 `python food.py cache`")
    marker = read_json(marker_path)
    if not marker.get("square"):
        raise SystemExit(
            "GPU 增强要求正方形缓存图。重建：\n"
            f"  python food.py cache --force --out {relative_to_project(Path(args.image_cache))}"
        )
    return True


def _build_datasets(args, device, resolution: int, gpu_aug: bool):
    from foodkit.data import build_folder_datasets, build_food101_datasets

    if args.dataset == "food101":
        if args.max_per_class is not None and args.resume:
            raise SystemExit("--max-per-class 只用于冒烟测试，不要与 --resume 一起用")
        return build_food101_datasets(
            Path(args.data), args.batch_size, args.workers, device, resolution,
            aug=args.aug, val_fraction=args.val_fraction,
            max_per_class=args.max_per_class, seed=args.seed, loader_mode=args.loader,
            image_cache=args.image_cache, gpu_aug=gpu_aug,
        )
    if args.max_per_class is not None:
        raise SystemExit("--max-per-class 只支持 --dataset food101")
    return build_folder_datasets(Path(args.data), args.batch_size, args.workers, device, resolution,
                                 aug=args.aug, loader_mode=args.loader, image_cache=args.image_cache,
                                 gpu_aug=gpu_aug)


def cmd_train(args) -> int:
    from foodkit.checkpoint import prepare_run_dir
    from foodkit.engine import fit, get_device
    from foodkit.model import build_model, resolution_of

    device = get_device(args.device)
    resolution = resolution_of(args.arch)
    gpu_aug = _resolve_gpu_aug(args, device)
    default_name = "food101" if args.dataset == "food101" else "my_food"
    run_dir = prepare_run_dir(Path(args.run) if args.run else DEFAULT_RUNS / default_name,
                              resume=args.resume, force=args.force)
    ensure_dir(run_dir)

    train_loader, val_loader, _, classes, summary = _build_datasets(args, device, resolution, gpu_aug)
    gpu_augment = None
    if gpu_aug:
        from foodkit.augment import GpuAugment

        gpu_augment = GpuAugment(
            resolution=resolution,
            jitter=0.0 if args.aug == "none" else (0.2 if args.aug == "light" else 0.3),
            enabled=args.aug != "none",
        )
    config = RunConfig(
        dataset=args.dataset,
        arch=args.arch,
        seed=args.seed,
        epochs=args.epochs,
        batch_size=args.batch_size,
        lr_backbone=args.lr_backbone,
        lr_head=args.lr_head,
        weight_decay=args.weight_decay,
        label_smoothing=args.label_smoothing,
        warmup_epochs=args.warmup_epochs,
        freeze_epochs=args.freeze_epochs,
        aug=args.aug,
        val_fraction=args.val_fraction,
        from_scratch=args.from_scratch,
        select=args.select,
        data=str(Path(args.data).resolve()),
    ).to_dict()

    print(f"数据：{json.dumps(summary, ensure_ascii=False)}")
    from foodkit.data import describe_loader, resolve_loader_mode

    print(f"载入：{describe_loader(resolve_loader_mode(args.loader, args.workers), args.workers)}")
    print(f"运行目录：{run_dir}")
    write_json_atomic(run_dir / "config.json", config)
    (run_dir / "command.txt").write_text(" ".join(sys.argv) + "\n", encoding="utf-8")

    pretrained = not (args.resume or args.from_scratch)
    model = build_model(args.arch, len(classes), pretrained=pretrained).to(device)
    fit(
        run_dir=run_dir,
        model=model,
        train_loader=train_loader,
        val_loader=val_loader,
        classes=classes,
        config=config,
        device=device,
        arch=args.arch,
        epochs=args.epochs,
        lr_backbone=args.lr_backbone,
        lr_head=args.lr_head,
        weight_decay=args.weight_decay,
        label_smoothing=args.label_smoothing,
        warmup_epochs=args.warmup_epochs,
        freeze_epochs=args.freeze_epochs,
        select=args.select,
        resume=args.resume,
        force=args.force,
        seed=args.seed,
        log_every=args.log_every,
        gpu_augment=gpu_augment,
    )
    print(f"完成。报告：python food.py report --run {relative_to_project(run_dir)}")
    return 0


# --------------------------------------------------------------------------- #
# test
# --------------------------------------------------------------------------- #
def cmd_test(args) -> int:
    from foodkit.data import build_eval_transform, open_folder_split
    from foodkit.engine import describe_device, get_device, run_test
    from foodkit.model import resolution_of
    from foodkit.report import write_report, write_test_artifacts

    if args.run is None:
        raise SystemExit("test 需要 --run（例如 runs/food101）")
    run_dir = Path(args.run)
    checkpoint = load_checkpoint(run_dir / "best.pt")
    saved = checkpoint.get("config", {})
    dataset_kind = args.dataset or saved.get("dataset", "food101")
    if saved.get("dataset") and args.dataset and args.dataset != saved["dataset"]:
        raise SystemExit(f"权重是用 --dataset {saved['dataset']} 训练的，不能用 {args.dataset} 测试")

    device = get_device(args.device)
    resolution = resolution_of(checkpoint["arch"])
    if dataset_kind == "food101":
        from foodkit.data import Food101Dataset

        images_root = Path(args.image_cache) / "images" if args.image_cache else None
        test_dataset = Food101Dataset(Path(args.data), "test", build_eval_transform(resolution),
                                      images_root=images_root)
    else:
        root = Path(args.image_cache) if args.image_cache else Path(args.data)
        test_dataset = open_folder_split(root, "test", build_eval_transform(resolution))

    print(f"设备 {describe_device(device)}｜测试 {len(test_dataset)} 张｜类别 {len(checkpoint['classes'])}")
    outcome = run_test(
        run_dir=run_dir,
        test_dataset=test_dataset,
        classes=checkpoint["classes"],
        device=device,
        batch_size=args.batch_size,
        workers=args.workers,
        tta=args.tta,
        target_precision=args.target_precision,
        loader_mode=args.loader,
    )
    metrics = write_test_artifacts(run_dir, outcome["metrics"], outcome["matrix"], checkpoint["classes"])
    print(json.dumps({key: value for key, value in metrics.items()
                      if key not in ("per_class", "trained_config")}, ensure_ascii=False, indent=2))
    worst = sorted(metrics["per_class"], key=lambda row: row["f1"])[:5]
    print("最差的 5 个类：")
    for row in worst:
        print(f"  {row['class']:<28} F1 {row['f1']:.3f}  精确率 {row['precision']:.3f}  召回率 {row['recall']:.3f}")
    report_path = write_report(run_dir)
    print(f"报告：{relative_to_project(report_path)}")
    return 0


# --------------------------------------------------------------------------- #
# predict
# --------------------------------------------------------------------------- #
def cmd_predict(args) -> int:
    from foodkit.data import build_eval_transform
    from foodkit.engine import get_device, load_model_for_run, predict_images
    from foodkit.model import resolution_of
    from foodkit.report import write_predictions_csv

    run_dir = Path(args.run)
    device = get_device(args.device)
    model, checkpoint = load_model_for_run(run_dir, device)
    classes = checkpoint["classes"]
    transform = build_eval_transform(resolution_of(checkpoint["arch"]))

    threshold = args.min_confidence
    if threshold is None:
        rejection_path = run_dir / "rejection.json"
        if rejection_path.is_file():
            threshold = float(read_json(rejection_path).get("threshold") or 0.0) or None
    threshold = None if threshold in (0, 0.0) else threshold

    target = Path(args.image)
    if target.is_dir():
        from foodkit.config import is_image_file

        paths = sorted(path for path in target.rglob("*") if path.is_file() and is_image_file(path))
        if not paths:
            raise SystemExit(f"{target} 下没有可识别的图片")
        results = predict_images(model, device, classes, transform, paths,
                                 topk=args.topk, threshold=threshold)
        output_path = Path(args.output) if args.output else run_dir / "predictions.csv"
        write_predictions_csv(output_path, results, args.topk)
        suspicious = sum(1 for result in results if result["below_threshold"])
        print(f"已识别 {len(results)} 张，其中 {suspicious} 张低于置信度阈值。结果：{relative_to_project(output_path)}")
        for result in results[:5]:
            top = result["top"][0]
            print(f"  {Path(result['path']).name:<28} → {top['class']} ({top['probability']:.2%})")
        return 0

    if not target.is_file():
        raise SystemExit(f"图片不存在：{target}")
    results = predict_images(model, device, classes, transform, [target], topk=args.topk, threshold=threshold)
    result = results[0]
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    print(f"{target}")
    for rank, item in enumerate(result["top"], start=1):
        print(f"  {rank}. {item['class']}\t{item['probability']:.2%}")
    if threshold is not None:
        if result["below_threshold"]:
            print(f"  ⚠ 最高置信度低于阈值 {threshold:.4f}：可能是未收录的菜品，建议手动确认。")
        else:
            print(f"  （置信度阈值 {threshold:.4f}）")
    return 0


# --------------------------------------------------------------------------- #
# ingest：一张照片 → 食材候选 + 类别 + 开集判断
# --------------------------------------------------------------------------- #
def cmd_ingest_dinov2(args) -> int:
    from foodkit import mapping
    from foodkit.dinov2_head import predict
    from foodkit.engine import get_device

    device = get_device(args.device)
    backend = getattr(args, "backend", "dinov2_mlp")
    default_run = {
        "dinov2_unknown": "ing_dinov2_unknown",
        "dinov2_hybrid": "ing_dinov2_hybrid",
    }.get(backend, "ing_dinov2_mlp")
    run_dir = Path(args.dinov2_run) if args.dinov2_run else DEFAULT_RUNS / default_run
    weight = run_dir / "best.pt"
    if not weight.is_file():
        raise SystemExit(f"缺少 {weight}；先运行 tools/train_dinov2_head.py 或 tools/train_dinov2_unknown.py")
    image_path = Path(args.image)
    state, selected, _, unknown_probability = predict(image_path, run_dir, device,
                                                      threshold=args.threshold, topk=args.topk)
    threshold = float(state.get("threshold", 0.5)) if args.threshold is None else float(args.threshold)
    described = mapping.describe(selected)
    if unknown_probability is not None:
        unknown_threshold = float(state.get("unknown_threshold", 0.5))
        known_score = 1.0 - unknown_probability
        open_set = {
            "available": True,
            "score_name": "unknown_head",
            "score": round(known_score, 4),
            "threshold": round(unknown_threshold, 4),
            "unknown": bool(known_score < unknown_threshold),
            "unknown_detection_rate": round(float(state.get("unknown_detection_rate", float("nan"))), 4),
        }
        known_count = int(state.get("known_count") or (
            len(state["class_names"]) - (1 if len(state["class_names"]) > 103 else 0)))
    else:
        open_set = {"available": False, "reason": "当前 checkpoint 没有未收录头"}
        known_count = int(state.get("known_count") or len(state["class_names"]))
    result = {
        "image": str(image_path),
        "model": str(run_dir),
        "backend": backend,
        "input_size": int(state.get("input_size", 336)),
        "confidence_threshold": threshold,
        "ingredients": described["items"],
        "by_category": described["by_category"],
        "categories": described["categories"],
        "coverage_8": described["coverage"],
        "missing_8": described["missing_coverage"],
        "open_set": open_set,
        "caveat": ("dinov2_unknown 含未收录头；食材仍是 103 类闭集候选，必须人工确认。"
                   if open_set.get("available")
                   else "dinov2_mlp 是 103 类闭集候选，没有未收录头；必须人工确认。"),
    }
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0

    print(f"图片：{image_path}")
    suffix = " + 未收录" if open_set.get("available") else ""
    print(f"模型：{run_dir}（DINOv2 冻结特征 + MLP，{result['input_size']}px，"
          f"{known_count} 类{suffix}）｜置信度阈值 {threshold:.2f}")
    if described["items"]:
        print(f"识别到 {len(described['items'])} 样：")
        for category, items in described["by_category"].items():
            line = "、".join(f"{item['name']} {item['confidence']:.2f}" for item in items)
            print(f"  {category:<5} {line}")
    else:
        print("  没有达到阈值的食材（可能整张图都不在已知类别里）")
    covered = described["coverage"]
    print(f"8 类覆盖：{len(covered)}/8（{'、'.join(covered) if covered else '无'}）")
    if open_set.get("available"):
        if open_set["unknown"]:
            print(f"⚠ 开集判断：判为**未收录菜品**（unknown_head 已知分 {open_set['score']:.3f} "
                  f"< 阈值 {open_set['threshold']:.3f}）。建议手动录入。")
        else:
            print(f"开集判断：已知菜品（unknown_head 已知分 {open_set['score']:.3f}）"
                  f"；未知检出率 {open_set['unknown_detection_rate']:.0%}，别把它当保险")
    else:
        print("开集判断：当前 checkpoint 没有未收录头，只输出已知类候选。")
    print("提醒：结果只是候选，请人工确认后再记录。")
    return 0


def cmd_ingest(args) -> int:
    if getattr(args, "backend", "b0") in ("dinov2_mlp", "dinov2_unknown", "dinov2_hybrid"):
        return cmd_ingest_dinov2(args)
    import numpy as np
    import torch

    from foodkit import mapping
    from foodkit.abstain import image_scores
    from foodkit.checkpoint import read_json
    from foodkit.data import load_image
    from foodkit.engine import get_device
    from foodkit.multilabel import build_model, build_transforms, load_class_ids, load_class_names

    device = get_device(args.device)
    run_dir = Path(args.ingredient_run)
    weight = run_dir / "best.pt"
    if not weight.is_file():
        raise SystemExit(f"缺少 {weight}；先训练拆食材模型（tools/train_ingredients.py）")
    try:
        state = torch.load(weight, map_location="cpu", weights_only=True)
    except Exception:  # noqa: BLE001 - 老权重里含 Path 对象
        state = torch.load(weight, map_location="cpu", weights_only=False)
    saved = state.get("config", {}) if isinstance(state.get("config"), dict) else {}
    size = int(saved.get("size") or 320)

    known_ids = load_class_ids(Path(args.data))
    saved_ids = state.get("class_ids") or known_ids
    has_unknown_head = len(saved_ids) > len(known_ids)
    class_ids = saved_ids
    id_to_name = load_class_names(Path(args.data), include_unknown=has_unknown_head)
    class_names = [id_to_name.get(class_id, str(class_id)) for class_id in class_ids]

    model = build_model(len(class_ids), pretrained=False).to(device)
    model.load_state_dict(state["model"])
    model.eval()
    _, transform = build_transforms(size)

    image_path = Path(args.image)
    if not image_path.is_file():
        raise SystemExit(f"图片不存在：{image_path}")
    tensor = transform(load_image(image_path)).unsqueeze(0).to(device)
    with torch.inference_mode(), torch.autocast(device_type=device.type, dtype=torch.float16,
                                                enabled=device.type == "cuda"):
        logits = model(tensor).float().cpu().numpy()

    threshold = args.threshold
    if threshold is None:
        metrics_file = run_dir / "metrics.json"
        threshold = float(read_json(metrics_file).get("threshold", 0.6)) if metrics_file.is_file() else 0.6

    probabilities = (1.0 / (1.0 + np.exp(-logits.astype("float64"))))[0]
    known_probabilities = probabilities[: len(known_ids)]  # 第 104 列是"未收录"，不算食材
    order = np.argsort(-known_probabilities)
    selected = [(class_names[index], float(known_probabilities[index]))
                for index in order[: args.topk] if known_probabilities[index] >= threshold]
    described = mapping.describe(selected)

    unknown_info = None
    abstain_file = run_dir / "abstain.json"
    if abstain_file.is_file():
        payload = read_json(abstain_file)
        score_name = payload.get("recommended_score", "max_prob")
        entry = payload["scores"].get(score_name)
        if entry:
            scores = image_scores(logits[:, : len(known_ids)])
            if score_name == "unknown_head" and has_unknown_head:
                probability = 1.0 / (1.0 + np.exp(-float(logits[0][len(known_ids)])))
                score = 1.0 - probability
            elif score_name in scores:
                score = float(scores[score_name][0])
            else:
                score = float("nan")
            unknown_info = {
                "score_name": score_name,
                "score": round(score, 4),
                "threshold": round(float(entry["threshold"]), 4),
                "unknown": bool(score < float(entry["threshold"])),
                "unknown_detection_rate": round(float(entry["unknown_detection_rate"]), 4),
            }

    result = {
        "image": str(image_path),
        "model": str(run_dir),
        "input_size": size,
        "confidence_threshold": threshold,
        "ingredients": described["items"],
        "by_category": described["by_category"],
        "categories": described["categories"],
        "coverage_8": described["coverage"],
        "missing_8": described["missing_coverage"],
        "open_set": unknown_info,
        "caveat": "结果一律是候选：单图平均 3.6 样、完全命中率约 10%，必须人工确认后再落库。",
    }
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0

    print(f"图片：{image_path}")
    print(f"模型：{run_dir}（{size}px，{len(class_ids)} 类）｜置信度阈值 {threshold:.2f}")
    if described["items"]:
        print(f"识别到 {len(described['items'])} 样：")
        for category, items in described["by_category"].items():
            line = "、".join(f"{item['name']} {item['confidence']:.2f}" for item in items)
            print(f"  {category:<5} {line}")
    else:
        print("  没有达到阈值的食材（可能整张图都不在已知类别里）")
    covered = described["coverage"]
    print(f"8 类覆盖：{len(covered)}/8（{'、'.join(covered) if covered else '无'}）")
    if unknown_info:
        if unknown_info["unknown"]:
            print(f"⚠ 开集判断：判为**未收录菜品**（{unknown_info['score_name']} "
                  f"{unknown_info['score']:.3f} < 阈值 {unknown_info['threshold']:.3f}）。建议手动录入。")
        else:
            print(f"开集判断：已知菜品（{unknown_info['score_name']} {unknown_info['score']:.3f}）"
                  f"；注意未知检出率只有 {unknown_info['unknown_detection_rate']:.0%}，别把它当保险")
    print("提醒：结果只是候选，请人工确认后再记录。")
    return 0


# --------------------------------------------------------------------------- #
# report
# --------------------------------------------------------------------------- #
def cmd_report(args) -> int:
    from foodkit.report import write_report

    path = write_report(Path(args.run), notes=args.note or ())
    print(f"报告已生成：{relative_to_project(path)}")
    return 0


# --------------------------------------------------------------------------- #
# 参数
# --------------------------------------------------------------------------- #
def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="food.py",
        description="独立食物识别模型：训练 / 评估 / 推理（EfficientNet-B0 起步）",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("--version", action="version", version=f"food-trainning {__version__}")
    subparsers = parser.add_subparsers(dest="command", required=True)

    def add_common(sub, data=True, run=True, device=True, loaders=True):
        if data:
            sub.add_argument("--data", type=Path, default=DEFAULT_DATA, help="数据根目录")
        if run:
            sub.add_argument("--run", type=Path, default=None, help="运行目录（产物落这里）")
        if device:
            sub.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
        if loaders:
            sub.add_argument("--batch-size", type=int, default=DEFAULT_BATCH_SIZE)
            sub.add_argument("--workers", type=int, default=DEFAULT_WORKERS)

    check = subparsers.add_parser("check", help="检查环境、数据与已有运行")
    check.add_argument("--data", type=Path, default=DEFAULT_DATA)
    check.add_argument("--dataset", choices=["food101", "folder"], default="food101")
    check.set_defaults(action=cmd_check)

    download = subparsers.add_parser("download", help="下载并解压 Food-101（分段并发 + 续传）")
    download.add_argument("--data", type=Path, default=DEFAULT_DATA)
    download.add_argument("--threads", type=int, default=16)
    download.add_argument("--keep-archive", action="store_true", help="保留 4.65 GiB 压缩包")
    download.add_argument("--skip-md5", action="store_true")
    download.set_defaults(action=cmd_download)

    cache = subparsers.add_parser("cache", help="建立图像预缩放缓存（显著提速数据载入）")
    cache.add_argument("--data", type=Path, default=DEFAULT_DATA)
    cache.add_argument("--dataset", choices=["food101", "folder"], default="food101")
    cache.add_argument("--out", type=Path, default=None, help="缓存目录，默认 data/cache-256-<源目录名>")
    cache.add_argument("--short-side", type=int, default=256)
    cache.add_argument("--quality", type=int, default=88)
    cache.add_argument("--threads", type=int, default=8)
    cache.add_argument("--no-square", action="store_true",
                       help="不裁成正方形（默认裁正方形，才能配合 GPU 增强整批处理）")
    cache.add_argument("--force", action="store_true")
    cache.set_defaults(action=cmd_cache)

    prepare = subparsers.add_parser("prepare", help="自建菜品目录：去重 / 按场次切分 / 体检")
    prepare.add_argument("--src", type=Path, help="照片根目录（一层子目录 = 一个菜名）")
    prepare.add_argument("--out", type=Path, default=DEFAULT_DATA / "my_food", help="输出目录")
    prepare.add_argument("--val-ratio", type=float, default=0.15)
    prepare.add_argument("--test-ratio", type=float, default=0.15)
    prepare.add_argument("--seed", type=int, default=DEFAULT_SEED)
    prepare.add_argument("--min-per-class", type=int, default=8, help="低于该张数直接报错")
    prepare.add_argument("--warn-per-class", type=int, default=20, help="低于该张数给警告")
    prepare.add_argument("--move", action="store_true", help="移动而非复制原图")
    prepare.add_argument("--dry-run", action="store_true", help="只出报告，不写图片")
    prepare.add_argument("--overwrite", action="store_true")
    prepare.add_argument("--check", action="store_true", help="检查既有 --out 目录树")
    prepare.set_defaults(action=cmd_prepare)

    train = subparsers.add_parser("train", help="训练模型")
    add_common(train)
    train.add_argument("--dataset", choices=["food101", "folder"], default="food101")
    from foodkit.model import arch_names

    train.add_argument("--arch", choices=arch_names(), default="efficientnet_b0")
    train.add_argument("--epochs", type=int, default=DEFAULT_EPOCHS)
    train.add_argument("--lr-backbone", type=float, default=DEFAULT_LR_BACKBONE)
    train.add_argument("--lr-head", type=float, default=DEFAULT_LR_HEAD)
    train.add_argument("--weight-decay", type=float, default=DEFAULT_WEIGHT_DECAY)
    train.add_argument("--label-smoothing", type=float, default=DEFAULT_LABEL_SMOOTHING)
    train.add_argument("--warmup-epochs", type=int, default=DEFAULT_WARMUP_EPOCHS)
    train.add_argument("--freeze-epochs", type=int, default=0,
                       help="前 N 轮只训练分类头（小数据集建议 1–2）")
    train.add_argument("--aug", choices=["none", "light", "strong"], default="light")
    train.add_argument("--val-fraction", type=float, default=DEFAULT_VAL_FRACTION,
                       help="仅 Food-101：从官方 train 里留出多少做验证集")
    train.add_argument("--max-per-class", type=int, help="仅 Food-101：每类最多取多少张（冒烟用）")
    train.add_argument("--from-scratch", action="store_true", help="不用 ImageNet 预训练权重")
    train.add_argument("--select", choices=["macro_f1", "top1"], default="macro_f1")
    train.add_argument("--seed", type=int, default=DEFAULT_SEED)
    train.add_argument("--loader", choices=["auto", "threads", "process"], default="auto",
                       help="数据载入方式；auto 会探测进程 worker 是否可用，不可用则用线程预取")
    train.add_argument("--image-cache", type=Path, default=None,
                       help="预缩放缓存目录（先跑 `food.py cache`），能显著提速数据载入")
    train.add_argument("--gpu-aug", choices=["auto", "on", "off"], default="auto",
                       help="增强在 GPU 上做（需要正方形缓存图）；auto=有缓存且用 CUDA 时自动开启")
    train.add_argument("--resume", action="store_true")
    train.add_argument("--force", action="store_true", help="允许覆盖已有 run 目录")
    train.add_argument("--log-every", type=int, default=100)
    train.set_defaults(action=cmd_train)

    test = subparsers.add_parser("test", help="在独立测试集上评估")
    add_common(test)
    test.add_argument("--dataset", choices=["food101", "folder"], default=None,
                      help="默认跟随权重里记录的训练数据集")
    test.add_argument("--tta", choices=["flip", "none"], default="flip")
    test.add_argument("--loader", choices=["auto", "threads", "process"], default="auto")
    test.add_argument("--image-cache", type=Path, default=None)
    test.add_argument("--target-precision", type=float, default=DEFAULT_TARGET_PRECISION,
                      help="拒识阈值的目标精度（仅同分布校准）")
    test.set_defaults(action=cmd_test, batch_size=128)

    predict = subparsers.add_parser("predict", help="预测单张图片或整个目录")
    predict.add_argument("--run", type=Path, required=True)
    predict.add_argument("image", type=Path)
    predict.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    predict.add_argument("--topk", type=int, default=3)
    predict.add_argument("--min-confidence", type=float, default=None,
                         help="低于该置信度提示可疑；默认读取 rejection.json")
    predict.add_argument("--output", type=Path, help="目录模式下的 CSV 输出路径")
    predict.add_argument("--json", action="store_true")
    predict.set_defaults(action=cmd_predict)

    report = subparsers.add_parser("report", help="重新生成 report.md 与曲线图")
    report.add_argument("--run", type=Path, required=True)
    report.add_argument("--note", action="append", help="追加一条说明（可重复）")
    report.set_defaults(action=cmd_report)

    ingest = subparsers.add_parser("ingest", help="一张照片 → 食材候选 + 类别覆盖 + 开集判断")
    ingest.add_argument("image", type=Path)
    ingest.add_argument("--ingredient-run", type=Path, default=DEFAULT_RUNS / "ing_unknown",
                        help="b0 backend 的模型目录（默认带「未收录」头）")
    ingest.add_argument("--backend", choices=["b0", "dinov2_mlp", "dinov2_unknown", "dinov2_hybrid"],
                        default="b0",
                        help="b0=EfficientNet-B0 多标签；dinov2_mlp=DINOv2+MLP（103 类）；"
                             "dinov2_unknown=DINOv2+MLP（103 类 + 未收录）；"
                             "dinov2_hybrid=103 类食材头 + 独立未收录头（推荐）")
    ingest.add_argument("--dinov2-run", type=Path, default=None,
                        help="DINOv2 checkpoint 目录；默认 dinov2_mlp=runs/ing_dinov2_mlp、"
                             "dinov2_unknown=runs/ing_dinov2_unknown、"
                             "dinov2_hybrid=runs/ing_dinov2_hybrid")
    ingest.add_argument("--data", type=Path, default=DEFAULT_DATA / "foodseg103")
    ingest.add_argument("--threshold", type=float, default=None,
                        help="默认取 runs/<run>/metrics.json 里验证集选出的阈值")
    ingest.add_argument("--topk", type=int, default=8)
    ingest.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    ingest.add_argument("--json", action="store_true")
    ingest.set_defaults(action=cmd_ingest)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    started = time.monotonic()
    code = args.action(args)
    print(f"（耗时 {time.monotonic() - started:.1f} 秒）")
    return code


if __name__ == "__main__":
    raise SystemExit(main())