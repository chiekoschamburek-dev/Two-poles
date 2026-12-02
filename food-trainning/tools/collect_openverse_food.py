"""Collect CC fruit / drink / mixed food photos from the Openverse API.

输出到独立目录（默认 data/openverse-additions），后续再合并进主数据集。
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

from PIL import Image

API = "https://api.openverse.org/v1/images/"
UA = "TwoPolesCourseProject/1.0 (educational food recognition)"
QUERIES = {
    "fruit": ["fruit platter", "fruit bowl", "fruit salad", "apple fruit", "banana bunch",
              "orange fruit", "grapes", "watermelon slice", "strawberry", "mango", "pineapple",
              "pear fruit", "peach fruit", "kiwi fruit"],
    "drink": ["glass of milk", "cup of coffee", "cup of tea", "orange juice glass",
              "milkshake", "wine glass drink"],
    "mixed": ["cafeteria tray", "school lunch tray", "bento box", "meal tray",
              "rice curry plate", "food plate"],
}
GROUP_KEYWORDS = {
    "fruit": ("fruit", "apple", "banana", "orange", "grape", "watermelon", "strawberry",
              "mango", "pineapple", "pear", "peach", "kiwi"),
    "drink": ("milk", "coffee", "tea", "juice", "milkshake", "wine", "drink"),
    "mixed": ("cafeteria", "tray", "bento", "lunch", "meal", "plate", "rice", "curry"),
}
BANNED = ("person", "portrait", "woman", "man ", "girl", "boy", "child", "people",
          "selfie", "logo", "illustration", "drawing", "poster", "menu", "museum",
          "advertisement", "packaging")


def get_json(url: str) -> dict:
    request = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=45) as response:
        return json.load(response)


def download(url: str, path: Path) -> bool:
    request = urllib.request.Request(url, headers={"User-Agent": UA})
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


def candidate(item: dict, group: str, query: str) -> dict | None:
    title = (item.get("title") or "").strip()
    tags = " ".join(tag.get("name", "") for tag in item.get("tags", []) or [])
    text = f"{title} {tags}".lower()
    if item.get("mature"):
        return None
    if any(word in text for word in BANNED):
        return None
    if not any(word in text for word in GROUP_KEYWORDS[group]):
        return None
    url = item.get("url")
    if not url:
        return None
    license_value = (item.get("license") or "").lower()
    if license_value not in {"cc0", "by", "by-sa"}:
        return None
    return {
        "group": group,
        "query": query,
        "title": title,
        "description": tags,
        "license": f"CC {license_value.upper()}",
        "license_url": item.get("license_url", ""),
        "artist": item.get("creator", ""),
        "credit": item.get("attribution", ""),
        "source_url": item.get("foreign_landing_url", ""),
        "image_url": url,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("data/openverse-additions"))
    parser.add_argument("--per-group", type=int, default=30)
    args = parser.parse_args()
    image_dir = args.output / "images"
    image_dir.mkdir(parents=True, exist_ok=True)
    selected, seen = [], set()
    for group, queries in QUERIES.items():
        per_query = max(2, (args.per_group + len(queries) - 1) // len(queries))
        count = 0
        for query in queries:
            url = API + "?" + urllib.parse.urlencode({
                "q": query, "license": "cc0,by,by-sa", "page_size": "20",
            })
            try:
                payload = get_json(url)
            except Exception as exc:
                print(f"search failed {query}: {exc}", flush=True)
                continue
            taken = 0
            for item in payload.get("results", []):
                row = candidate(item, group, query)
                if not row:
                    continue
                key = row["source_url"] or row["image_url"]
                if key in seen:
                    continue
                seen.add(key)
                selected.append(row)
                taken += 1
                count += 1
                if taken >= per_query or count >= args.per_group:
                    break
            time.sleep(1.0)
            if count >= args.per_group:
                break
        print(f"{group}: {count} candidates", flush=True)

    rows = []
    seen_hash = set()
    for index, item in enumerate(selected, 1):
        suffix = ".jpg"
        filename = f"{item['group']}_{index:03d}{suffix}"
        path = image_dir / filename
        if not download(item["image_url"], path):
            continue
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if digest in seen_hash:
            path.unlink()
            continue
        seen_hash.add(digest)
        item["file"] = filename
        item["sha256"] = digest
        rows.append(item)
        print(f"[{len(rows)}/{len(selected)}] {filename} {item['title'][:60]}", flush=True)
    with (args.output / "sources.csv").open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=[
            "file", "group", "title", "description", "license", "license_url", "artist",
            "credit", "source_url", "image_url", "query", "sha256",
        ])
        writer.writeheader()
        writer.writerows(rows)
    print(f"wrote {len(rows)} images to {image_dir}")


if __name__ == "__main__":
    main()