"""Merge supplement4 candidates/labels into the main real-food-additions dataset."""

from __future__ import annotations

import csv
import json
import shutil
from pathlib import Path


def main() -> None:
    root = Path("data/real-food-additions")
    source4 = Path("data/supplement4")
    sources = list(csv.DictReader((source4 / "sources.csv").open(encoding="utf-8-sig")))
    labels = []
    for name in ("fruit", "drink", "mixed"):
        path = source4 / f"labels_{name}.json"
        if path.is_file():
            labels.extend(json.loads(path.read_text(encoding="utf-8")))

    existing = list(csv.DictReader((root / "sources.csv").open(encoding="utf-8-sig")))
    existing_files = {row["file"] for row in existing}
    fields = ["file", "group", "title", "description", "license", "license_url", "artist",
              "credit", "source_url", "image_url", "query", "sha256"]
    for row in sources:
        if row["file"] in existing_files:
            continue
        existing.append({key: row.get(key, "") for key in fields})
        shutil.copy2(source4 / "images" / row["file"], root / "images" / row["file"])
    with (root / "sources.csv").open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        writer.writerows(existing)
    (root / "labels" / "supplement4.json").write_text(json.dumps(labels, ensure_ascii=False, indent=2),
                                                      encoding="utf-8")
    print(f"sources {len(existing)}, labels {len(labels)}")


if __name__ == "__main__":
    main()