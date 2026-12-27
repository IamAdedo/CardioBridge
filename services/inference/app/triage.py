"""Structured risk stratification (FR-B3) with explicit uncertainty and guideline notes."""

from __future__ import annotations

from typing import Any

DISCLAIMER = (
    "Clinical decision support only — not an autonomous diagnosis. "
    "All measurements, flags and triage tiers require clinician verification."
)

TIER_LABELS = {
    "urgent_escalation": "Urgent Escalation",
    "prompt_review": "Prompt Review",
    "routine_review": "Routine Review",
    "unclassified": "Unclassified — Recapture Required",
}

GUIDELINE_NOTES = {
    "st_elevation_suspected": "Suspected ST-elevation: treat as time-critical until excluded by a clinician; review the full 12-lead, activate the local STEMI pathway per protocol, and repeat ECG if uncertain.",
    "st_depression_suspected": "ST depression: correlate with symptoms, reciprocal changes, serial ECGs and troponin per local protocol.",
    "hyperkalemia_pattern": "Peaked T waves with QRS widening: check serum potassium urgently and escalate for immediate clinician assessment (consider hyperkalemia pathway).",
    "peaked_t_waves": "Peaked T waves: correlate with serum potassium and renal function; repeat ECG if clinical concern persists.",
    "severe_bradycardia": "Severe bradycardia: assess hemodynamic stability and consider atropine/pacing per local protocol with immediate clinician review.",
    "bradycardia": "Bradycardia: correlate with symptoms, medications and hemodynamic status.",
    "marked_tachycardia": "Marked tachycardia: assess stability, obtain a full 12-lead ECG and arrange urgent clinician review.",
    "tachycardia": "Tachycardia: assess rhythm regularity and hemodynamics; confirm with clinician review.",
    "af_suspected": "Irregularly irregular rhythm without clear P waves: suspect atrial fibrillation; confirm on full 12-lead, assess stability, and follow local rate/rhythm control protocol.",
    "af_rapid_ventricular_response": "Suspected atrial fibrillation with rapid ventricular response: assess hemodynamic stability and escalate for urgent clinician review; follow local rate/rhythm protocol.",
    "irregular_rhythm": "Irregular RR intervals: review the rhythm strip for ectopy or atrial fibrillation and confirm on full 12-lead.",
    "p_waves_not_identified": "P waves not clearly identified: confirm rhythm on the source strip and full 12-lead.",
    "first_degree_av_block": "PR > 200 ms: consider first-degree AV block; review medications and conduction disease.",
    "short_pr_interval": "Short PR interval: consider pre-excitation (WPW) or ectopic atrial rhythm; clinician review advised.",
    "qrs_widening": "QRS ≥ 120 ms: consider bundle branch block, ventricular rhythm or metabolic cause; review the full 12-lead.",
    "qtc_markedly_prolonged": "Markedly prolonged QTc: review QT-prolonging medications and electrolytes (K+, Mg2+, Ca2+); arrange continuous monitoring and urgent clinician review.",
    "qtc_prolonged": "Prolonged QTc: review medications/electrolytes and consider repeat ECG after correction.",
    "axis_extreme_lead_reversal": "Extreme frontal axis: check limb lead placement for reversal and correlate with the full 12-lead.",
    "quality_caveat": "Image quality caveat: verify automated values against the source strip before acting.",
    "extraction_failure": "Automated waveform extraction could not be completed. Perform clinician-led interpretation of the source strip.",
    "quality_failure": "Image quality gate failed. Recapture the ECG using the prompts before relying on automated measurements.",
}


def _val(measurements: dict[str, Any] | None, key: str) -> float | None:
    if not measurements:
        return None
    item = measurements.get("intervals", {}).get(key)
    if not isinstance(item, dict):
        return None
    value = item.get("value")
    return float(value) if isinstance(value, (int, float)) else None


def _driver(code: str, severity: str, label: str, rationale: str) -> dict[str, Any]:
    return {
        "code": code,
        "severity": severity,
        "label": label,
        "rationale": rationale,
        "guideline_note": GUIDELINE_NOTES.get(code),
    }


def _clinical_drivers(measurements: dict[str, Any]) -> list[dict[str, Any]]:
    drivers: list[dict[str, Any]] = []
    features = measurements.get("features", {})

    hr = _val(measurements, "hr_bpm")
    pr = _val(measurements, "pr_ms")
    qrs = _val(measurements, "qrs_ms")
    qtc_b = _val(measurements, "qtc_bazett_ms")
    qtc_f = _val(measurements, "qtc_fridericia_ms")
    axis = _val(measurements, "axis_deg")

    irregular = bool(features.get("irregular_rr"))
    p_present = bool(features.get("p_waves_present"))
    p_fraction = features.get("p_present_fraction")
    st_dev = features.get("st_deviation_mv")
    t_amp = features.get("t_amplitude_mv")
    t_width = features.get("t_width_ms")

    # ST segment
    if isinstance(st_dev, (int, float)):
        if st_dev >= 0.10:
            drivers.append(
                _driver(
                    "st_elevation_suspected",
                    "urgent",
                    "ST-segment elevation suspected",
                    f"ST deviation of +{st_dev:.2f} mV at J+60 ms in the rhythm strip (lead II); correlate across contiguous leads immediately.",
                )
            )
        elif st_dev <= -0.10:
            drivers.append(
                _driver(
                    "st_depression_suspected",
                    "prompt",
                    "ST-segment depression",
                    f"ST deviation of {st_dev:.2f} mV at J+60 ms in the rhythm strip.",
                )
            )

    # T waves / hyperkalemia pattern
    qrs_widened = qrs is not None and qrs >= 110
    if isinstance(t_amp, (int, float)) and t_amp >= 0.65:
        if qrs_widened:
            drivers.append(
                _driver(
                    "hyperkalemia_pattern",
                    "urgent",
                    "Hyperkalemia-pattern ECG changes",
                    f"Tall peaked T waves ({t_amp:.2f} mV) with QRS widening ({qrs:.0f} ms) raise concern for hyperkalemia.",
                )
            )
        else:
            drivers.append(
                _driver(
                    "peaked_t_waves",
                    "prompt",
                    "Peaked T waves",
                    f"T-wave amplitude {t_amp:.2f} mV (normal < 0.65 mV in this lead); correlate with potassium.",
                )
            )

    # Rate
    if hr is not None:
        if hr < 40:
            drivers.append(
                _driver(
                    "severe_bradycardia",
                    "urgent",
                    "Severe bradycardia",
                    f"Heart rate {hr:.0f} bpm (< 40 bpm) requires immediate clinician assessment.",
                )
            )
        elif hr < 50:
            drivers.append(
                _driver(
                    "bradycardia",
                    "prompt",
                    "Bradycardia",
                    f"Heart rate {hr:.0f} bpm is below 50 bpm.",
                )
            )
        elif hr > 130:
            drivers.append(
                _driver(
                    "marked_tachycardia",
                    "urgent",
                    "Marked tachycardia",
                    f"Heart rate {hr:.0f} bpm (> 130 bpm) requires urgent clinician assessment.",
                )
            )
        elif hr > 100:
            drivers.append(
                _driver(
                    "tachycardia",
                    "prompt",
                    "Tachycardia",
                    f"Heart rate {hr:.0f} bpm is above 100 bpm.",
                )
            )

    # Rhythm regularity / P waves / AF
    af_suspected = irregular and (not p_present or (isinstance(p_fraction, (int, float)) and p_fraction < 0.5))
    if af_suspected:
        if hr is not None and hr > 130:
            drivers.append(
                _driver(
                    "af_rapid_ventricular_response",
                    "urgent",
                    "Suspected AF with rapid ventricular response",
                    f"Irregularly irregular rhythm without clear P waves at {hr:.0f} bpm.",
                )
            )
        else:
            rate_text = f" at {hr:.0f} bpm" if hr is not None else ""
            drivers.append(
                _driver(
                    "af_suspected",
                    "prompt",
                    "Atrial fibrillation suspected",
                    f"Irregularly irregular RR intervals without clear P waves{rate_text}.",
                )
            )
    elif irregular:
        drivers.append(
            _driver(
                "irregular_rhythm",
                "prompt",
                "Irregular rhythm",
                "RR intervals vary beyond expected sinus variation; review for ectopy or atrial fibrillation.",
            )
        )
    elif not p_present:
        drivers.append(
            _driver(
                "p_waves_not_identified",
                "prompt",
                "P waves not identified",
                "P waves were not clearly identified before QRS complexes; confirm rhythm on source strip.",
            )
        )

    # PR interval
    if pr is not None:
        if pr > 200:
            drivers.append(
                _driver(
                    "first_degree_av_block",
                    "prompt",
                    "Prolonged PR interval",
                    f"PR interval {pr:.0f} ms (> 200 ms) suggests first-degree AV block.",
                )
            )
        elif pr < 100:
            drivers.append(
                _driver(
                    "short_pr_interval",
                    "prompt",
                    "Short PR interval",
                    f"PR interval {pr:.0f} ms (< 100 ms); consider pre-excitation.",
                )
            )

    # QRS duration
    if qrs is not None and qrs >= 120:
        drivers.append(
            _driver(
                "qrs_widening",
                "prompt",
                "QRS widening",
                f"QRS duration {qrs:.0f} ms (≥ 120 ms).",
            )
        )

    # QTc
    qtc_max = max([v for v in (qtc_b, qtc_f) if v is not None], default=None)
    if qtc_max is not None:
        if qtc_max >= 500:
            drivers.append(
                _driver(
                    "qtc_markedly_prolonged",
                    "urgent",
                    "Markedly prolonged QTc",
                    f"QTc {qtc_max:.0f} ms (≥ 500 ms) carries arrhythmia risk.",
                )
            )
        elif qtc_max >= 480:
            drivers.append(
                _driver(
                    "qtc_prolonged",
                    "prompt",
                    "Prolonged QTc",
                    f"QTc {qtc_max:.0f} ms (≥ 480 ms).",
                )
            )

    # Axis extremes / possible lead reversal
    if axis is not None and (axis < -90 or axis > 120):
        drivers.append(
            _driver(
                "axis_extreme_lead_reversal",
                "prompt",
                "Extreme axis / possible lead reversal",
                f"Estimated frontal axis {axis:.0f}°; check limb lead placement and correlate with full 12-lead.",
            )
        )

    return drivers


def _confidence_label(measurements: dict[str, Any] | None, quality_status: str) -> str:
    if not measurements:
        return "low"
    confidences = [
        item.get("confidence")
        for item in measurements.get("intervals", {}).values()
        if isinstance(item, dict)
    ]
    if quality_status == "warn" or "low" in confidences:
        return "low"
    if "medium" in confidences:
        return "moderate"
    return "moderate" if quality_status == "pass" else "low"


def stratify(
    measurements: dict[str, Any] | None,
    quality_report: dict[str, Any],
    extraction_error: str | None = None,
) -> dict[str, Any]:
    quality_status = quality_report.get("status", "fail")
    blocking = list(quality_report.get("blocking_failures", []))

    # Invariant 2 guard: a grid-contrast or clipping failure can never be Routine Review.
    hard_quality_failure = any(code in blocking for code in ("grid_contrast", "clipping"))

    if quality_status == "fail" or hard_quality_failure:
        prompts = quality_report.get("recapture_prompts") or [
            "Image quality gate failed; recapture the ECG before automated interpretation."
        ]
        rationale = "Quality gate failed — automated measurements withheld. " + " ".join(prompts)
        return {
            "tier": "unclassified",
            "label": TIER_LABELS["unclassified"],
            "confidence": "low",
            "rationale": rationale,
            "uncertainty": "High uncertainty — automated measurements were withheld because image quality is insufficient.",
            "drivers": [
                _driver(
                    "quality_failure",
                    "urgent",
                    "Image quality gate failed",
                    " ".join(prompts),
                )
            ],
            "guideline_notes": [GUIDELINE_NOTES["quality_failure"]],
            "disclaimer": DISCLAIMER,
        }

    if measurements is None:
        reason = extraction_error or "Automated waveform extraction could not be completed."
        return {
            "tier": "unclassified",
            "label": "Unclassified — Manual Review Required",
            "confidence": "low",
            "rationale": f"Automated measurements unavailable: {reason} Perform clinician-led interpretation of the source strip.",
            "uncertainty": "High uncertainty — no automated interval measurements were produced.",
            "drivers": [
                _driver(
                    "extraction_failure",
                    "prompt",
                    "Automated extraction unavailable",
                    reason,
                )
            ],
            "guideline_notes": [GUIDELINE_NOTES["extraction_failure"]],
            "disclaimer": DISCLAIMER,
        }

    drivers = _clinical_drivers(measurements)
    if quality_status == "warn":
        drivers.append(
            _driver(
                "quality_caveat",
                "prompt",
                "Image quality caveat",
                "Minor image quality warning present; automated values have widened uncertainty and should be checked against the source strip.",
            )
        )

    if any(d["severity"] == "urgent" for d in drivers):
        tier = "urgent_escalation"
    elif any(d["severity"] == "prompt" for d in drivers):
        tier = "prompt_review"
    else:
        tier = "routine_review"

    # Final defense of Invariant 2.
    if tier == "routine_review" and hard_quality_failure:
        tier = "unclassified"

    if drivers:
        rationale = " ".join(d["rationale"] for d in drivers)
    else:
        rationale = (
            "No high-risk interval or rhythm flags detected on this single rhythm strip. "
            "Rate, intervals and axis fall within standard adult ranges; clinician confirmation is still required."
        )

    confidence = _confidence_label(measurements, quality_status)
    if confidence == "low":
        uncertainty = "High uncertainty — image quality or measurement confidence limits this automated reading; clinician verification required."
    else:
        uncertainty = "Moderate uncertainty — decision support derived from a single ECG image; all measurements require clinician verification."

    notes: list[str] = []
    for d in drivers:
        note = d.get("guideline_note")
        if note and note not in notes:
            notes.append(note)
    if not notes:
        notes.append(
            "No automated high-risk flags. Continue standard clinician review and correlate with the patient's presentation."
        )

    return {
        "tier": tier,
        "label": TIER_LABELS[tier],
        "confidence": confidence,
        "rationale": rationale,
        "uncertainty": uncertainty,
        "drivers": drivers,
        "guideline_notes": notes,
        "disclaimer": DISCLAIMER,
    }
