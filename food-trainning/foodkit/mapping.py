"""把 FoodSeg103 的英文类名映射成「中文名 + 两仪的 FoodCategory」。

为什么要这一步：模型输出的是 `tomato`、`shiitake` 这种英文类名，而现有项目的
`FoodCategory`（谷薯类/蔬菜类/水果类/蛋类/奶类/肉类/豆类/坚果类/油脂类/其他）才是
饮食记录"8 类覆盖"那套口径的数据基础。没有这张表，模型认对了也接不进业务。

不 import UI/、不读 UI/ 的源码：类别取值在这里按同名常量复刻一份，故意保持"可一眼比对"。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Iterable

# 与 UI/src/types/domain.ts 的 FoodCategory 逐字一致（顺序也一致，便于核对）
FOOD_CATEGORIES: tuple[str, ...] = (
    "谷薯类", "蔬菜类", "水果类", "蛋类", "奶类",
    "肉类", "豆类", "坚果类", "油脂类", "其他",
)

# 饮食页「8 类覆盖」用的那 8 个（与 UI 里 FOOD_CATEGORIES.slice(0, 8) 同口径）
COVERAGE_CATEGORIES: tuple[str, ...] = FOOD_CATEGORIES[:8]

# FoodSeg103 英文类名 → (中文名, FoodCategory)
CLASS_MAP: dict[str, tuple[str, str]] = {
    # —— 谷薯类 ——
    "french fries": ("薯条", "谷薯类"),
    "biscuit": ("饼干", "谷薯类"),
    "popcorn": ("爆米花", "谷薯类"),
    "bread": ("面包", "谷薯类"),
    "corn": ("玉米", "谷薯类"),
    "hanamaki baozi": ("花卷包子", "谷薯类"),
    "wonton dumplings": ("馄饨饺子", "谷薯类"),
    "pasta": ("意面", "谷薯类"),
    "noodles": ("面条", "谷薯类"),
    "rice": ("米饭", "谷薯类"),
    "pie": ("派", "谷薯类"),
    "potato": ("土豆", "谷薯类"),
    # —— 蔬菜类 ——
    "eggplant": ("茄子", "蔬菜类"),
    "garlic": ("大蒜", "蔬菜类"),
    "cauliflower": ("花椰菜", "蔬菜类"),
    "tomato": ("番茄", "蔬菜类"),
    "kelp": ("海带", "蔬菜类"),
    "seaweed": ("紫菜", "蔬菜类"),
    "spring onion": ("小葱", "蔬菜类"),
    "rape": ("油菜", "蔬菜类"),
    "leafy greens": ("绿叶菜", "蔬菜类"),
    "ginger": ("姜", "蔬菜类"),
    "okra": ("秋葵", "蔬菜类"),
    "lettuce": ("生菜", "蔬菜类"),
    "pumpkin": ("南瓜", "蔬菜类"),
    "cucumber": ("黄瓜", "蔬菜类"),
    "white radish": ("白萝卜", "蔬菜类"),
    "carrot": ("胡萝卜", "蔬菜类"),
    "asparagus": ("芦笋", "蔬菜类"),
    "bamboo shoots": ("竹笋", "蔬菜类"),
    "broccoli": ("西兰花", "蔬菜类"),
    "celery stick": ("芹菜", "蔬菜类"),
    "cilantro mint": ("香菜薄荷", "蔬菜类"),
    "snow peas": ("荷兰豆", "蔬菜类"),
    "cabbage": ("卷心菜", "蔬菜类"),
    "bean sprouts": ("豆芽", "蔬菜类"),
    "onion": ("洋葱", "蔬菜类"),
    "pepper": ("辣椒", "蔬菜类"),
    "green beans": ("青豆", "蔬菜类"),
    "french beans": ("四季豆", "蔬菜类"),
    "king oyster mushroom": ("杏鲍菇", "蔬菜类"),
    "shiitake": ("香菇", "蔬菜类"),
    "enoki mushroom": ("金针菇", "蔬菜类"),
    "oyster mushroom": ("平菇", "蔬菜类"),
    "white button mushroom": ("白蘑菇", "蔬菜类"),
    # —— 水果类 ——
    "apple": ("苹果", "水果类"),
    "date": ("枣", "水果类"),
    "apricot": ("杏", "水果类"),
    "avocado": ("牛油果", "水果类"),
    "banana": ("香蕉", "水果类"),
    "strawberry": ("草莓", "水果类"),
    "cherry": ("樱桃", "水果类"),
    "blueberry": ("蓝莓", "水果类"),
    "raspberry": ("树莓", "水果类"),
    "mango": ("芒果", "水果类"),
    "peach": ("桃", "水果类"),
    "lemon": ("柠檬", "水果类"),
    "pear": ("梨", "水果类"),
    "fig": ("无花果", "水果类"),
    "pineapple": ("菠萝", "水果类"),
    "grape": ("葡萄", "水果类"),
    "kiwi": ("猕猴桃", "水果类"),
    "melon": ("甜瓜", "水果类"),
    "orange": ("橙子", "水果类"),
    "watermelon": ("西瓜", "水果类"),
    "dried cranberries": ("蔓越莓干", "水果类"),
    # —— 蛋类 ——
    "egg": ("鸡蛋", "蛋类"),
    # —— 奶类 ——
    "ice cream": ("冰淇淋", "奶类"),
    "cheese butter": ("奶酪黄油", "奶类"),
    "milkshake": ("奶昔", "奶类"),
    "milk": ("牛奶", "奶类"),
    # —— 肉类（含水产：业务侧只有 10 类，水产并入肉类）——
    "steak": ("牛排", "肉类"),
    "pork": ("猪肉", "肉类"),
    "chicken duck": ("鸡鸭肉", "肉类"),
    "sausage": ("香肠", "肉类"),
    "fried meat": ("炸肉", "肉类"),
    "lamb": ("羊肉", "肉类"),
    "crab": ("蟹", "肉类"),
    "fish": ("鱼", "肉类"),
    "shellfish": ("贝类", "肉类"),
    "shrimp": ("虾", "肉类"),
    # —— 豆类 ——
    "tofu": ("豆腐", "豆类"),
    "soy": ("大豆", "豆类"),
    "red beans": ("红豆", "豆类"),
    # —— 坚果类 ——
    "almond": ("杏仁", "坚果类"),
    "cashew": ("腰果", "坚果类"),
    "walnut": ("核桃", "坚果类"),
    "peanut": ("花生", "坚果类"),
    # —— 油脂类 ——
    "olives": ("橄榄", "油脂类"),
    # —— 其他 ——
    "candy": ("糖果", "其他"),
    "egg tart": ("蛋挞", "其他"),
    "chocolate": ("巧克力", "其他"),
    "pudding": ("布丁", "其他"),
    "cake": ("蛋糕", "其他"),
    "wine": ("葡萄酒", "其他"),
    "coffee": ("咖啡", "其他"),
    "juice": ("果汁", "其他"),
    "tea": ("茶", "其他"),
    "hamburg": ("汉堡", "其他"),
    "pizza": ("披萨", "其他"),
    "salad": ("沙拉", "其他"),
    "soup": ("汤", "其他"),
    "sauce": ("酱料", "其他"),
    "other ingredients": ("其他食材", "其他"),
}

# 数据集里的类名大小写不统一（如 `French beans`），统一用小写索引查
_INDEX: dict[str, tuple[str, str]] = {name.lower(): value for name, value in CLASS_MAP.items()}


def load_segmentation_classes(data_dir: Path) -> list[str]:
    """FoodSeg103 的 103 个类名（去掉 background），按类别 id 升序。"""
    meta = json.loads((Path(data_dir) / "meta.json").read_text(encoding="utf-8"))
    return [meta["id2label"][str(class_id)].strip()
            for class_id in sorted(int(key) for key in meta["id2label"] if int(key) != 0)]


def coverage_report(data_dir: Path) -> dict:
    classes = load_segmentation_classes(data_dir)
    missing = [name for name in classes if name.strip().lower() not in _INDEX]
    per_category: dict[str, list[str]] = {category: [] for category in FOOD_CATEGORIES}
    for name in classes:
        entry = _INDEX.get(name.strip().lower())
        if entry:
            per_category[entry[1]].append(entry[0])
    return {
        "classes": len(classes),
        "mapped": len(classes) - len(missing),
        "missing": missing,
        "per_category": {key: value for key, value in per_category.items()},
    }


def zh_name(name: str) -> str:
    return _INDEX.get(name.strip().lower(), (name, "其他"))[0]


def category_of(name: str) -> str:
    return _INDEX.get(name.strip().lower(), (name, "其他"))[1]


def describe(items: Iterable[tuple[str, float]]) -> dict:
    """把 [(英文类名, 置信度)] 聚成业务能直接用的结构。"""
    grouped: dict[str, list[dict]] = {category: [] for category in FOOD_CATEGORIES}
    for name, score in items:
        chinese, category = _INDEX.get(name.strip().lower(), (name, "其他"))
        grouped[category].append({"name": chinese, "source_class": name, "confidence": round(float(score), 4)})
    present = [category for category in FOOD_CATEGORIES if grouped[category]]
    return {
        "items": [{"name": zh_name(name), "source_class": name, "category": category_of(name),
                   "confidence": round(float(score), 4)} for name, score in items],
        "by_category": {key: value for key, value in grouped.items() if value},
        "categories": present,
        "coverage": [category for category in COVERAGE_CATEGORIES if category in present],
        "missing_coverage": [category for category in COVERAGE_CATEGORIES if category not in present],
    }
