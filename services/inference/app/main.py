from __future__ import annotations

import io
from typing import Any

import numpy as np
from fastapi import FastAPI, File, Form, Header, UploadFile
from fastapi.responses import JSONResponse
from PIL import Image, UnidentifiedImageError

from app.config import get_settings
from app.pipeline import run_pipeline
from app.security import PrivacyGateError, validate_privacy_gate

app = FastAPI(
    title="CardioBridge Inference Worker",
    version="1.0.0-mvp",
    description="Privacy-gated ECG image quality audit, interval extraction and triage support.",
)


def _error(status_code: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"detail": {"code": code, "message": message}},
    )


@app.get("/health")
def health() -> dict[str, Any]:
    settings = get_settings()
    return {
        "status": "ok",
        "service": "cardiobridge-inference",
        "version": "1.0.0-mvp",
        "mode": settings.inference_mode,
    }


@app.post("/v1/triage")
async def triage(
    image: UploadFile = File(...),
    redaction_attestation: str = Form(default=""),
    redaction_confirmed_at: str = Form(default=""),
    x_redaction_proof: str = Header(default="", alias="X-Redaction-Proof"),
) -> JSONResponse:
    settings = get_settings()

    data = await image.read(settings.max_upload_bytes + 1)
    if not data:
        return _error(400, "empty_upload", "Uploaded image is empty.")
    if len(data) > settings.max_upload_bytes:
        return _error(
            413,
            "payload_too_large",
            f"Redacted image exceeds the {settings.max_upload_bytes} byte low-bandwidth limit.",
        )

    # Invariant 1 — Privacy Gate (before any pixel decoding).
    try:
        container = validate_privacy_gate(
            image_bytes=data,
            redaction_attestation=redaction_attestation,
            redaction_confirmed_at=redaction_confirmed_at,
            proof=x_redaction_proof,
            secret=settings.shared_secret,
            max_age_seconds=settings.proof_max_age_seconds,
            max_future_skew_seconds=settings.proof_max_future_skew_seconds,
        )
    except PrivacyGateError as exc:
        return _error(exc.status_code, exc.code, exc.message)

    # Decode only after the privacy gate has passed.
    Image.MAX_IMAGE_PIXELS = settings.max_image_pixels
    try:
        with Image.open(io.BytesIO(data)) as img:
            img.load()
            detected_format = (img.format or "").upper()
            if container.mime_type == "image/png" and detected_format != "PNG":
                return _error(400, "invalid_image", "Container/content mismatch: expected PNG.")
            if container.mime_type == "image/webp" and detected_format != "WEBP":
                return _error(400, "invalid_image", "Container/content mismatch: expected WebP.")
            if container.width is not None and img.width != container.width:
                return _error(400, "invalid_image", "PNG width does not match IHDR.")
            if container.height is not None and img.height != container.height:
                return _error(400, "invalid_image", "PNG height does not match IHDR.")
            if img.mode in ("RGBA", "LA", "PA"):
                background = Image.new("RGB", img.size, (250, 245, 243))
                rgba = img.convert("RGBA")
                background.paste(rgba, mask=rgba.split()[-1])
                rgb = background
            else:
                rgb = img.convert("RGB")
            arr = np.asarray(rgb, dtype=np.uint8).copy()
    except PrivacyGateError as exc:
        return _error(exc.status_code, exc.code, exc.message)
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        return _error(400, "invalid_image", f"Unable to decode image: {type(exc).__name__}")
    except Image.DecompressionBombError:
        return _error(400, "invalid_image", "Image exceeds maximum pixel limit.")

    result = run_pipeline(arr, mode=settings.inference_mode)
    result["input_summary"] = {
        "mime_type": container.mime_type,
        "bytes": len(data),
        "width": int(arr.shape[1]),
        "height": int(arr.shape[0]),
    }
    return JSONResponse(status_code=200, content=result)
