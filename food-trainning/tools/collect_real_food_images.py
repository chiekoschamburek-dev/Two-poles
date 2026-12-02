"""Collect openly licensed fruit / drink / mixed-plate photos from Wikimedia Commons.

只接受可再使用的许可（CC0 / CC BY / CC BY-SA / Public domain / No restrictions），
并把作者、许可、原始页面写入 sources.csv。图片只作为评测数据，不参与训练。

用法（在 food-trainning 目录）：
    python -m tools.collect_real_food_images --dry-run
    python -m tools.collect_real_food_images --limit 75
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import html
import json
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

from PIL import Image

API = "https://commons.wikimedia.org/w/api.php"
USER_AGENT = "TwoPolesCourseProject/1.0 (educational food-recognition evaluation)"
OUTPUT = Path("data/real-food-additions")

QUERIES = {
    "fruit": [
        "fresh fruit platter filetype:bitmap",
        "fruit salad bowl filetype:bitmap",
        "fresh fruit bowl filetype:bitmap",
        "apple fruit filetype:bitmap",
        "banana fruit filetype:bitmap",
        "orange fruit filetype:bitmap",
        "grapes fruit filetype:bitmap",
        "watermelon slice filetype:bitmap",
        "strawberry fruit filetype:bitmap",
        "mango fruit filetype:bitmap",
        "pineapple fruit filetype:bitmap",
        "pear fruit filetype:bitmap",
        "peach fruit filetype:bitmap",
        "kiwi fruit filetype:bitmap",
    ],
    "drink": [
        "glass of milk drink filetype:bitmap",
        "cup of coffee drink filetype:bitmap",
        "cup of tea drink filetype:bitmap",
        "orange juice glass filetype:bitmap",
        "milkshake drink filetype:bitmap",
        "glass of wine drink filetype:bitmap",
    ],
    "mixed": [
        "school lunch tray filetype:bitmap",
        "cafeteria meal tray filetype:bitmap",
        "bento lunch box filetype:bitmap",
        "meal tray food filetype:bitmap",
        "rice curry plate filetype:bitmap",
        "assorted food plate filetype:bitmap",
    ],
}

GROUP_KEYWORDS = {
    "fruit": ("fruit", "apple", "banana", "orange", "grape", "watermelon", "strawberry", "mango",
              "pineapple", "pear", "peach", "kiwi", "lemon", "blueberry", "raspberry", "cherry"),
    "drink": ("milk", "coffee", "tea", "juice", "milkshake", "wine"),
    "mixed": ("cafeteria", "tray", "bento", "lunch", "meal", "plate", "rice", "meat", "vegetable"),
}

BANNED = (
    "logo", "map", "diagram", "drawing", "illustration", "poster", "chart", "sign", "stamp",
    "coin", "model", "screenshot", "painting", "print", "museum", "3d", "animation", "svg",
    "person", "people", "man ", "woman", "girl", "boy", "child", "children", "student",
    "portrait", "selfie", "face", "server",
)

GROUP_BAD = {
    "fruit": (
        "porcelain", "ceramic", "pottery", "amber", "silver", "gold", "glassware", "antique",
        "collection", "flea", "tree", "plant", "flower", "garden", "farm", "orchard", "seed",
        "seedling", "leaf", "leaves", "blossom", "cake", "tart", "pie", "drink", "juice",
        "wine", "glass", "smoothie",
    ),
    "drink": (
        "empty", "cup and saucer", "sugar bowl", "teapot", "glass items", "flea", "porcelain",
        "china", "ceramic", "collection", "shop", "set of", "soucer", "saucer", "cups", "mugs",
        "glassware", "bottle", "can ",
    ),
    "mixed": (
        "nuts", "dessert", "cake", "tart", "pie", "soup only", "drink only", "coffee", "tea cup",
    ),
}

ACCEPT_LICENSES = ("cc0", "cc by", "cc-by", "public domain", "pd", "no restrictions")


def clean(value: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", " ", value or "")).strip()


def accepted_license(short: str) -> bool:
    normalized = (short or "").strip().lower()
    return any(token in normalized for token in ACCEPT_LICENSES)


def search(query: str, limit: int = 30) -> list[dict]:
    params = {
        "action": "query",
        "format": "json",
        "generator": "search",
        "gsrsearch": query,
        "gsrnamespace": "6",
        "gsrlimit": str(limit),
        "prop": "imageinfo",
        "iiprop": "url|extmetadata",
        "iiurlwidth": "960",
    }
    url = API + "?" + urllib.parse.urlencode(params)
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    error = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                data = json.load(response)
            time.sleep(1.0)
            return list(data.get("query", {}).get("pages", {}).values())
        except Exception as exc:  # network hiccups on a shared connection
            error = exc
            time.sleep(2 + attempt * 2)
    print(f"search failed: {query}: {error}", flush=True)
    return []


def candidate(page: dict, group: str, query: str) -> dict | None:
    title = page.get("title", "")
    info = (page.get("imageinfo") or [{}])[0]
    metadata = info.get("extmetadata", {})
    short = clean(metadata.get("LicenseShortName", {}).get("value", ""))
    if not accepted_license(short):
        return None
    if not re.search(r"\.(jpe?g|png)$", title, re.I):
        return None
    text = " ".join([
        title,
        clean(metadata.get("ImageDescription", {}).get("value", "")),
        clean(metadata.get("ObjectName", {}).get("value", "")),
    ]).lower()
    if any(word in text for word in BANNED):
        return None
    if any(word in text for word in GROUP_BAD[group]):
        return None
    if not any(word in text for word in GROUP_KEYWORDS[group]):
        return None
    url = info.get("thumburl") or info.get("url")
    if not url:
        return None
    return {
        "group": group,
        "query": query,
        "title": title,
        "description": clean(metadata.get("ImageDescription", {}).get("value", "")),
        "license": short,
        "license_url": metadata.get("LicenseUrl", {}).get("value", ""),
        "artist": clean(metadata.get("Artist", {}).get("value", "")),
        "credit": clean(metadata.get("Credit", {}).get("value", "")),
        "source_url": "https://commons.wikimedia.org/wiki/" + urllib.parse.quote(title.replace(" ", "_")),
        "image_url": url,
    }


def download(url: str, path: Path) -> bool:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            data = response.read()
        path.write_bytes(data)
        with Image.open(path) as image:
            image.verify()
        return True
    except Exception:
        if path.exists():
            path.unlink()
        return False


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--limit", type=int, default=75)
    parser.add_argument("--per-group", type=int, default=0, help="0 means use limit proportionally")
    parser.add_argument("--groups", default="", help="comma-separated subset of fruit,drink,mixed")
    parser.add_argument("--append", action="store_true", help="append to existing sources.csv")
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()

    groups = [group.strip() for group in args.groups.split(",") if group.strip()] or list(QUERIES)
    unknown = [group for group in groups if group not in QUERIES]
    if unknown:
        raise SystemExit(f"unknown groups: {unknown}")
    per_group = args.per_group or max(1, args.limit // len(groups))

    existing: list[dict[str, str]] = []
    if args.append and (args.output / "sources.csv").is_file():
        with (args.output / "sources.csv").open(encoding="utf-8-sig", newline="") as handle:
            existing = list(csv.DictReader(handle))
    seen_titles = {row["title"] for row in existing}
    seen_hashes = {row.get("sha256", "") for row in existing if row.get("sha256")}
    next_index: dict[str, int] = {}
    for group in groups:
        numbers = [
            int(match.group(1))
            for row in existing if row["group"] == group
            for match in [re.search(r"_(\d+)\.[^.]+$", row["file"])]
            if match
        ]
        next_index[group] = max(numbers, default=0) + 1

    selected: list[dict] = []
    for group in groups:
        queries = QUERIES[group]
        group_items = []
        per_query = max(2, (per_group + len(queries) - 1) // len(queries))
        for query in queries:
            taken = 0
            for page in search(query):
                item = candidate(page, group, query)
                if not item or item["title"] in seen_titles:
                    continue
                seen_titles.add(item["title"])
                group_items.append(item)
                taken += 1
                if taken >= per_query or len(group_items) >= per_group:
                    break
            if len(group_items) >= per_group:
                break
        selected.extend(group_items[:per_group])
        print(f"{group}: {len(group_items[:per_group])} candidates", flush=True)

    if args.dry_run:
        for item in selected:
            print(f"{item['group']:6s} {item['license']:18s} {item['title'][:100]}")
        return

    image_dir = args.output / "images"
    image_dir.mkdir(parents=True, exist_ok=True)
    sources = list(existing)
    for item in selected:
        suffix = ".png" if item["title"].lower().endswith(".png") else ".jpg"
        filename = f"{item['group']}_{next_index[item['group']]:03d}{suffix}"
        path = image_dir / filename
        next_index[item["group"]] += 1
        if not download(item["image_url"], path):
            print(f"skip download: {item['title']}", flush=True)
            continue
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if digest in seen_hashes:
            path.unlink()
            continue
        seen_hashes.add(digest)
        item["file"] = filename
        item["sha256"] = digest
        sources.append(item)
        print(f"[{len(sources)}/{len(existing)+len(selected)}] {filename} {item['title'][:70]}", flush=True)

    with (args.output / "sources.csv").open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=[
            "file", "group", "title", "description", "license", "license_url", "artist",
            "credit", "source_url", "image_url", "query", "sha256",
        ])
        writer.writeheader()
        writer.writerows(sources)
    with (args.output / "manifest.json").open("w", encoding="utf-8") as handle:
        json.dump(sources, handle, ensure_ascii=False, indent=2)
    print(f"wrote {len(sources)} images to {image_dir}", flush=True)


if __name__ == "__main__":
    main()