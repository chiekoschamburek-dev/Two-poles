"""用视觉模型给照片打「食材级」标注，并顺带判定"这张图到底有没有一份具体的食物"。

为什么这么设计：
- 素材来自公开网页，混着空餐盘商品图、食堂场景照、带大字的广告图。这些必须识别出来剔除，
  否则评测的分母就是错的。
- 提示词**明确禁止推测**：先把模型实测过一次——同一张空餐盘商品图，8B 正确返回空数组，
  32B 却"根据常见配餐推测"编出 8 样食材。所以默认用 8B，且要求"没看到就说没有"。
- 词表锁定在 FoodSeg103 的 103 个中文食材名上，标注结果才能和分类器输出直接比对。

用法：
    python tools/auto_label.py --dir data/cafeteria_web/images --out data/cafeteria_web/annotations.csv
    python tools/auto_label.py --dir ... --limit 5 --model Qwen/Qwen3-VL-32B-Instruct   # 对比用
"""

from __future__ import annotations

import argparse
import base64
import csv
import io
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from foodkit.config import DEFAULT_DATA, is_image_file  # noqa: E402
from foodkit.mapping import CLASS_MAP  # noqa: E402

PROJECT_ROOT = Path(__file__).resolve().parents[2]
# 项目结构变过（UI/ → apps/web/），这里按优先级找第一个存在的配置
ENV_CANDIDATES = [
    PROJECT_ROOT / "apps" / "web" / ".env",
    PROJECT_ROOT / "UI" / ".env",
    PROJECT_ROOT / ".env",
    PROJECT_ROOT / "apps" / "api" / ".env",
]


def load_api_config() -> tuple[str, str, str]:
    """读 OpenAI 兼容配置（不把密钥写进代码）。返回 (base_url, api_key, default_model)。"""
    for candidate in ENV_CANDIDATES:
        if not candidate.is_file():
            continue
        env: dict[str, str] = {}
        for line in candidate.read_text(encoding="utf-8").splitlines():
            match = re.match(r"^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$", line)
            if match:
                env[match.group(1)] = match.group(2).strip().strip('"').strip("'")
        if env.get("LLM_DEFAULT_BASE_URL") and env.get("LLM_DEFAULT_API_KEY"):
            return (env["LLM_DEFAULT_BASE_URL"].rstrip("/"), env["LLM_DEFAULT_API_KEY"],
                    env.get("LLM_DEFAULT_MODEL", "zai-org/GLM-5.3-Flash"))
    raise SystemExit(f"没找到可用的模型配置，找过：{[str(p) for p in ENV_CANDIDATES]}")


def build_vocabulary(data_dir: Path) -> list[str]:
    meta = json.loads((data_dir / "meta.json").read_text(encoding="utf-8"))
    names = [meta["id2label"][key].strip() for key in
             sorted(meta["id2label"], key=lambda k: int(k)) if int(key) != 0]
    return [CLASS_MAP[name.lower()][0] for name in names if name.lower() in CLASS_MAP]


def build_prompt(vocabulary: list[str]) -> str:
    return (
        "你是大学食堂照片的标注员。任务有两个：\n"
        "A) 判断这张图里是否有**一份可辨认的餐食**——即画面里存在某一个餐盘、某一碗饭/面，"
        "或摆在一起的几个菜（有人在旁边端着、正在打菜也可算）。\n"
        "B) 若有，列出**这份餐食里看得见的食材类别**，只能从下面清单里选：\n"
        + "、".join(vocabulary) + "\n\n"
        "严守以下规则，违反即算标错：\n"
        "1) **绝对不要推测**。看不见的食材一律不列。不要根据「食堂通常有什么」「餐盘分格」去猜。\n"
        "2) 以下情况 has_food 一律为 false、ingredients 为空数组：\n"
        "   空餐盘、餐具与规格商品图、菜单/价目表、纯文字广告、食堂大厅全景、"
        "只有排队人群而看不清任何一份具体菜品的画面。\n"
        "3) 判断标准是「能不能指出这一份里有什么菜」，不是「画面里有没有出现过食物」。\n"
        "4) 菜名要拆成食材：红烧肉→猪肉；番茄炒蛋→番茄、鸡蛋；米饭→米饭。\n"
        "5) 只能输出清单里的中文名，不要自创新词；拆不出的整菜用「其他食材」。\n"
        "6) 最多 8 项，按确定程度从高到低排列。\n\n"
        "只输出一个 JSON 对象，不要任何解释文字：\n"
        '{"has_food": true/false, "ingredients": ["..."], "note": "10 字以内的说明"}'
    )


def encode_image(path: Path, max_side: int = 768) -> str:
    with Image.open(path) as image:
        image = image.convert("RGB")
        image.thumbnail((max_side, max_side))
        buffer = io.BytesIO()
        image.save(buffer, "JPEG", quality=88)
    return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode()


def call_model(base_url: str, api_key: str, model: str, data_url: str, prompt: str,
               timeout: int = 120) -> tuple[dict, float]:
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": [
            {"type": "image_url", "image_url": {"url": data_url}},
            {"type": "text", "text": prompt},
        ]}],
        "temperature": 0.0,
        "max_tokens": 300,
        "response_format": {"type": "json_object"},
    }
    request = urllib.request.Request(
        base_url + "/chat/completions", data=json.dumps(payload).encode(),
        headers={"Authorization": "Bearer " + api_key, "Content-Type": "application/json"})
    started = time.time()
    with urllib.request.urlopen(request, timeout=timeout) as response:
        result = json.loads(response.read().decode())
    text = result["choices"][0]["message"]["content"]
    return parse_json(text), time.time() - started


def parse_json(text: str) -> dict:
    text = text.strip()
    text = re.sub(r"^```(?:json)?|```$", "", text, flags=re.MULTILINE).strip()
    match = re.search(r"\{.*\}", text, re.DOTALL)
    if not match:
        return {"has_food": None, "ingredients": [], "note": "解析失败", "raw": text[:160]}
    try:
        parsed = json.loads(match.group(0))
    except json.JSONDecodeError:
        return {"has_food": None, "ingredients": [], "note": "JSON 坏", "raw": text[:160]}
    ingredients = parsed.get("ingredients") or []
    if not isinstance(ingredients, list):
        ingredients = []
    return {
        "has_food": parsed.get("has_food", None),
        "ingredients": [str(item).strip() for item in ingredients][:8],
        "note": str(parsed.get("note", ""))[:40],
    }


def label_one(base_url: str, api_key: str, model: str, path: Path, prompt: str,
              allowed: set[str], retries: int = 2) -> dict:
    """单张打标（含重试）。串行时实测 20–30 s/张，所以要并发调。"""
    last_error = None
    for attempt in range(retries + 1):
        try:
            parsed, seconds = call_model(base_url, api_key, model, encode_image(path), prompt)
            invalid = [name for name in parsed["ingredients"] if name not in allowed]
            kept = [name for name in parsed["ingredients"] if name in allowed]
            return {
                "file": path.name,
                "has_food": parsed["has_food"],
                "ingredients": "、".join(kept),
                "n_ingredients": len(kept),
                "note": parsed["note"],
                "model": model,
                "seconds": round(seconds, 2),
                "invalid_terms": "、".join(invalid),
            }
        except Exception as error:  # noqa: BLE001
            last_error = error
            if attempt < retries:
                time.sleep(2.0 * (attempt + 1))
    return {"file": path.name, "has_food": None, "ingredients": "", "n_ingredients": 0,
            "note": f"失败:{type(last_error).__name__}", "model": model, "seconds": 0, "invalid_terms": ""}


def main() -> int:
    parser = argparse.ArgumentParser(description="视觉模型标注食堂照片（食材级）")
    parser.add_argument("--dir", type=Path, default=DEFAULT_DATA / "cafeteria_web" / "images")
    parser.add_argument("--out", type=Path, default=DEFAULT_DATA / "cafeteria_web" / "annotations.csv")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA / "foodseg103")
    parser.add_argument("--model", default=None,
                        help="默认取 apps/web/.env 里的 LLM_DEFAULT_MODEL（实测为视觉模型 GLM-5.3-Flash）")
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--concurrency", type=int, default=6, help="并发请求数（串行实测 20–30 s/张）")
    parser.add_argument("--resume", action="store_true", help="跳过 CSV 里已有的文件")
    args = parser.parse_args()

    base_url, api_key, default_model = load_api_config()
    args.model = args.model or default_model
    print(f"标注模型：{args.model}（端点 {base_url}）")
    vocabulary = build_vocabulary(args.data)
    prompt = build_prompt(vocabulary)
    allowed = set(vocabulary)

    paths = sorted(path for path in args.dir.iterdir() if path.is_file() and is_image_file(path))
    if args.limit:
        paths = paths[: args.limit]

    done: dict[str, dict] = {}
    if args.resume and args.out.is_file():
        with args.out.open(encoding="utf-8-sig", newline="") as handle:
            for row in csv.DictReader(handle):
                done[row["file"]] = row
        print(f"续跑：已有 {len(done)} 条")

    fieldnames = ["file", "has_food", "ingredients", "n_ingredients", "note",
                  "model", "seconds", "invalid_terms"]
    rows: list[dict] = []
    todo = [path for path in paths if path.name not in done]
    started = time.time()
    print(f"待标 {len(todo)} 张，并发 {args.concurrency}", flush=True)

    from concurrent.futures import ThreadPoolExecutor, as_completed

    with ThreadPoolExecutor(max_workers=max(1, args.concurrency)) as pool:
        futures = {pool.submit(label_one, base_url, api_key, args.model, path, prompt, allowed): path
                   for path in todo}
        for index, future in enumerate(as_completed(futures), start=1):
            row = future.result()
            rows.append(row)
            if index % 10 == 0 or index == len(todo):
                elapsed = time.time() - started
                ok = sum(1 for item in rows if item["has_food"] is not None)
                print(f"  {index}/{len(todo)}｜成功 {ok}｜{index / elapsed:.2f} 张/秒｜"
                      f"累计 {elapsed / 60:.1f} 分钟", flush=True)
            if index % 20 == 0:
                _write(args.out, fieldnames, rows)

    rows.extend(done[name] for name in done if name not in {row["file"] for row in rows})

    _write(args.out, fieldnames, rows)
    food = [row for row in rows if row.get("has_food") in (True, "True", "true")]
    print(f"\n完成 {len(rows)} 张｜判定有食物 {len(food)}｜无食物/场景 {len(rows) - len(food)}")
    print(f"标注表：{args.out}")
    return 0


def _write(path: Path, fieldnames: list[str], rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    raise SystemExit(main())