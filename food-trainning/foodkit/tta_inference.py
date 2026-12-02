"""TTA + local-category mask for the global food head.

推理侧组合：
- 原图 / 水平翻转 / 中心 80% / 中心 80% 翻转，概率平均；
- 用 6 类局部粗头的 top2 支撑度压低不在场的类别；
- 保留原模型对肉类的确认规则（来自 confirm_meat=True 的 baseline）；
- 最后仍可叠加原来的 4 目标局部头。
"""

from __future__ import annotations

from PIL import Image, ImageOps

import numpy as np

from .coarse_ingredients import CoarseIngredients, coarse_of_class
from .dinov2_head import allowed_meat_candidates
from .localized_ingredients import LocalizedIngredients, ingredient_views, merge_localized


def center_crop(image: Image.Image, ratio: float = 0.8) -> Image.Image:
    width, height = image.size
    left = round(width * (1 - ratio) / 2)
    top = round(height * (1 - ratio) / 2)
    return image.crop((left, top, width - left, height - top))


def average_global(predictor, image: Image.Image):
    variants = [image, ImageOps.mirror(image), center_crop(image), ImageOps.mirror(center_crop(image))]
    batch = predictor.predict_batch(variants, confirm_meat=True)
    probabilities = np.mean(batch["probabilities"], axis=0)
    unknowns = batch["unknown"]
    return (batch["state"], probabilities,
            (float(np.mean(unknowns)) if unknowns is not None else None), batch)


def coarse_support(coarse: CoarseIngredients | None, image: Image.Image,
                   views: list[tuple[int, int, int, int]] | None = None,
                   features=None) -> np.ndarray | None:
    if coarse is None:
        return None
    views = ingredient_views(image) if views is None else views
    top1, top2 = coarse.peaks(image, views, features=features)
    return top2.cpu().numpy()


def mask_by_support(probabilities: np.ndarray, source_classes: list[str],
                    support: np.ndarray | None, threshold: float = 0.9) -> np.ndarray:
    if support is None:
        return probabilities
    masked = probabilities.copy()
    for index, name in enumerate(source_classes):
        category = coarse_of_class(name)
        if category != 0 and float(support[category]) < threshold:
            masked[index] = 0.0
    return masked


def select(probabilities: np.ndarray, state: dict, source_classes: list[str]):
    threshold = float(state.get("threshold", 0.7))
    order = np.argsort(-probabilities)[:8]
    return [(source_classes[index].strip(), float(probabilities[index]))
            for index in order if probabilities[index] >= threshold]


def tta_recognize(predictor, coarse: CoarseIngredients | None, image: Image.Image,
                  localized: LocalizedIngredients | None = None):
    state, probabilities, unknown_probability, batch = average_global(predictor, image)
    unknown = (unknown_probability is not None
               and 1 - unknown_probability < float(state.get("unknown_threshold", 0.5)))
    if unknown:
        # The hybrid unknown head detects "outside the 103 FoodSeg103 classes", not "not food".
        # A mixed dish with three strong known ingredients should still be shown as low confidence.
        order = np.argsort(-probabilities)[:3]
        if (len(order) < 3 or probabilities[order[0]] < 0.90
                or probabilities[order[2]] < 0.90):
            return [], True

    views = features = None
    if coarse is not None or localized is not None:
        views = ingredient_views(image)
        owner = coarse if coarse is not None else localized
        features = owner.patch_feature_map(image, views)
    support = coarse_support(coarse, image, views, features)
    probabilities = mask_by_support(probabilities, state["source_classes"], support)
    selected = select(probabilities, state, state["source_classes"])

    # The veto is computed from the same hybrid forward pass used by TTA, not a second baseline call.
    veto_state = batch.get("veto_state") or state
    veto_probabilities = batch.get("veto_probabilities")
    if veto_probabilities is None:
        veto_probabilities = batch["probabilities"]
    meat_evidence = batch.get("meat_evidence")
    allowed_meat = allowed_meat_candidates(
        veto_probabilities[0], veto_state, None if meat_evidence is None else meat_evidence[0])
    selected = [(name, score) for name, score in selected
                if coarse_of_class(name) != 1 or name in allowed_meat]

    if unknown and not (len(selected) >= 3 and selected[0][1] >= 0.90
                        and selected[2][1] >= 0.90):
        return [], True

    if localized is not None:
        whole_scores = {name.strip().lower(): float(score)
                        for name, score in zip(state["source_classes"], probabilities)}
        selected = merge_localized(
            selected,
            localized.predict(image, predictor, views=views, features=features),
            whole_scores)
    return selected, unknown