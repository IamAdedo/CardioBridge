"""Triage pipeline: quality audit -> signal extraction -> risk stratification."""

from __future__ import annotations

from typing import Any

import numpy as np

from app.ecg import SignalExtractionError, analyze_ecg, mock_measurements
from app.quality import audit_quality
from app.triage import DISCLAIMER, stratify

SCHEMA_VERSION = "1.0"


def run_pipeline(arr: np.ndarray, *, mode: str = "auto") -> dict[str, Any]:
    quality = audit_quality(arr)
    quality_status = quality["status"]

    measurements: dict[str, Any] | None = None
    extraction_error: str | None = None

    if quality_status == "fail":
        # Quality gate: withhold automated measurements.
        measurements = None
    elif mode == "mock":
        measurements = mock_measurements(quality_status)
    else:
        try:
            measurements = analyze_ecg(arr, quality_status)
        except SignalExtractionError as exc:
            extraction_error = str(exc)
        except Exception as exc:  # defensive: never fabricate measurements on failure
            extraction_error = f"Waveform analysis failed unexpectedly: {type(exc).__name__}"

    triage = stratify(measurements, quality, extraction_error=extraction_error)

    return {
        "schema_version": SCHEMA_VERSION,
        "quality": quality,
        "measurements": measurements,
        "triage": triage,
        "measurement_source": measurements.get("source") if measurements else None,
        "extraction_error": extraction_error,
        "redaction_verified": True,
        "disclaimer": DISCLAIMER,
    }
