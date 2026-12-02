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
from .localized_ingredients import LocalizedIngredients, ingredient_views, merge_localized


def center_crop(image: Image.Image, ratio: float = 0.8) -> Image.Image:
    width, height = image.size
    left = round(width * (1 - ratio) / 2)
    top = round(height * (1 - ratio) / 2)
    return image.crop((left, top, width - left, height - top))


def average_global(predictor, image: Image.Image):
    variants = [image, ImageOps.mirror(image), center_crop(image), ImageOps.mirror(center_crop(image))]
    probabilities = []
    unknowns = []
    state = None
    for variant in variants:
        current_state, _, values, unknown = predictor.predict(variant, confirm_meat=False)
        state = current_state
        probabilities.append(values)
        if unknown is not None:
            unknowns.append(float(unknown))
    return state, np.mean(probabilities, axis=0), (float(np.mean(unknowns)) if unknowns else None)


def coarse_support(coarse: CoarseIngredients | None, image: Image.Image) -> np.ndarray | None:
    if coarse is None:
        return None
    top1, top2 = coarse.peaks(image, ingredient_views(image))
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
    state, probabilities, unknown_probability = average_global(predictor, image)
    unknown = (unknown_probability is not None
               and 1 - unknown_probability < float(state.get("unknown_threshold", 0.5)))
    if unknown:
        return [], True

    support = coarse_support(coarse, image)
    probabilities = mask_by_support(probabilities, state["source_classes"], support)
    selected = select(probabilities, state, state["source_classes"])

    # Keep the original meat-confirmation veto from the non-TTA path.
    _, baseline_selected, _, _ = predictor.predict(image, confirm_meat=True)
    allowed_meat = {name.strip() for name, _ in baseline_selected if coarse_of_class(name) == 1}
    selected = [(name, score) for name, score in selected
                if coarse_of_class(name) != 1 or name in allowed_meat]

    if localized is not None:
        whole_scores = {name.strip().lower(): float(score)
                        for name, score in zip(state["source_classes"], probabilities)}
        selected = merge_localized(selected, localized.predict(image, predictor), whole_scores)
    return selected, False