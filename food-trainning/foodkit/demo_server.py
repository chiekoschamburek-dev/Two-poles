"""Local HTTP adapter for the TwoPoles demonstration's trained ingredient head."""

from __future__ import annotations

import argparse
import io
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import torch
from PIL import Image, ImageOps, UnidentifiedImageError

from .coarse_ingredients import CoarseIngredients
from .dinov2_head import DINOv2Predictor
from .localized_ingredients import LocalizedIngredients, merge_localized
from .mapping import describe
from .mixed_head import MixedPredictor
from .tta_inference import tta_recognize

MAX_BYTES = 12 * 1024 * 1024
MAX_PIXELS = 24_000_000
TRAINING_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CHECKPOINT = TRAINING_ROOT / "runs" / "ing_dinov2_hybrid" / "best.pt"
REAL_UNKNOWN_CHECKPOINT = TRAINING_ROOT / "runs" / "ing_dinov2_hybrid_real_unknown" / "best.pt"
LOCALIZED_CHECKPOINT = TRAINING_ROOT / "runs" / "ing_dinov2_localized" / "best.pt"
COARSE_CHECKPOINT = TRAINING_ROOT / "runs" / "ing_coarse_localized" / "best.pt"
MIXED_CHECKPOINT = TRAINING_ROOT / "runs" / "ing_dinov2_mixed_cls_mean_325" / "best.pt"


class InvalidImage(ValueError):
    pass


def decode_image(data: bytes) -> Image.Image:
    try:
        with Image.open(io.BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as image:
            if image.width * image.height > MAX_PIXELS:
                raise InvalidImage("图片分辨率过高，请缩小后重试。")
            return ImageOps.exif_transpose(image).convert("RGB")
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise InvalidImage("图片无法读取，请选择 JPEG、PNG 或 WebP 图片。") from exc


class FoodServer(HTTPServer):
    def __init__(self, address: tuple[str, int], checkpoint: Path, device: torch.device):
        self.checkpoint = checkpoint
        self.device = device
        self.predictor: DINOv2Predictor | None = None
        self.localized: LocalizedIngredients | None = None
        self.coarse: CoarseIngredients | None = None
        self.mixed: MixedPredictor | None = None
        self.use_tta = True
        super().__init__(address, FoodHandler)

    def recognize(self, image: Image.Image) -> dict:
        if self.predictor is None:
            try:
                predictor = DINOv2Predictor(self.checkpoint, self.device)
            except Exception as exc:
                if self.checkpoint != REAL_UNKNOWN_CHECKPOINT:
                    raise
                print(f"real-domain unknown checkpoint failed, fallback to hybrid: {exc}", flush=True)
                predictor = DINOv2Predictor(DEFAULT_CHECKPOINT, self.device)
            if LOCALIZED_CHECKPOINT.is_file():
                self.localized = LocalizedIngredients(LOCALIZED_CHECKPOINT, predictor.backbone, self.device)
            if COARSE_CHECKPOINT.is_file():
                self.coarse = CoarseIngredients(COARSE_CHECKPOINT, predictor.backbone, self.device)
            if MIXED_CHECKPOINT.is_file():
                try:
                    self.mixed = MixedPredictor(MIXED_CHECKPOINT, predictor.backbone, predictor, self.device)
                except Exception as exc:  # keep the hybrid path usable if the experimental head is missing/broken
                    print(f"mixed checkpoint load failed, fallback to hybrid: {exc}", flush=True)
                    self.mixed = None
            self.predictor = predictor
        if getattr(self, "use_tta", False):
            probability_predictor = self.mixed or self.predictor
            selected, unknown = tta_recognize(probability_predictor, self.coarse, image, self.localized)
            return {"ingredients": [] if unknown else describe(selected)["items"], "unknown": unknown}
        state, selected, probabilities, unknown_probability = self.predictor.predict(image, confirm_meat=True)
        unknown = unknown_probability is not None and 1 - unknown_probability < float(state.get("unknown_threshold", 0.5))
        if not unknown and self.localized is not None:
            whole_scores = {name.strip().lower(): float(score) for name, score in zip(state["source_classes"], probabilities)}
            selected = merge_localized(selected, self.localized.predict(image, self.predictor), whole_scores)
        return {"ingredients": [] if unknown else describe(selected)["items"], "unknown": unknown}


class FoodHandler(BaseHTTPRequestHandler):
    server: FoodServer
    timeout = 15

    def send_json(self, status: int, response: dict) -> None:
        body = json.dumps(response, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self) -> None:
        if self.path == "/api/food/health":
            self.send_json(200, {"checkpoint_present": self.server.checkpoint.is_file(), "model_loaded": self.server.predictor is not None})
        else:
            self.send_json(404, {"error": "接口不存在。"})

    def do_POST(self) -> None:
        if self.path != "/api/food/recognize":
            self.send_json(404, {"error": "接口不存在。"})
            return
        if self.headers.get_content_type() not in {"image/jpeg", "image/png", "image/webp"}:
            self.send_json(415, {"error": "请上传 JPEG、PNG 或 WebP 图片。"})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            size = 0
        if not 0 < size <= MAX_BYTES:
            self.send_json(413 if size > MAX_BYTES else 400, {"error": "图片须大于 0 字节且不超过 12 MB。"})
            return
        if not self.server.checkpoint.is_file():
            self.send_json(503, {"error": "缺少食材模型权重。请检查 DEMO_FOOD_CHECKPOINT 或 runs 下的 best.pt。"})
            return

        try:
            data = self.rfile.read(size)
            if len(data) != size:
                raise InvalidImage("图片未完整上传，请重试。")
            image = decode_image(data)
        except (InvalidImage, TimeoutError) as exc:
            self.send_json(400, {"error": str(exc) if isinstance(exc, InvalidImage) else "图片上传超时，请重试。"})
            return

        try:
            result = self.server.recognize(image)
        except (Exception, SystemExit) as exc:
            self.log_error("Model inference failed: %s", exc)
            self.send_json(503, {"error": "食材模型暂不可用，请检查权重、DINOv2 主干缓存和服务日志。"})
            return
        self.send_json(200, result)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=os.environ.get("DEMO_FOOD_PORT", "8789"))
    preferred = os.environ.get("DEMO_FOOD_CHECKPOINT")
    if preferred is None:
        preferred = REAL_UNKNOWN_CHECKPOINT if REAL_UNKNOWN_CHECKPOINT.is_file() else DEFAULT_CHECKPOINT
    parser.add_argument("--checkpoint", type=Path, default=Path(preferred))
    parser.add_argument("--device", default=os.environ.get("DEMO_FOOD_DEVICE", "cpu"))
    args = parser.parse_args()
    # On CPU, keep a few cores free for browser-side pose inference.
    if args.device == "cpu":
        torch.set_num_threads(min(4, os.cpu_count() or 1))
    with FoodServer(("127.0.0.1", args.port), args.checkpoint, torch.device(args.device)) as server:
        print(f"两仪食物模型服务已监听 http://127.0.0.1:{args.port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
