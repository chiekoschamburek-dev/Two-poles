"""把一批图片拼成联系表（contact sheet），用于人工快速筛掉拼图/水印/非食物。

为什么需要：网上抓来的「食堂菜品」里混着大量九宫格拼图（社媒常见）、带大字水印的图、
甚至菜单截图。这些当训练或评测数据都会误导结论，必须人工过一眼。

用法：
    python tools/make_contact_sheet.py --dir data/cafeteria_web/images --out data/cafeteria_web/sheets --per-sheet 40
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

from PIL import Image, ImageDraw

from foodkit.config import is_image_file


def build_sheet(paths: list[Path], out_path: Path, columns: int = 8, tile: int = 200,
                label: bool = True) -> None:
    rows = math.ceil(len(paths) / columns)
    width, height = columns * tile, rows * tile
    sheet = Image.new("RGB", (width, height), (24, 26, 30))
    draw = ImageDraw.Draw(sheet)
    for index, path in enumerate(paths):
        row, column = divmod(index, columns)
        try:
            with Image.open(path) as image:
                image = image.convert("RGB")
                image.thumbnail((tile - 4, tile - 4))
                sheet.paste(image, (column * tile + 2, row * tile + 2))
        except Exception:  # noqa: BLE001 - 坏图留空位，不影响整表
            pass
        if label:
            draw.text((column * tile + 4, row * tile + 4), str(index), fill=(255, 210, 80))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path, "JPEG", quality=88)


def main() -> int:
    parser = argparse.ArgumentParser(description="生成联系表供人工筛选")
    parser.add_argument("--dir", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=None)
    parser.add_argument("--per-sheet", type=int, default=40)
    parser.add_argument("--columns", type=int, default=8)
    args = parser.parse_args()

    images_dir = args.dir
    out_dir = args.out or (images_dir.parent / "sheets")
    paths = sorted(path for path in images_dir.iterdir() if path.is_file() and is_image_file(path))
    if not paths:
        raise SystemExit(f"{images_dir} 下没有图片")
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob("sheet_*.jpg"):
        old.unlink()

    index_map = {}
    for sheet_index in range(math.ceil(len(paths) / args.per_sheet)):
        chunk = paths[sheet_index * args.per_sheet:(sheet_index + 1) * args.per_sheet]
        out_path = out_dir / f"sheet_{sheet_index:02d}.jpg"
        build_sheet(chunk, out_path, columns=args.columns)
        for local_index, path in enumerate(chunk):
            index_map[sheet_index * args.per_sheet + local_index] = path.name
        print(f"{out_path.name}: {len(chunk)} 张（{out_path.stat().st_size / 1e6:.1f} MB）")
    (out_dir / "index.json").write_text(json.dumps(index_map, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"共 {len(paths)} 张，索引：{out_dir / 'index.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())