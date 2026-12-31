"""Deterministic ECG trace extraction and interval measurement.

This is a transparent image-analysis baseline for the MVP (not a trained model):
  1. Calibrate pixels/mm from the periodic ECG grid.
  2. Extract the rhythm-strip waveform from the lower band via dark-trace tracking.
  3. Detect R peaks and measure HR, RR irregularity, P waves (PR), QRS width,
     QT/QTc, ST deviation and T-wave amplitude.
  4. Estimate frontal axis from QRS net deflection in leads I and aVF in a
     standard 3x4 layout.

Every measurement carries an explicit confidence band. Clinicians must verify.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np

from app.quality import _luminance, _redaction_mask


class SignalExtractionError(RuntimeError):
    pass


CONFIDENCE_ORDER = ("low", "medium", "high")


def _downgrade(confidence: str) -> str:
    idx = CONFIDENCE_ORDER.index(confidence) if confidence in CONFIDENCE_ORDER else 0
    return CONFIDENCE_ORDER[max(0, idx - 1)]


def _median_filter(values: np.ndarray, window: int = 3) -> np.ndarray:
    if values.size < window or window < 3:
        return values.copy()
    half = window // 2
    padded = np.pad(values, (half, half), mode="edge")
    out = np.empty_like(values, dtype=np.float64)
    for i in range(values.size):
        out[i] = np.median(padded[i : i + window])
    return out


def _moving_average(values: np.ndarray, window: int) -> np.ndarray:
    if window <= 1 or values.size < window:
        return values.astype(np.float64, copy=True)
    kernel = np.ones(window, dtype=np.float64) / window
    return np.convolve(values, kernel, mode="same")


def _rolling_median(values: np.ndarray, window: int) -> np.ndarray:
    if window <= 1 or values.size == 0:
        return values.astype(np.float64, copy=True)
    half = window // 2
    padded = np.pad(values, (half, half), mode="edge")
    out = np.empty(values.size, dtype=np.float64)
    for i in range(values.size):
        out[i] = np.median(padded[i : i + window])
    return out


def _grid_mask(arr: np.ndarray, gray: np.ndarray) -> np.ndarray:
    r = arr[:, :, 0]
    g = arr[:, :, 1]
    return (r - g > 12) & (r > 140) & (gray > 110) & (gray < 248)


def _estimate_px_per_mm(arr: np.ndarray, gray: np.ndarray) -> tuple[float, str]:
    mask = _grid_mask(arr, gray)
    h, w = mask.shape
    crop = mask[int(h * 0.06) : int(h * 0.94), int(w * 0.06) : int(w * 0.94)]
    if crop.size == 0 or crop.mean() < 0.003:
        return 4.0, "low"
    profile = crop.mean(axis=0)
    profile = profile - profile.mean()
    denom = float(np.dot(profile, profile))
    if denom <= 1e-9:
        return 4.0, "low"

    best_lag = None
    best_val = 0.0
    for lag in range(2, 13):
        if lag >= profile.size:
            break
        ac = float(np.dot(profile[:-lag], profile[lag:]) / denom)
        left = ac
        if lag > 2:
            prev = float(np.dot(profile[: -(lag - 1)], profile[lag - 1 :]) / denom)
            left = prev
        nxt = float(np.dot(profile[: -(lag + 1)], profile[lag + 1 :]) / denom) if lag + 1 < profile.size else 0.0
        if ac >= left and ac >= nxt and ac > 0.12:
            if best_lag is None or ac > best_val:
                # Prefer the smallest strong periodicity (minor 1 mm boxes).
                if best_lag is None or lag < best_lag or ac > best_val * 1.6:
                    best_lag, best_val = lag, ac
    if best_lag is not None and 2 <= best_lag <= 10:
        return float(best_lag), "high" if best_val > 0.35 else "medium"

    # Fallback: peak spacing from column projection.
    threshold = 0.45 * float(profile.max()) if profile.max() > 0 else 0.0
    peaks = []
    for i in range(1, profile.size - 1):
        if profile[i] >= threshold and profile[i] >= profile[i - 1] and profile[i] > profile[i + 1]:
            if not peaks or i - peaks[-1] >= 2:
                peaks.append(i)
    if len(peaks) >= 8:
        diffs = np.diff(peaks).astype(float)
        spacing = float(np.median(diffs))
        if 15 <= spacing <= 26:
            spacing /= 5.0
        elif 7 <= spacing <= 13:
            spacing /= 2.0
        if 2 <= spacing <= 10:
            return round(spacing, 2), "medium"
    return 4.0, "low"


def _extract_trace(
    dark: np.ndarray,
    baseline_row: int,
    band_top: int,
    band_bottom: int,
    x_start: int,
    x_end: int,
) -> tuple[np.ndarray, np.ndarray]:
    band_top = max(0, band_top)
    band_bottom = min(dark.shape[0] - 1, band_bottom)
    xs = np.arange(x_start, x_end)
    ys = np.empty(xs.size, dtype=np.float64)
    found = np.zeros(xs.size, dtype=bool)
    prev_y = float(baseline_row)

    for idx, x in enumerate(xs):
        rows = np.where(dark[band_top : band_bottom + 1, x])[0] + band_top
        if rows.size == 0:
            ys[idx] = prev_y
            continue
        splits = np.where(np.diff(rows) > 1)[0] + 1
        groups = np.split(rows, splits)
        best_center = None
        best_dist = 1e9
        for grp in groups:
            center = float(grp.mean())
            dist = abs(center - prev_y)
            if dist < best_dist:
                best_dist = dist
                best_center = center
        if best_center is not None and best_dist <= 60.0:
            ys[idx] = best_center
            prev_y = best_center
            found[idx] = True
        else:
            ys[idx] = prev_y
    return ys, found


def _find_r_peaks(signal: np.ndarray, fs: float) -> np.ndarray:
    if signal.size < 10:
        return np.array([], dtype=int)
    p995 = float(np.percentile(signal, 99.5))
    threshold = max(0.22, 0.42 * p995)
    candidates: list[int] = []
    for i in range(1, signal.size - 1):
        if signal[i] >= signal[i - 1] and signal[i] > signal[i + 1] and signal[i] > threshold:
            candidates.append(i)
    if not candidates:
        return np.array([], dtype=int)
    # Greedy tallest-first selection with refractory period.
    min_dist = max(1, int(round(0.24 * fs)))
    order = sorted(candidates, key=lambda i: signal[i], reverse=True)
    accepted: list[int] = []
    for i in order:
        if all(abs(i - j) >= min_dist for j in accepted):
            accepted.append(i)
    accepted.sort()
    return np.array(accepted, dtype=int)


def _measure_beat(
    signal: np.ndarray,
    r_index: int,
    fs: float,
    ms_per_px: float,
    prev_r: int | None,
    next_r: int | None,
) -> dict[str, Any]:
    n = signal.size
    lo_qrs = max(0, r_index - int(round(0.12 * fs)))
    hi_qrs = min(n - 1, r_index + int(round(0.14 * fs)))
    seg = signal[lo_qrs : hi_qrs + 1]
    if seg.size < 3:
        return {}
    deriv = np.gradient(seg)
    env = _moving_average(np.abs(deriv), max(3, int(round(0.02 * fs)) | 1))
    peak_env_idx = int(np.argmax(env))
    peak_env = float(env[peak_env_idx])
    if peak_env <= 1e-6:
        return {}
    thr = 0.20 * peak_env
    above = env >= thr
    # Contiguous QRS energy run containing the peak envelope sample.
    left = peak_env_idx
    while left > 0 and above[left - 1]:
        left -= 1
    right = peak_env_idx
    while right < env.size - 1 and above[right + 1]:
        right += 1
    qrs_onset_idx = lo_qrs + left
    qrs_offset_idx = lo_qrs + right

    # Isoelectric reference immediately before QRS (PR segment).
    iso_start = max(0, qrs_onset_idx - int(round(0.04 * fs)))
    iso_end = max(iso_start + 1, qrs_onset_idx - 1)
    iso = float(np.median(signal[iso_start:iso_end]))

    # P wave: window before QRS onset, bounded by previous T wave.
    p_window_start = qrs_onset_idx - int(round(0.28 * fs))
    if prev_r is not None:
        p_window_start = max(p_window_start, prev_r + int(round(0.36 * fs)))
    p_window_end = qrs_onset_idx - int(round(0.045 * fs))
    p_present = False
    p_onset = None
    p_amp = None
    if p_window_end - p_window_start >= 3:
        p_seg = signal[p_window_start : p_window_end + 1]
        p_peak_rel = int(np.argmax(p_seg))
        p_peak_val = float(p_seg[p_peak_rel])
        p_window_median = float(np.median(p_seg))
        p_amp = p_peak_val - iso
        if p_amp > 0.062 and (p_peak_val - p_window_median) > 0.04:
            p_present = True
            p_peak_idx = p_window_start + p_peak_rel
            onset_thr = iso + 0.12 * p_amp
            j = p_peak_idx
            max_back = max(p_window_start, p_peak_idx - int(round(0.09 * fs)))
            while j > max_back and signal[j] > onset_thr:
                j -= 1
            p_onset = j

    # T wave: search after QRS offset.
    t_search_start = qrs_offset_idx + int(round(0.03 * fs))
    t_search_end = min(
        n - 2,
        r_index + int(round(0.55 * fs)),
        (next_r - int(round(0.06 * fs))) if next_r is not None else n - 2,
    )
    t_amp = None
    t_offset = None
    t_on = None
    if t_search_end - t_search_start >= 3:
        t_seg = signal[t_search_start : t_search_end + 1] - iso
        # Prefer positive T wave (normal in lead II), fall back to dominant absolute wave.
        t_peak_rel_pos = int(np.argmax(t_seg))
        if t_seg[t_peak_rel_pos] >= 0.08:
            t_peak_rel = t_peak_rel_pos
        else:
            t_peak_rel = int(np.argmax(np.abs(t_seg)))
        t_peak_idx = t_search_start + t_peak_rel
        t_amp = float(signal[t_peak_idx] - iso)
        if abs(t_amp) > 0.05:
            off_thr = 0.12 * abs(t_amp)
            j = t_peak_idx
            max_right = min(t_search_end, t_peak_idx + int(round(0.22 * fs)))
            while j < max_right and abs(signal[j] - iso) > off_thr:
                j += 1
            t_offset = j
            j = t_peak_idx
            max_left = max(t_search_start, t_peak_idx - int(round(0.22 * fs)))
            while j > max_left and abs(signal[j] - iso) > off_thr:
                j -= 1
            t_on = j

    # ST deviation at J + 60 ms.
    qrs_dur_sec = (qrs_offset_idx - qrs_onset_idx) / fs
    st_idx = qrs_offset_idx + int(round(0.06 * fs))
    st_dev = None
    if st_idx < n:
        st_dev = float(signal[st_idx] - iso)

    return {
        "qrs_onset_idx": qrs_onset_idx,
        "qrs_offset_idx": qrs_offset_idx,
        "qrs_ms": (qrs_offset_idx - qrs_onset_idx) * ms_per_px,
        "iso": iso,
        "p_present": p_present,
        "p_amp": p_amp,
        "p_onset_idx": p_onset,
        "pr_ms": ((qrs_onset_idx - p_onset) * ms_per_px) if p_onset is not None else None,
        "t_amp": t_amp,
        "t_offset_idx": t_offset,
        "t_on_idx": t_on,
        "qt_ms": ((t_offset - qrs_onset_idx) * ms_per_px) if t_offset is not None else None,
        "t_width_ms": ((t_offset - t_on) * ms_per_px) if (t_offset is not None and t_on is not None) else None,
        "st_deviation_mv": st_dev,
        "qrs_duration_sec": qrs_dur_sec,
    }


def _extract_lead_net(
    arr: np.ndarray,
    gray: np.ndarray,
    row: int,
    col: int,
    redactions: np.ndarray | None = None,
) -> float | None:
    """Extract a lead cell from a standard 3x4 layout and return net QRS deflection in mV."""
    h, w = gray.shape
    x0 = int(w * 0.06)
    x1 = int(w * 0.96)
    y0 = int(h * 0.06)
    y1 = int(h * 0.72)
    cell_w = (x1 - x0) / 4.0
    cell_h = (y1 - y0) / 3.0
    cx0 = int(x0 + col * cell_w) + 4
    cx1 = int(x0 + (col + 1) * cell_w) - 4
    cy0 = int(y0 + row * cell_h) + 4
    cy1 = int(y0 + (row + 1) * cell_h) - 4
    if cx1 - cx0 < 40 or cy1 - cy0 < 30:
        return None
    cell_gray = gray[cy0:cy1, cx0:cx1]
    dark = cell_gray < 110
    if redactions is not None:
        dark = dark & ~redactions[cy0:cy1, cx0:cx1]
    row_counts = dark.sum(axis=1)
    if row_counts.max() < 10:
        return None
    baseline = int(np.argmax(row_counts))
    band = max(12, int(cell_h * 0.38))
    ys, found = _extract_trace(
        dark,
        baseline_row=baseline,
        band_top=baseline - band,
        band_bottom=baseline + band,
        x_start=0,
        x_end=dark.shape[1],
    )
    if found.sum() < max(20, dark.shape[1] * 0.25):
        return None
    idx = np.where(found)[0]
    ys = ys[idx[0] : idx[-1] + 1]
    ys = _median_filter(ys, 3)
    baseline_est = float(np.median(ys))
    amp_px = baseline_est - ys
    # Positive and negative extremes relative to baseline.
    upper = float(np.percentile(amp_px, 99.5))
    lower = float(np.percentile(amp_px, 0.5))
    net_px = upper + lower
    return net_px  # caller converts using mv_per_px


def _robust_intervals(samples: list[float], fallback: float | None = None) -> float | None:
    if not samples:
        return fallback
    return float(np.median(samples))


def _measurement(
    value: float | None,
    unit: str,
    ci_half: float,
    confidence: str,
    quality_status: str,
    note: str | None = None,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    conf = confidence
    width = ci_half
    if quality_status == "warn":
        conf = _downgrade(conf)
        width *= 1.5
    if value is None:
        result: dict[str, Any] = {
            "value": None,
            "unit": unit,
            "ci_low": None,
            "ci_high": None,
            "confidence": "low",
        }
        if note:
            result["note"] = note
        if extra:
            result.update(extra)
        return result
    value_r = round(float(value), 1)
    result = {
        "value": value_r,
        "unit": unit,
        "ci_low": round(float(value) - width, 1),
        "ci_high": round(float(value) + width, 1),
        "confidence": conf,
    }
    if note:
        result["note"] = note
    if extra:
        result.update(extra)
    return result


def mock_measurements(quality_status: str = "pass") -> dict[str, Any]:
    """Deterministic mock adapter for local TDD / UI work (never claims real analysis)."""
    return {
        "source": "mock_adapter",
        "calibration": {"px_per_mm": 4.0, "ms_per_px": 10.0, "mv_per_px": 0.025, "confidence": "high"},
        "intervals": {
            "hr_bpm": _measurement(72.0, "bpm", 2.0, "high", quality_status),
            "pr_ms": _measurement(160.0, "ms", 12.0, "high", quality_status),
            "qrs_ms": _measurement(92.0, "ms", 8.0, "high", quality_status),
            "qt_ms": _measurement(390.0, "ms", 14.0, "high", quality_status),
            "qtc_bazett_ms": _measurement(407.0, "ms", 16.0, "high", quality_status, note="Bazett formula: QT / sqrt(RR)"),
            "qtc_fridericia_ms": _measurement(402.0, "ms", 16.0, "high", quality_status, note="Fridericia formula: QT / cbrt(RR)"),
            "axis_deg": _measurement(60.0, "deg", 15.0, "medium", quality_status, note="Estimated from leads I and aVF"),
        },
        "features": {
            "beats_detected": 12,
            "rr_cv": 0.02,
            "irregular_rr": False,
            "p_waves_present": True,
            "st_deviation_mv": 0.0,
            "t_amplitude_mv": 0.32,
            "t_width_ms": 150.0,
            "axis_confidence": "medium",
            "mock": True,
        },
    }


def analyze_ecg(arr: np.ndarray, quality_status: str = "pass") -> dict[str, Any]:
    arr_f = np.asarray(arr, dtype=np.float64)
    h, w = arr_f.shape[:2]
    gray = _luminance(arr_f)

    px_per_mm, cal_conf = _estimate_px_per_mm(arr_f, gray)
    ms_per_px = 40.0 / px_per_mm
    mv_per_px = 0.1 / px_per_mm
    fs = 1000.0 / ms_per_px  # samples per second

    # Ignore client-side redaction bars when locating and tracing the waveform;
    # otherwise a black footer strip would be mistaken for the rhythm strip.
    redactions = _redaction_mask(arr_f)

    # Locate rhythm strip baseline row in the bottom band (below the 3 lead rows).
    dark = (gray < 105) & ~redactions
    lower_start = int(h * 0.72)
    lower_dark = dark[lower_start:, :]
    if lower_dark.size == 0 or lower_dark.sum() < 30:
        raise SignalExtractionError("No waveform trace detected in the lower rhythm strip region.")
    row_counts = lower_dark.sum(axis=1)
    baseline_row = lower_start + int(np.argmax(row_counts))
    band_top = baseline_row - int(h * 0.12)
    band_bottom = baseline_row + int(h * 0.09)
    ys_raw, found = _extract_trace(
        dark,
        baseline_row=baseline_row,
        band_top=band_top,
        band_bottom=band_bottom,
        x_start=0,
        x_end=w,
    )
    if found.sum() < max(60, int(w * 0.3)):
        raise SignalExtractionError("Unable to trace the rhythm strip reliably.")

    idx = np.where(found)[0]
    start, end = int(idx[0]), int(idx[-1]) + 1
    ys = ys_raw[start:end]
    xs = np.arange(start, end, dtype=np.float64)
    good = np.isfinite(ys)
    if good.sum() < 10:
        raise SignalExtractionError("Rhythm strip trace is fragmented.")
    ys = np.interp(np.arange(ys.size), np.where(good)[0], ys[good])
    ys = _median_filter(ys, 3)

    baseline_est = float(np.median(ys))
    amp_raw = (baseline_est - ys) * mv_per_px
    # Remove slow baseline wander with a 1.0 s rolling median.
    win = max(15, int(round(1.0 * fs)))
    baseline_trend = _rolling_median(amp_raw, win)
    signal = amp_raw - baseline_trend
    signal = _moving_average(signal, 3)

    duration_sec = signal.size / fs
    if duration_sec < 2.0:
        raise SignalExtractionError("Rhythm strip is too short for interval measurement.")

    peaks = _find_r_peaks(signal, fs)
    if peaks.size < 3:
        raise SignalExtractionError("Fewer than 3 QRS complexes detected; manual review required.")

    r_times = peaks / fs
    rr_sec = np.diff(r_times)
    rr_sec = rr_sec[(rr_sec >= 0.24) & (rr_sec <= 3.0)]
    if rr_sec.size < 2:
        raise SignalExtractionError("Could not measure RR intervals reliably.")
    rr_median = float(np.median(rr_sec))
    rr_cv = float(np.std(rr_sec) / np.mean(rr_sec)) if np.mean(rr_sec) > 0 else 0.0
    rr_range_ratio = float((rr_sec.max() - rr_sec.min()) / np.mean(rr_sec))
    irregular_rr = bool(rr_cv > 0.12 and rr_range_ratio > 0.25)
    hr_bpm = 60.0 / rr_median

    beats: list[dict[str, Any]] = []
    for i, r_idx in enumerate(peaks):
        prev_r = int(peaks[i - 1]) if i > 0 else None
        next_r = int(peaks[i + 1]) if i < peaks.size - 1 else None
        beat = _measure_beat(signal, int(r_idx), fs, ms_per_px, prev_r, next_r)
        if beat:
            beats.append(beat)
    if len(beats) < 2:
        raise SignalExtractionError("Could not measure individual beats.")

    qrs_ms = _robust_intervals([b["qrs_ms"] for b in beats])
    pr_values = [b["pr_ms"] for b in beats if b["pr_ms"] is not None and 60 <= b["pr_ms"] <= 400]
    qt_values = [b["qt_ms"] for b in beats if b["qt_ms"] is not None and 200 <= b["qt_ms"] <= 700]
    st_values = [b["st_deviation_mv"] for b in beats if b["st_deviation_mv"] is not None]
    t_amps = [b["t_amp"] for b in beats if b["t_amp"] is not None]
    t_widths = [b["t_width_ms"] for b in beats if b["t_width_ms"] is not None]
    p_present_count = sum(1 for b in beats if b["p_present"])
    p_present_fraction = p_present_count / len(beats)
    p_waves_present = bool(p_present_fraction >= 0.6)

    pr_ms = _robust_intervals(pr_values) if p_waves_present else None
    qt_ms = _robust_intervals(qt_values)
    if qt_ms is None:
        raise SignalExtractionError("T-wave offset could not be identified for QT measurement.")

    if rr_median > 0:
        qtc_bazett = qt_ms / math.sqrt(rr_median)
        qtc_fridericia = qt_ms / (rr_median ** (1.0 / 3.0))
    else:
        qtc_bazett = qtc_fridericia = None

    st_deviation = _robust_intervals(st_values, 0.0) or 0.0
    t_amplitude = _robust_intervals(t_amps, 0.0) or 0.0
    t_width = _robust_intervals(t_widths)

    # Axis from standard 3x4 layout: lead I (row 0, col 0), lead aVF (row 2, col 1).
    axis_deg = None
    axis_conf = "low"
    try:
        net_i_px = _extract_lead_net(arr_f, gray, row=0, col=0, redactions=redactions)
        net_avf_px = _extract_lead_net(arr_f, gray, row=2, col=1, redactions=redactions)
        if net_i_px is not None and net_avf_px is not None:
            net_i = net_i_px * mv_per_px
            net_avf = net_avf_px * mv_per_px
            if math.hypot(net_i, net_avf) >= 0.15:
                axis_deg = math.degrees(math.atan2(net_avf, net_i))
                if axis_deg > 180:
                    axis_deg -= 360
                # Normal axis range is roughly -30 to +90; confidence lower at extremes.
                axis_conf = "medium" if -90 <= axis_deg <= 180 else "low"
    except Exception:
        axis_deg = None

    beats_conf = "high" if peaks.size >= 8 else "medium" if peaks.size >= 5 else "low"
    conf = beats_conf if cal_conf == "high" else _downgrade(beats_conf)
    if quality_status == "warn":
        conf = _downgrade(conf)

    interval_map = {
        "hr_bpm": _measurement(hr_bpm, "bpm", max(2.0, hr_bpm * 0.02), conf, quality_status),
        "pr_ms": _measurement(
            pr_ms,
            "ms",
            12.0,
            conf if p_waves_present else "low",
            quality_status,
            note=None if p_waves_present else "P waves not clearly identified; PR interval not measurable.",
        ),
        "qrs_ms": _measurement(qrs_ms, "ms", 10.0, conf, quality_status),
        "qt_ms": _measurement(qt_ms, "ms", 16.0, conf, quality_status),
        "qtc_bazett_ms": _measurement(
            qtc_bazett, "ms", 18.0, conf, quality_status, note="Bazett formula: QT / sqrt(RR)"
        ),
        "qtc_fridericia_ms": _measurement(
            qtc_fridericia, "ms", 18.0, conf, quality_status, note="Fridericia formula: QT / cbrt(RR)"
        ),
        "axis_deg": _measurement(
            axis_deg,
            "deg",
            15.0,
            axis_conf,
            quality_status,
            note="Estimated from leads I and aVF (standard 3x4 layout)"
            if axis_deg is not None
            else "Axis could not be estimated from lead layout.",
        ),
    }

    return {
        "source": "image_signal_analysis" if cal_conf != "low" else "image_signal_analysis_fallback_calibration",
        "calibration": {
            "px_per_mm": round(px_per_mm, 2),
            "ms_per_px": round(ms_per_px, 2),
            "mv_per_px": round(mv_per_px, 4),
            "confidence": cal_conf,
        },
        "intervals": interval_map,
        "features": {
            "beats_detected": int(peaks.size),
            "duration_sec": round(duration_sec, 2),
            "rr_cv": round(rr_cv, 4),
            "irregular_rr": irregular_rr,
            "p_waves_present": p_waves_present,
            "p_present_fraction": round(p_present_fraction, 3),
            "st_deviation_mv": round(float(st_deviation), 3),
            "t_amplitude_mv": round(float(t_amplitude), 3),
            "t_width_ms": round(float(t_width), 1) if t_width is not None else None,
            "axis_confidence": axis_conf,
            "mock": False,
        },
    }
