"""Merge subagent annotations into the real-food-addition dataset.

读取 data/real-food-additions/labels/{fruit,drink,mixed}.json，
与 sources.csv 合并，写出：
- annotations.csv：可被 eval_localized_coarse_cafeteria.py 直接使用
- rejected.csv：被剔除的候选及原因
- ATTRIBUTION.md：保留图片的作者/许可/来源
- README.md：数据集摘要
"""

from __future__ import annotations

import argparse
import csv
import json
from collections import Counter
from pathlib import Path

CATEGORIES = {"meat", "vegetable", "staple", "fruit", "drink", "other"}


def load_json(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, list):
        raise ValueError(f"{path} 不是 JSON 数组")
    return data


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("data/real-food-additions"))
    args = parser.parse_args()
    root = args.root
    sources = {
        row["file"]: row
        for row in csv.DictReader((root / "sources.csv").open(encoding="utf-8-sig"))
    }
    labels = []
    for path in sorted((root / "labels").glob("*.json")):
        labels.extend(load_json(path))
    by_file = {row["file"]: row for row in labels if row.get("file")}

    missing = sorted(set(sources) - set(by_file))
    extra = sorted(set(by_file) - set(sources))
    if missing:
        print(f"warning: {len(missing)} images without labels: {missing[:5]}")
    if extra:
        print(f"warning: {len(extra)} labels without source rows: {extra[:5]}")

    kept = []
    rejected = []
    seen_sha = set()
    for filename, source in sources.items():
        label = by_file.get(filename)
        if label is None:
            rejected.append({"file": filename, "reason": "missing label"})
            continue
        digest = source.get("sha256", "")
        if digest and digest in seen_sha:
            rejected.append({"file": filename, "reason": "duplicate sha256"})
            continue
        if digest:
            seen_sha.add(digest)
        categories = [value for value in label.get("categories", []) if value in CATEGORIES]
        ingredients = [value.strip() for value in label.get("ingredients", []) if value.strip()]
        if not label.get("keep"):
            rejected.append({"file": filename, "reason": label.get("reason", "")})
            continue
        if not categories:
            rejected.append({"file": filename, "reason": "keep=true but no categories"})
            continue
        kept.append({
            "file": filename,
            "has_food": "True",
            "ingredients": "、".join(dict.fromkeys(ingredients)),
            "categories": ";".join(dict.fromkeys(categories)),
            "group": source["group"],
            "confidence": label.get("confidence", ""),
            "annotator": "subagent",
            "notes": label.get("reason", ""),
            "title": source["title"],
            "description": source.get("description", ""),
            "license": source["license"],
            "license_url": source.get("license_url", ""),
            "artist": source.get("artist", ""),
            "credit": source.get("credit", ""),
            "source_url": source["source_url"],
            "sha256": source.get("sha256", ""),
        })

    with (root / "annotations.csv").open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(kept[0].keys()) if kept else [
            "file", "has_food", "ingredients", "categories", "group", "confidence", "annotator",
            "notes", "title", "description", "license", "license_url", "artist", "credit",
            "source_url", "sha256",
        ])
        writer.writeheader()
        writer.writerows(kept)
    with (root / "rejected.csv").open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=["file", "reason"])
        writer.writeheader()
        writer.writerows(rejected)

    with (root / "ATTRIBUTION.md").open("w", encoding="utf-8") as handle:
        handle.write("# 图片来源与许可\n\n")
        handle.write("仅使用 Wikimedia Commons 的 CC0 / CC BY / CC BY-SA / Public Domain 图片。\n\n")
        handle.write("| 文件 | 标题 | 作者 | 许可 | 原始页面 |\n|---|---|---|---|---|\n")
        for row in kept:
            handle.write(
                f"| {row['file']} | {row['title']} | {row['artist'] or '未知'} | "
                f"[{row['license']}]({row['license_url']}) | [Commons]({row['source_url']}) |\n"
            )
    counts = Counter(row["group"] for row in kept)
    licenses = Counter(row["license"] for row in kept)
    readme = [
        "# 真实食物补充集",
        "",
        f"- 候选图片：{len(sources)}",
        f"- 保留图片：{len(kept)}",
        f"- 剔除图片：{len(rejected)}",
        f"- 分组：{dict(counts)}",
        f"- 许可：{dict(licenses)}",
        "",
        "标注由子代理逐张看图完成，主代理抽检。仅用于评测，不用于训练。",
        "图片来自 Wikimedia Commons；作者与许可见 `ATTRIBUTION.md`。",
        "",
        "`annotations.csv` 字段与 `data/cafeteria_web/annotations.csv` 兼容（`has_food` / `ingredients`），",
        "并额外提供 `categories`、`group`、`confidence`、`license` 等字段。",
    ]
    (root / "README.md").write_text("\n".join(readme) + "\n", encoding="utf-8")
    print(json.dumps({"kept": len(kept), "rejected": len(rejected), "groups": counts,
                      "licenses": licenses}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()