from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    shared_secret: str
    inference_mode: str
    max_upload_bytes: int
    proof_max_age_seconds: int
    proof_max_future_skew_seconds: int
    max_image_pixels: int

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            shared_secret=os.getenv("INFERENCE_SHARED_SECRET", "dev-inference-secret-change-me"),
            inference_mode=os.getenv("INFERENCE_MODE", "auto").strip().lower(),
            max_upload_bytes=int(os.getenv("MAX_UPLOAD_BYTES", "1200000")),
            proof_max_age_seconds=int(os.getenv("PROOF_MAX_AGE_SECONDS", "3600")),
            proof_max_future_skew_seconds=int(os.getenv("PROOF_MAX_FUTURE_SKEW_SECONDS", "300")),
            max_image_pixels=int(os.getenv("MAX_IMAGE_PIXELS", "24000000")),
        )


def get_settings() -> Settings:
    return Settings.from_env()
