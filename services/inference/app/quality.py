"""Module B — image quality audit (FR-B1).

All checks are deterministic, explainable, and operate on the already privacy-gated
decoded image array. Any blocking failure prevents automated measurements and, by
Invariant 2, makes a `Routine Review` label impossible.
"""

from __future__ import annotations

from typing import Any

import numpy as np
from PIL import Image

MIN_WIDTH = 800
MIN_HEIGHT = 500

# Checks whose failure blocks automated measurement & Routine Review (Invariant 2).
BLOCKING_CHECKS = ("resolution", "blur", "glare", "grid_contrast", "clipping", "baseline_wander")

RECAPTURE_PROMPTS = {
    "resolution": "Image resolution is too low. Retake closer or upload the original scan.",
    "blur": "Image appears out of focus. Retake with the camera steady and parallel to the strip.",
    "glare": "Overhead glare obscures part of the strip. Retake without flash or direct overhead light.",
    "grid_contrast": "ECG grid contrast is too low to calibrate. Retake on a flat surface with even lighting.",
    "clipping": "Leads appear clipped at the image edge. Retake with the full 12-lead printout and rhythm strip in frame.",
    "skew": "Significant page skew detected. Straighten the strip or use the 4-corner deskew tool.",
    "baseline_wander": "Severe baseline wander detected. Flatten the strip and avoid uneven lighting.",
}


def _luminance(arr: np.ndarray) -> np.ndarray:
    return 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]


def _laplacian_variance(gray: np.ndarray, safe: np.ndarray | None = None) -> float:
    if gray.shape[0] < 5 or gray.shape[1] < 5:
        return 0.0
    g = gray[1:-1, 1:-1]
    lap = (
        -4.0 * g
        + gray[:-2, 1:-1]
        + gray[2:, 1:-1]
        + gray[1:-1, :-2]
        + gray[1:-1, 2:]
    )
    if safe is not None:
        inner = safe[1:-1, 1:-1]
        if int(inner.sum()) < 1000:
            return 0.0
        return float(lap[inner].var())
    return float(lap.var())


def _glare_fraction(arr: np.ndarray, redactions: np.ndarray | None = None) -> float:
    h, w = arr.shape[:2]
    y0, y1 = int(h * 0.10), max(int(h * 0.90), int(h * 0.10) + 1)
    x0, x1 = int(w * 0.05), max(int(w * 0.95), int(w * 0.05) + 1)
    central = arr[y0:y1, x0:x1]
    mn = central.min(axis=2)
    mx = central.max(axis=2)
    glare = (mn >= 250) & ((mx - mn) <= 8)
    if redactions is not None:
        visible = ~redactions[y0:y1, x0:x1]
        total = int(visible.sum())
        if total == 0:
            return 0.0
        return float((glare & visible).sum() / total)
    return float(glare.mean())


def _grid_contrast(arr: np.ndarray, gray: np.ndarray) -> float:
    # Exclude the dark waveform/trace; measure spread of paper + grid shades.
    region = gray[gray > 110]
    if region.size < 100:
        return 0.0
    p5 = float(np.percentile(region, 5))
    p95 = float(np.percentile(region, 95))
    return max(0.0, p95 - p5)


def _morph(mask: np.ndarray, iterations: int, mode: str) -> np.ndarray:
    for _ in range(iterations):
        padded = np.pad(mask, 1, mode="constant", constant_values=False)
        neighbours = (
            padded[1:-1, 1:-1],
            padded[:-2, 1:-1],
            padded[2:, 1:-1],
            padded[1:-1, :-2],
            padded[1:-1, 2:],
            padded[:-2, :-2],
            padded[:-2, 2:],
            padded[2:, :-2],
            padded[2:, 2:],
        )
        result = neighbours[0]
        for neighbour in neighbours[1:]:
            result = result & neighbour if mode == "erode" else result | neighbour
        mask = result
    return mask


def _redaction_mask(arr: np.ndarray) -> np.ndarray:
    """Locate solid saturated-black blocks, which are client-side redaction bars.

    Redaction boxes are legal, expected content in the privacy-first upload and
    are far thicker than an ECG trace. A morphological opening keeps only blobs
    at least 5x5 px of pure black, then dilates back over the antialiased or
    WebP-compressed boundary. Thin dark traces - including genuine border
    clipping - are preserved and still count toward the clipping check.
    """
    black = arr.max(axis=2) <= 8
    if not black.any():
        return np.zeros(black.shape, dtype=bool)
    core = _morph(black, 2, "erode")
    if not core.any():
        return np.zeros(black.shape, dtype=bool)
    return _morph(core, 5, "dilate")


def _clipping_metrics(gray: np.ndarray, redactions: np.ndarray) -> tuple[float, float]:
    dark = (gray < 95) & ~redactions
    band = 3
    edge_ratios = {
        "top": float(dark[:band, :].mean()),
        "bottom": float(dark[-band:, :].mean()),
        "left": float(dark[:, :band].mean()),
        "right": float(dark[:, -band:].mean()),
    }
    max_edge = max(edge_ratios.values())
    saturated_dark = float(((gray <= 5) & ~redactions).mean())
    return max_edge, saturated_dark


def _estimate_skew_deg(arr: np.ndarray, gray: np.ndarray) -> float:
    """Estimate page rotation from the orientation of periodic grid peaks in 2D FFT space."""
    r = arr[:, :, 0].astype(np.float64)
    g = arr[:, :, 1].astype(np.float64)
    grid = ((r - g > 12) & (arr[:, :, 0] > 140) & (gray > 110) & (gray < 248)).astype(np.float64)
    if grid.mean() < 0.01:
        return 0.0
    grid = grid - grid.mean()
    h, w = grid.shape
    spectrum = np.fft.fftshift(np.fft.fft2(grid))
    mag = np.abs(spectrum)
    fy = np.fft.fftshift(np.fft.fftfreq(h))[:, None]
    fx = np.fft.fftshift(np.fft.fftfreq(w))[None, :]
    radius = np.hypot(fx, fy)
    valid = (radius > 0.08) & (radius < 0.45) & (mag > 0)
    if valid.sum() < 50:
        return 0.0
    threshold = float(np.percentile(mag[valid], 99.0))
    sel = valid & (mag > threshold)
    if sel.sum() < 10:
        return 0.0
    angles = np.degrees(np.arctan2(fy, fx))
    offsets = ((angles[sel] + 45.0) % 90.0) - 45.0
    weights = mag[sel]
    # Grid peaks cluster tightly around a single offset modulo 90 degrees.
    hist, edges = np.histogram(offsets, bins=180, range=(-10.0, 10.0), weights=weights)
    peak = float((edges[int(np.argmax(hist))] + edges[int(np.argmax(hist)) + 1]) / 2.0)
    # Refine with weights near the peak.
    near = np.abs(offsets - peak) < 1.0
    if near.sum() > 0:
        peak = float(np.average(offsets[near], weights=weights[near]))
    if abs(peak) < 0.35:
        return 0.0
    # Spectrum rotates opposite to the on-page rotation sign; report the page rotation angle.
    return round(-peak, 1)


def _baseline_wander_ratio(gray: np.ndarray, redactions: np.ndarray | None = None) -> float:
    h, w = gray.shape
    # Focus on the bottom band where the rhythm strip sits (exclude lead rows/labels).
    top = int(h * 0.78)
    lower = gray[top:, :]
    dark = lower < 100
    if redactions is not None:
        dark = dark & ~redactions[top:, :]
    counts = dark.sum(axis=0)
    valid = (counts >= 1) & (counts <= 80)
    if valid.sum() < max(30, int(w * 0.25)):
        return 0.0
    ys = np.full(w, np.nan, dtype=np.float64)
    cols = np.where(valid)[0]
    for x in cols:
        rows = np.where(dark[:, x])[0]
        ys[x] = float(np.median(rows))
    # Interpolate small gaps then smooth.
    idx = np.arange(w)
    good = ~np.isnan(ys)
    ys = np.interp(idx, idx[good], ys[good])
    window = max(5, w // 30)
    kernel = np.ones(window) / window
    smooth = np.convolve(ys, kernel, mode="same")
    margin = window
    smooth = smooth[margin:-margin] if smooth.size > margin * 2 else smooth
    spread = float(np.percentile(smooth, 95) - np.percentile(smooth, 5))
    return spread / float(h)


def _check(status: str, message: str, **metrics: Any) -> dict[str, Any]:
    return {"status": status, "message": message, **metrics}


def audit_quality(arr: np.ndarray) -> dict[str, Any]:
    """Return a structured quality report for an RGB uint8 image array."""
    arr = np.asarray(arr, dtype=np.float64)
    h, w = arr.shape[:2]
    gray = _luminance(arr)
    redactions = _redaction_mask(arr)

    # 1. Resolution
    if w < MIN_WIDTH or h < MIN_HEIGHT:
        resolution = _check(
            "fail",
            f"Resolution {w}x{h} is below the minimum {MIN_WIDTH}x{MIN_HEIGHT}.",
            width=w,
            height=h,
        )
    else:
        resolution = _check("pass", f"Resolution {w}x{h} is adequate.", width=w, height=h)

    # 2. Blur — measure only the visible ECG; redaction edges must not inflate sharpness.
    safe = ~_morph(redactions, 2, "dilate")
    lap_var = _laplacian_variance(gray, safe)
    if lap_var < 55.0:
        blur = _check("fail", f"Sharpness too low (Laplacian variance {lap_var:.1f}).", laplacian_variance=round(lap_var, 2))
    elif lap_var < 110.0:
        blur = _check("warn", f"Moderately soft image (Laplacian variance {lap_var:.1f}).", laplacian_variance=round(lap_var, 2))
    else:
        blur = _check("pass", f"Sharpness adequate (Laplacian variance {lap_var:.1f}).", laplacian_variance=round(lap_var, 2))

    # 3. Glare — fraction of the visible (non-redacted) field, not the black bars.
    glare = _glare_fraction(arr, redactions)
    if glare > 0.08:
        glare_check = _check("fail", f"Glare covers {glare * 100:.1f}% of the central field.", glare_fraction=round(glare, 4))
    elif glare > 0.04:
        glare_check = _check("warn", f"Some glare ({glare * 100:.1f}%) detected.", glare_fraction=round(glare, 4))
    else:
        glare_check = _check("pass", "No significant glare detected.", glare_fraction=round(glare, 4))

    # 4. Grid contrast
    contrast = _grid_contrast(arr, gray)
    if contrast < 16.0:
        grid = _check("fail", f"Grid contrast too low ({contrast:.1f} levels).", contrast=round(contrast, 2))
    elif contrast < 26.0:
        grid = _check("warn", f"Grid contrast marginal ({contrast:.1f} levels).", contrast=round(contrast, 2))
    else:
        grid = _check("pass", f"Grid contrast adequate ({contrast:.1f} levels).", contrast=round(contrast, 2))

    # 5. Clipping
    max_edge, saturated_dark = _clipping_metrics(gray, redactions)
    if max_edge > 0.012 or saturated_dark > 0.08:
        clipping = _check(
            "fail",
            "Waveform appears clipped at the image border.",
            border_dark_ratio=round(max_edge, 4),
            saturated_dark_fraction=round(saturated_dark, 4),
        )
    elif max_edge > 0.004:
        clipping = _check(
            "warn",
            "Trace approaches the image border; confirm leads are not cut off.",
            border_dark_ratio=round(max_edge, 4),
            saturated_dark_fraction=round(saturated_dark, 4),
        )
    else:
        clipping = _check(
            "pass",
            "No border clipping detected.",
            border_dark_ratio=round(max_edge, 4),
            saturated_dark_fraction=round(saturated_dark, 4),
        )

    # 6. Skew
    skew_deg = _estimate_skew_deg(arr, gray)
    if abs(skew_deg) > 6.0:
        skew = _check("fail", f"Severe page skew ({skew_deg:.1f}°).", skew_deg=skew_deg)
    elif abs(skew_deg) > 1.5:
        skew = _check("warn", f"Page skew of {skew_deg:.1f}° detected.", skew_deg=skew_deg)
    else:
        skew = _check("pass", "Page alignment acceptable.", skew_deg=skew_deg)

    # 7. Baseline wander
    wander = _baseline_wander_ratio(gray, redactions)
    if wander > 0.15:
        wander_check = _check("fail", f"Severe baseline wander ({wander * 100:.1f}% of height).", wander_ratio=round(wander, 4))
    elif wander > 0.06:
        wander_check = _check("warn", f"Baseline wander detected ({wander * 100:.1f}% of height).", wander_ratio=round(wander, 4))
    else:
        wander_check = _check("pass", "Baseline stability acceptable.", wander_ratio=round(wander, 4))

    checks = {
        "resolution": resolution,
        "blur": blur,
        "glare": glare_check,
        "grid_contrast": grid,
        "clipping": clipping,
        "skew": skew,
        "baseline_wander": wander_check,
    }

    blocking_failures = [
        name for name in BLOCKING_CHECKS if checks[name]["status"] == "fail"
    ]
    issues = []
    for name, check in checks.items():
        if check["status"] in ("warn", "fail"):
            severity = "fail" if check["status"] == "fail" else "warn"
            issues.append(
                {
                    "code": name,
                    "severity": severity,
                    "message": RECAPTURE_PROMPTS[name] if severity == "fail" else check["message"],
                    "detail": check["message"],
                }
            )

    if any(c["status"] == "fail" for c in checks.values()):
        status = "fail"
    elif any(c["status"] == "warn" for c in checks.values()):
        status = "warn"
    else:
        status = "pass"

    recapture_prompts = [
        RECAPTURE_PROMPTS[name]
        for name, check in checks.items()
        if check["status"] == "fail"
    ]

    return {
        "status": status,
        "checks": checks,
        "blocking_failures": blocking_failures,
        "issues": issues,
        "recapture_prompts": recapture_prompts,
        "metrics": {
            "laplacian_variance": round(lap_var, 2),
            "glare_fraction": round(glare, 4),
            "grid_contrast": round(contrast, 2),
            "border_dark_ratio": round(max_edge, 4),
            "saturated_dark_fraction": round(saturated_dark, 4),
            "skew_deg": skew_deg,
            "baseline_wander_ratio": round(wander, 4),
        },
    }
