"""从公开图片搜索采集「中国大学食堂」照片库，用于**真实场景的域偏移测试**。

用途边界（重要）：
- 这些图只用于本机内部评测（看模型在真实食堂照片上会怎样），**不用于再分发**；
- 每张图都记录来源 URL 与关键词，`manifest.csv` 可逐条追溯；
- 目录在 `food-trainning/data/` 下，已被 `.gitignore` 忽略，不会进仓库。

做法：必应图片搜索（需先建 cookie 会话，裸请求会被拦）+ 多关键词分页 → 逐张下载
→ PIL 校验尺寸 → SHA-256 + dHash 去重 → 落盘并写清单。

用法：
    python tools/collect_cafeteria_photos.py --target 300
    python tools/collect_cafeteria_photos.py --target 300 --keywords "大学食堂" "食堂 菜品"
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import http.cookiejar
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from PIL import Image, UnidentifiedImageError

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from foodkit.config import DEFAULT_DATA  # noqa: E402
from foodkit.prepare import NEAR_DUPLICATE_DISTANCE, _dhash  # noqa: E402

USER_AGENT = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")

DEFAULT_KEYWORDS = [
    "大学食堂 菜品",
    "高校食堂 饭菜",
    "学生食堂 打饭",
    "大学食堂 午餐 餐盘",
    "食堂 套餐 一荤一素",
    "大学食堂 自选餐",
    "高校食堂 窗口 菜",
    "学生食堂 饭菜 托盘",
]

MIN_WIDTH, MIN_HEIGHT = 320, 240
MAX_SIDE = 4096
MIN_BYTES = 8 * 1024


def make_opener():
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    opener.addheaders = [("User-Agent", USER_AGENT),
                         ("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")]
    return opener, jar


def search_page(opener, keyword: str, first: int, count: int = 35) -> list[dict]:
    """取一页结果，返回 [{image, page, title}]。"""
    quoted = urllib.parse.quote(keyword)
    async_url = ("https://www.bing.com/images/async?q=" + quoted +
                 f"&first={first}&count={count}&scenario=ImageBasicHover&datsrc=N_I&layout=RowBased&mmasync=1")
    request = urllib.request.Request(async_url, headers={
        "Referer": f"https://www.bing.com/images/search?q={quoted}&form=HDRSC2&first=1"})
    with opener.open(request, timeout=30) as response:
        html = response.read().decode("utf-8", "replace")
    images = re.findall(r'murl&quot;:&quot;(.*?)&quot;', html)
    pages = re.findall(r'purl&quot;:&quot;(.*?)&quot;', html)
    titles = re.findall(r'"t":"(.*?)"', html)
    results = []
    for index, image_url in enumerate(images):
        results.append({
            "image": image_url.replace("\\/", "/"),
            "page": pages[index].replace("\\/", "/") if index < len(pages) else "",
            "title": titles[index] if index < len(titles) else "",
        })
    return results


def encode_url(url: str) -> str:
    """有些图片来源 URL 带中文或空格，urllib 只接受 ASCII，先做 percent-encoding。"""
    return urllib.parse.quote(url, safe=":/?&=%#@+$,;~()!*'[]-._")


def download(opener, url: str, timeout: int = 25) -> bytes | None:
    try:
        request = urllib.request.Request(encode_url(url), headers={"Referer": "https://www.bing.com/"})
        with opener.open(request, timeout=timeout) as response:
            data = response.read(8 << 20)
        return data if len(data) >= MIN_BYTES else None
    except Exception:  # noqa: BLE001 - 网络/编码/证书异常一律跳过这一张
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description="采集中国大学食堂照片库（仅本机评测用）")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA / "cafeteria_web")
    parser.add_argument("--target", type=int, default=300)
    parser.add_argument("--keywords", nargs="*", default=DEFAULT_KEYWORDS)
    parser.add_argument("--pages", type=int, default=4, help="每个关键词翻几页（每页约 35 条）")
    parser.add_argument("--max-per-keyword", type=int, default=60)
    args = parser.parse_args()

    images_dir = args.data / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = args.data / "manifest.csv"
    opener, jar = make_opener()

    print("建立搜索会话…", end=" ", flush=True)
    opener.open("https://www.bing.com/images/search?q=" + urllib.parse.quote(args.keywords[0]) +
                "&form=HDRSC2&first=1", timeout=30).read()
    print(f"ok（{len(jar)} 个 cookie）")

    kept: list[dict] = []
    seen_digest: dict[str, str] = {}
    seen_hashes: list[tuple[int, str]] = []
    skipped = {"download": 0, "not_image": 0, "small": 0, "duplicate": 0}

    for keyword in args.keywords:
        if len(kept) >= args.target:
            break
        got = 0
        for page in range(args.pages):
            if len(kept) >= args.target or got >= args.max_per_keyword:
                break
            first = 1 + page * 35
            try:
                results = search_page(opener, keyword, first)
            except Exception as error:  # noqa: BLE001
                print(f"  [{keyword}] 第 {page + 1} 页失败：{type(error).__name__}")
                break
            print(f"  [{keyword}] 第 {page + 1} 页 {len(results)} 条", flush=True)
            for item in results:
                if len(kept) >= args.target or got >= args.max_per_keyword:
                    break
                data = download(opener, item["image"])
                if data is None:
                    skipped["download"] += 1
                    continue
                digest = hashlib.sha256(data).hexdigest()
                if digest in seen_digest:
                    skipped["duplicate"] += 1
                    continue
                try:
                    import io

                    with Image.open(io.BytesIO(data)) as probe:
                        probe.load()
                        width, height = probe.size
                        near = _dhash(probe.convert("RGB"))
                        if width < MIN_WIDTH or height < MIN_HEIGHT or max(width, height) > MAX_SIDE:
                            skipped["small"] += 1
                            continue
                        if not 0.45 <= width / height <= 2.6:
                            skipped["small"] += 1
                            continue
                        if any((near ^ other).bit_count() <= NEAR_DUPLICATE_DISTANCE
                               for other, _ in seen_hashes):
                            skipped["duplicate"] += 1
                            continue
                        slug = re.sub(r"[^0-9A-Za-z\u4e00-\u9fa5]+", "-", keyword)[:24]
                        identifier = f"{slug}_{len(kept):04d}"
                        probe.convert("RGB").save(images_dir / f"{identifier}.jpg", "JPEG", quality=92)
                except (UnidentifiedImageError, OSError):
                    skipped["not_image"] += 1
                    continue
                seen_digest[digest] = identifier
                seen_hashes.append((near, identifier))
                kept.append({
                    "file": f"{identifier}.jpg",
                    "keyword": keyword,
                    "source_url": item["image"],
                    "page_url": item["page"],
                    "title": item["title"],
                    "width": width,
                    "height": height,
                    "bytes": len(data),
                    "sha256": digest,
                    "license_note": "公开网页图片，仅本机内部评测用，不再分发",
                })
                got += 1
                if got % 10 == 0:
                    print(f"    已保存 {len(kept)}/{args.target}", flush=True)
                time.sleep(0.35)
            time.sleep(2.0)

    with manifest_path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(kept[0].keys()) if kept else ["file"])
        writer.writeheader()
        writer.writerows(kept)
    print(f"\n完成：{len(kept)} 张 → {images_dir}")
    print(f"清单：{manifest_path}")
    print(f"跳过统计：{json.dumps(skipped, ensure_ascii=False)}")
    return 0 if kept else 1


if __name__ == "__main__":
    raise SystemExit(main())