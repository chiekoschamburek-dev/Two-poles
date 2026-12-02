"""Build a unified real-domain annotation set from cafeteria + web supplements."""

from __future__ import annotations

import argparse
import csv
import json
import re
import zlib
from collections import defaultdict
from pathlib import Path

from foodkit.coarse_ingredients import COARSE_INDEX, coarse_of_class
from foodkit.mapping import CLASS_MAP

DRINK_ZH = frozenset({"牛奶", "奶昔", "葡萄酒", "咖啡", "果汁", "茶"})
ZH_TO_CATEGORY = {chinese: category for chinese, category in CLASS_MAP.values()}
CATEGORY_TO_COARSE = {
    "肉类": COARSE_INDEX["meat"],
    "蔬菜类": COARSE_INDEX["vegetable"],
    "谷薯类": COARSE_INDEX["staple"],
    "水果类": COARSE_INDEX["fruit"],
}


def split_terms(value: str) -> list[str]:
    return [term for term in re.split(r"[、,，;；\s]+", value or "") if term]


def coarse_for_term(term: str) -> int:
    normalized = term.strip()
    if normalized in DRINK_ZH:
        return COARSE_INDEX["drink"]
    return CATEGORY_TO_COARSE.get(ZH_TO_CATEGORY.get(normalized), COARSE_INDEX["other"])


def split_categories(value: str) -> list[int]:
    return [COARSE_INDEX[item.strip()] for item in re.split(r"[;,，；\s]+", value or "")
            if item.strip() in COARSE_INDEX]


def load_json_labels(path: Path) -> dict[str, dict]:
    if not path.is_file():
        return {}
    rows = json.loads(path.read_text(encoding="utf-8"))
    return {row["file"]: row for row in rows}


def gold_terms(path: Path) -> dict[str, tuple[list[str], str]]:
    result = {}
    if not path.is_file():
        return result
    with path.open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            if row["reviewed"].strip().upper() != "Y":
                continue
            override = row["human_has_food"].strip().upper()
            vlm_has = row["vlm_has_food"].strip().lower() == "true"
            human = split_terms(row["human_ingredients"])
            extra = split_terms(row["human_extra"])
            has_food = override == "Y" or (override != "N" and (vlm_has or bool(human or extra)))
            if not has_food:
                continue
            terms = human or (split_terms(row["vlm_ingredients"]) if vlm_has else [])
            terms = list(dict.fromkeys([*terms, *extra]))
            result[row["original_file"]] = (terms, "human" if (human or extra) else "vlm")
    return result


def assign_splits(rows: list[dict], test_ratio: float, val_ratio: float,
                  stratify: str = "source") -> None:
    groups: dict[tuple, list[dict]] = defaultdict(list)
    for row in rows:
        if stratify == "source":
            groups[(row["source"],)].append(row)
        else:
            groups[(row["source"], tuple(sorted(row["categories"])))].append(row)
    for group in groups.values():
        group.sort(key=lambda row: zlib.crc32(row["id"].encode("utf-8")))
        count = len(group)
        if count == 1:
            n_test, n_val = 0, 0
        elif count == 2:
            n_test, n_val = 1, 0
        else:
            n_test = max(1, round(count * test_ratio))
            n_val = max(1, round(count * val_ratio))
            while n_test + n_val >= count:
                if n_val > 0:
                    n_val -= 1
                elif n_test > 1:
                    n_test -= 1
                else:
                    break
        for index, row in enumerate(group):
            if index < n_test:
                row["split"] = "test"
            elif index < n_test + n_val:
                row["split"] = "val"
            else:
                row["split"] = "train"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cafeteria", type=Path, default=Path("data/cafeteria_web"))
    parser.add_argument("--web", type=Path, default=Path("data/real-food-additions"))
    parser.add_argument("--output", type=Path, default=Path("data/real-domain-unified"))
    parser.add_argument("--test-ratio", type=float, default=0.05)
    parser.add_argument("--val-ratio", type=float, default=0.05)
    parser.add_argument("--include-empty-negatives", action="store_true")
    parser.add_argument("--stratify", choices=("source", "category"), default="source")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)

    review = {}
    for index in range(1, 4):
        review.update(load_json_labels(args.cafeteria / "review" / f"labels_{index}.json"))
    gold = gold_terms(args.cafeteria / "gold100" / "gold100_reviewed.csv")
    cafeteria_rows = []
    with (args.cafeteria / "annotations.csv").open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            if row["has_food"].strip().lower() != "true":
                if not args.include_empty_negatives:
                    continue
                cafeteria_rows.append({
                    "id": f"cafeteria:{row['file']}",
                    "image_path": str((args.cafeteria / "images" / row["file"]).resolve()),
                    "source": "cafeteria",
                    "label_source": "glm_negative",
                    "ingredients": "",
                    "categories": "",
                })
                continue
            filename = row["file"]
            if filename in gold:
                terms, source = gold[filename]
                categories = sorted({coarse_for_term(term) for term in terms})
            elif filename in review and review[filename].get("keep"):
                terms = [x for x in review[filename].get("ingredients", []) if x]
                categories = [COARSE_INDEX[x] for x in review[filename].get("categories", [])
                              if x in COARSE_INDEX]
                source = "subagent"
            else:
                terms = split_terms(row["ingredients"])
                categories = sorted({coarse_for_term(term) for term in terms})
                source = "glm"
            cafeteria_rows.append({
                "id": f"cafeteria:{filename}",
                "image_path": str((args.cafeteria / "images" / filename).resolve()),
                "source": "cafeteria",
                "label_source": source,
                "ingredients": "、".join(terms),
                "categories": ";".join(list(COARSE_INDEX)[index] for index in categories),
                "categories_idx": categories,
            })

    web_rows = []
    with (args.web / "annotations.csv").open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            terms = split_terms(row["ingredients"])
            categories = [COARSE_INDEX[x] for x in row["categories"].split(";") if x in COARSE_INDEX]
            web_rows.append({
                "id": f"web:{row['file']}",
                "image_path": str((args.web / "images" / row["file"]).resolve()),
                "source": "web",
                "label_source": "subagent",
                "ingredients": "、".join(terms),
                "categories": row["categories"],
                "categories_idx": categories,
            })

    rows = cafeteria_rows + web_rows
    assign_splits(rows, args.test_ratio, args.val_ratio, args.stratify)
    for row in rows:
        row.pop("categories_idx", None)
    with (args.output / "annotations.csv").open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=[
            "id", "image_path", "source", "label_source", "ingredients", "categories", "split",
        ])
        writer.writeheader()
        writer.writerows(rows)
    print(json.dumps({
        "total": len(rows),
        "splits": {split: sum(1 for row in rows if row["split"] == split)
                   for split in ("train", "val", "test")},
        "label_source": {source: sum(1 for row in rows if row["label_source"] == source)
                         for source in sorted({row["label_source"] for row in rows})},
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()