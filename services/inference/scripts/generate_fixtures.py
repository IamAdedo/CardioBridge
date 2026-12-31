"""Deterministic synthetic 12-lead ECG strip generator for tests and demo seeds.

Produces clean, privacy-safe synthetic strips with known ground-truth parameters.
Usage: python scripts/generate_fixtures.py [output_dir]
"""

from __future__ import annotations

import argparse
import math
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont, PngImagePlugin

W, H = 1600, 1000
PX_PER_MM = 4
PX_PER_SEC = 25 * PX_PER_MM  # 100 px/s
MV_TO_PX = 10 * PX_PER_MM  # 40 px/mV

MARGIN_X0, MARGIN_X1 = 96, 1536
LEAD_Y0, LEAD_Y1 = 60, 720
COL_W = (MARGIN_X1 - MARGIN_X0) // 4
ROW_H = (LEAD_Y1 - LEAD_Y0) // 3
RHYTHM_BASELINE = 870
ROW_BASELINES = [LEAD_Y0 + int(ROW_H * 0.59) + i * ROW_H for i in range(3)]

# Standard 3x4 layout
LAYOUT = [
    ["I", "aVR", "V1", "V4"],
    ["II", "aVL", "V2", "V5"],
    ["III", "aVF", "V3", "V6"],
]

PRECORDIAL = {
    "V1": {"r": 0.30, "s": 1.05, "t": -0.15},
    "V2": {"r": 0.45, "s": 0.95, "t": 0.45},
    "V3": {"r": 0.80, "s": 0.55, "t": 0.80},
    "V4": {"r": 1.00, "s": 0.20, "t": 1.00},
    "V5": {"r": 0.90, "s": 0.10, "t": 0.90},
    "V6": {"r": 0.78, "s": 0.05, "t": 0.80},
}

PAPER = (252, 247, 244)
GRID_MINOR = (245, 210, 208)
GRID_MAJOR = (231, 158, 158)
TRACE = (28, 32, 38)
LABEL = (80, 86, 96)


def _sigmoid(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, -30, 30)
    return 1.0 / (1.0 + np.exp(-x))


def _gauss(t: np.ndarray, mu: float, sigma: float) -> np.ndarray:
    return np.exp(-0.5 * ((t - mu) / sigma) ** 2)


def _limb_scale(lead: str, axis_deg: float) -> float:
    theta = math.radians(axis_deg)
    if lead == "I":
        return math.cos(theta)
    if lead == "II":
        return math.cos(theta - math.radians(60))
    if lead == "III":
        return math.cos(theta - math.radians(120))
    if lead == "aVR":
        return math.cos(theta + math.radians(150))
    if lead == "aVL":
        return math.cos(theta + math.radians(30))
    if lead == "aVF":
        return math.cos(theta - math.radians(90))
    return 1.0


def _lead_profile(lead: str, axis_deg: float) -> dict[str, float]:
    if lead in PRECORDIAL:
        p = PRECORDIAL[lead]
        return {"r": p["r"], "s": p["s"], "q": -0.08 * p["r"], "p": 0.8 * p["r"], "t": p["t"]}
    scale = _limb_scale(lead, axis_deg)
    return {"r": scale, "s": scale, "q": scale, "p": scale, "t": scale}


def _beat_times(duration: float, hr: float, rhythm: str, seed: int) -> list[float]:
    rng = np.random.default_rng(seed)
    rr_mean = 60.0 / hr
    times: list[float] = []
    t = 0.45
    i = 0
    while t < duration + 0.6:
        times.append(t)
        if rhythm == "af":
            rr = rr_mean * float(rng.uniform(0.74, 1.32))
        elif rhythm == "normal":
            rr = rr_mean * (1.0 + 0.012 * math.sin(i * 1.7))
        else:
            rr = rr_mean
        t += rr
        i += 1
    # include one beat just before t=0 for smooth strip boundary
    return [-0.55] + times


def _waveform(t: np.ndarray, lead: str, params: dict[str, Any], times: list[float]) -> np.ndarray:
    profile = _lead_profile(lead, params["axis"])
    p_amp = params.get("p_amp", 0.12) * profile["p"] if params.get("p_present", True) else 0.0
    qrs = params["qrs"]
    pr = params["pr"]
    qt = params["qt"]
    qrs_onset = -qrs / 2.0
    p_sigma = 80.0 / 6.0 / 1000.0
    p_center = qrs_onset - pr + 2.5 * p_sigma
    q_center = qrs_onset + 0.18 * qrs
    s_center = qrs_onset + 0.82 * qrs
    t_width = params.get("t_width", 0.16)
    t_sigma = t_width / 6.0
    t_center = qrs_onset + qt - 2.5 * t_sigma
    st_level = params.get("st_level", 0.0)
    if lead not in params.get("st_leads", {"II", "III", "aVF"}):
        st_level = 0.0
    st_scale = profile["t"] if lead in PRECORDIAL else _limb_scale(lead, params["axis"])

    total = np.zeros_like(t)
    rng = np.random.default_rng(params["noise_seed"])
    for bt in times:
        tau = t - bt
        total += p_amp * _gauss(tau, p_center, p_sigma)
        total += (-0.12 * profile["q"]) * _gauss(tau, q_center, 0.08 * qrs)
        total += (1.05 * profile["r"]) * _gauss(tau, 0.0, 0.16 * qrs)
        total += (-0.22 * profile["s"]) * _gauss(tau, s_center, 0.11 * qrs)
        total += (params.get("t_amp", 0.32) * profile["t"]) * _gauss(tau, t_center, t_sigma)
        if st_level:
            j = qrs_onset + qrs
            plat_end = t_center - 1.2 * t_sigma
            k = 0.010
            total += st_level * st_scale * (_sigmoid((tau - j) / k) - _sigmoid((tau - plat_end) / k))
    # Small baseline noise across the strip
    total += rng.normal(0.0, 0.006, size=t.shape)
    if params.get("rhythm") == "af":
        fib = (
            0.028 * np.sin(2 * math.pi * 5.3 * t + 0.4)
            + 0.02 * np.sin(2 * math.pi * 6.8 * t + 1.3)
            + 0.018 * np.sin(2 * math.pi * 4.4 * t + 2.1)
        )
        total += fib
    return total


def _grid_colors(variant: str) -> tuple[tuple[int, int, int], tuple[int, int, int], tuple[int, int, int]]:
    if variant == "low_contrast":
        return (250, 247, 246), (246, 238, 237), (243, 233, 232)
    return PAPER, GRID_MINOR, GRID_MAJOR


def _font(size: int = 18) -> ImageFont.ImageFont:
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def render_strip(
    *,
    hr: float = 72,
    rhythm: str = "normal",
    pr: float = 0.16,
    qrs: float = 0.092,
    qt: float = 0.39,
    axis: float = 60,
    st_level: float = 0.0,
    t_amp: float = 0.32,
    t_width: float = 0.16,
    p_present: bool = True,
    p_amp: float = 0.12,
    grid_variant: str = "normal",
    clipped: bool = False,
    glare: bool = False,
    blur: float = 0.0,
    skew_deg: float = 0.0,
    wander_amp_px: float = 0.0,
    noise_seed: int = 42,
    exif_metadata: bool = False,
) -> Image.Image:
    paper, minor, major = _grid_colors(grid_variant)
    img = Image.new("RGB", (W, H), paper)
    draw = ImageDraw.Draw(img)

    # Grid: 1 mm minor boxes, 5 mm major boxes.
    for x in range(40, W - 39, PX_PER_MM):
        is_major = ((x - 40) // PX_PER_MM) % 5 == 0
        draw.line([(x, 30), (x, H - 30)], fill=major if is_major else minor, width=2 if is_major else 1)
    for y in range(30, H - 29, PX_PER_MM):
        is_major = ((y - 30) // PX_PER_MM) % 5 == 0
        draw.line([(40, y), (W - 40, y)], fill=major if is_major else minor, width=2 if is_major else 1)

    params: dict[str, Any] = {
        "hr": hr,
        "rhythm": rhythm,
        "pr": pr,
        "qrs": qrs,
        "qt": qt,
        "axis": axis,
        "st_level": st_level,
        "st_leads": {"II", "III", "aVF"},
        "t_amp": t_amp,
        "t_width": t_width,
        "p_present": p_present,
        "p_amp": p_amp,
        "noise_seed": noise_seed,
    }

    font = _font(18)

    # 3x4 lead cells
    duration_cell = COL_W / PX_PER_SEC
    for row in range(3):
        for col in range(4):
            lead = LAYOUT[row][col]
            cx0 = MARGIN_X0 + col * COL_W
            cy0 = LEAD_Y0 + row * ROW_H
            baseline = ROW_BASELINES[row]
            draw.text((cx0 + 10, cy0 + 8), lead, fill=LABEL, font=font)
            if clipped and col == 0:
                # Lead waveforms run off the left paper edge; the first QRS is cut by the border.
                xs = np.arange(0, cx0 + COL_W)
                t_vals = xs / PX_PER_SEC
                rr = 60.0 / hr
                times = [i * rr for i in range(0, 8)]
                mv = _waveform(t_vals, lead, params, times)
                ys = baseline - mv * MV_TO_PX
                points = [(int(x), float(ys[i])) for i, x in enumerate(xs)]
            elif clipped and col == 3:
                # Lead waveforms run off the right paper edge; the last QRS is cut by the border.
                xs = np.arange(cx0, W)
                t_vals = (xs - (W - 1)) / PX_PER_SEC
                rr = 60.0 / hr
                times = [i * rr for i in range(-8, 1)]
                mv = _waveform(t_vals, lead, params, times)
                ys = baseline - mv * MV_TO_PX
                points = [(int(x), float(ys[i])) for i, x in enumerate(xs)]
            else:
                t_vals = np.arange(COL_W, dtype=np.float64) / PX_PER_SEC
                times = _beat_times(duration_cell, hr, rhythm, noise_seed)
                mv = _waveform(t_vals, lead, params, times)
                ys = baseline - mv * MV_TO_PX
                points = [(cx0 + i, float(ys[i])) for i in range(COL_W)]
            draw.line(points, fill=TRACE, width=2, joint="curve")

    # Bottom rhythm strip (lead II, full width)
    duration_strip = (MARGIN_X1 - MARGIN_X0) / PX_PER_SEC
    t_vals = np.arange(MARGIN_X1 - MARGIN_X0, dtype=np.float64) / PX_PER_SEC
    times = _beat_times(duration_strip, hr, rhythm, noise_seed)
    mv = _waveform(t_vals, "II", params, times)
    rhythm_baseline = H - 2 if clipped else RHYTHM_BASELINE
    if wander_amp_px:
        wander = wander_amp_px * np.sin(2 * math.pi * 0.42 * t_vals + 0.3)
    else:
        wander = 0.0
    ys_strip = rhythm_baseline - mv * MV_TO_PX + wander
    if clipped:
        ys_strip = np.minimum(ys_strip, H - 1.0)
    draw.text((MARGIN_X0 + 6, 725), "II (rhythm strip)", fill=LABEL, font=font)
    points = [(MARGIN_X0 + i, float(ys_strip[i])) for i in range(t_vals.size)]
    draw.line(points, fill=TRACE, width=2, joint="curve")

    if glare:
        draw.ellipse([620, 330, 1080, 670], fill=(255, 255, 255))
    if blur > 0:
        img = img.filter(ImageFilter.GaussianBlur(radius=blur))
    if skew_deg:
        img = img.rotate(skew_deg, resample=Image.Resampling.NEAREST, expand=False, fillcolor=paper)
    return img


def _add_metadata_png(img: Image.Image, path: Path) -> None:
    info = PngImagePlugin.PngInfo()
    info.add_text("PatientName", "Test Patient PII")
    info.add_text("HospitalID", "HOSP-12345")
    exif = Image.Exif()
    exif[0x010F] = "TestCamera"
    exif[0x0132] = "2026:12:27 10:00:00"
    img.save(path, format="PNG", pnginfo=info, exif=exif.tobytes())


def _add_metadata_jpg(img: Image.Image, path: Path) -> None:
    exif = Image.Exif()
    exif[0x010F] = "TestCamera"
    exif[0x0132] = "2026:12:27 10:00:00"
    img.save(path, format="JPEG", quality=85, exif=exif.tobytes())


def generate_all(output_dir: Path) -> dict[str, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    fixtures: dict[str, Path] = {}

    def save(name: str, img: Image.Image) -> None:
        path = output_dir / name
        img.save(path, format="PNG", optimize=True)
        fixtures[name] = path

    normal = render_strip()
    save("normal_sinus.png", normal)
    save(
        "af_irregular.png",
        render_strip(hr=112, rhythm="af", pr=0.16, qrs=0.088, qt=0.31, t_amp=0.28, p_present=False, noise_seed=7),
    )
    save(
        "urgent_stemi.png",
        render_strip(hr=96, pr=0.16, qrs=0.096, qt=0.35, st_level=0.25, t_amp=0.30, noise_seed=11),
    )
    save(
        "artifact_clipped.png",
        render_strip(hr=74, clipped=True, noise_seed=13),
    )
    save("blurred.png", render_strip(blur=4.5))
    save("low_contrast.png", render_strip(grid_variant="low_contrast"))
    save("glare.png", render_strip(glare=True))
    save("skewed.png", render_strip(skew_deg=3.0))
    save("baseline_wander.png", render_strip(wander_amp_px=95))
    save("exif_metadata.png", render_strip())  # overwritten below with metadata
    _add_metadata_png(normal, fixtures["exif_metadata.png"])
    _add_metadata_jpg(normal, output_dir / "exif_metadata.jpg")
    fixtures["exif_metadata.jpg"] = output_dir / "exif_metadata.jpg"
    return fixtures


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("output_dir", nargs="?", default=str(Path(__file__).resolve().parents[3] / "fixtures"))
    args = parser.parse_args()
    out = generate_all(Path(args.output_dir))
    for name, path in sorted(out.items()):
        print(f"{name}: {path} ({path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
