"""Inference pipeline, interval extraction and triage rule tests."""

from __future__ import annotations

import numpy as np
import pytest
from PIL import Image

from app.ecg import mock_measurements
from app.pipeline import run_pipeline
from app.triage import stratify
from tests.conftest import FIXTURES


def _load(name: str) -> np.ndarray:
    return np.asarray(Image.open(FIXTURES / name).convert("RGB"))


def _pass_quality() -> dict:
    return {
        "status": "pass",
        "blocking_failures": [],
        "recapture_prompts": [],
        "checks": {},
        "issues": [],
    }


def _wm(quality: dict | None = None):
    return stratify(mock_measurements("pass"), quality or _pass_quality())


def _interval(value, unit="ms", confidence="high"):
    return {"value": value, "unit": unit, "confidence": confidence}


def _custom_measurements(**overrides):
    m = mock_measurements("pass")
    intervals = dict(m["intervals"])
    features = dict(m["features"])
    for key, value in overrides.items():
        if key in intervals:
            if isinstance(value, dict):
                intervals[key] = {**intervals[key], **value}
            elif value is None:
                intervals[key] = {"value": None, "unit": intervals[key]["unit"], "confidence": "low"}
            else:
                intervals[key] = {**intervals[key], "value": value}
        else:
            features[key] = value
    return {
        **m,
        "intervals": intervals,
        "features": features,
    }


def test_normal_fixture_routine_review_and_accurate_intervals():
    result = run_pipeline(_load("normal_sinus.png"), mode="auto")
    assert result["quality"]["status"] == "pass"
    assert result["redaction_verified"] is True
    assert result["triage"]["tier"] == "routine_review"
    assert result["triage"]["label"] == "Routine Review"
    assert result["triage"]["drivers"] == []
    assert result["triage"]["guideline_notes"]
    assert "decision support" in result["triage"]["disclaimer"].lower()

    m = result["measurements"]
    assert m["source"] == "image_signal_analysis"
    assert m["calibration"]["px_per_mm"] == pytest.approx(4.0, abs=0.1)
    assert m["intervals"]["hr_bpm"]["value"] == pytest.approx(72, abs=5)
    assert m["intervals"]["pr_ms"]["value"] == pytest.approx(160, abs=18)
    assert m["intervals"]["qrs_ms"]["value"] == pytest.approx(92, abs=15)
    assert m["intervals"]["qt_ms"]["value"] == pytest.approx(390, abs=18)
    assert m["intervals"]["qtc_bazett_ms"]["value"] == pytest.approx(427, abs=25)
    assert m["intervals"]["axis_deg"]["value"] == pytest.approx(60, abs=12)
    assert m["features"]["beats_detected"] >= 8
    assert m["features"]["irregular_rr"] is False
    assert m["features"]["p_waves_present"] is True

    for key, item in m["intervals"].items():
        assert item["value"] is not None, key
        assert item["confidence"] in ("low", "medium", "high")
        assert item["ci_low"] <= item["value"] <= item["ci_high"], key
        if key.startswith("qtc_"):
            assert item.get("note")
    assert "QT" in m["intervals"]["qtc_bazett_ms"]["note"]
    assert "Fridericia" in m["intervals"]["qtc_fridericia_ms"]["note"]
    assert result["triage"]["confidence"] in ("low", "moderate")
    assert "uncertainty" in result["triage"]["uncertainty"].lower()


def test_af_fixture_prompt_review_with_af_flag():
    result = run_pipeline(_load("af_irregular.png"), mode="auto")
    assert result["quality"]["status"] == "pass"
    assert result["triage"]["tier"] == "prompt_review"
    drivers = {d["code"] for d in result["triage"]["drivers"]}
    assert "af_suspected" in drivers
    m = result["measurements"]
    assert m["features"]["irregular_rr"] is True
    assert m["features"]["p_waves_present"] is False
    assert m["intervals"]["pr_ms"]["value"] is None
    assert m["intervals"]["pr_ms"]["confidence"] == "low"
    assert any("atrial fibrillation" in n.lower() for n in result["triage"]["guideline_notes"])
    # AF without rapid ventricular response must not be labelled Routine.
    assert result["triage"]["tier"] != "routine_review"


def test_stemi_fixture_urgent_escalation_with_st_elevation_driver():
    result = run_pipeline(_load("urgent_stemi.png"), mode="auto")
    assert result["quality"]["status"] == "pass"
    assert result["triage"]["tier"] == "urgent_escalation"
    drivers = {d["code"]: d for d in result["triage"]["drivers"]}
    assert "st_elevation_suspected" in drivers
    assert drivers["st_elevation_suspected"]["severity"] == "urgent"
    assert result["measurements"]["features"]["st_deviation_mv"] >= 0.10
    assert any("STEMI" in note for note in result["triage"]["guideline_notes"])


@pytest.mark.parametrize(
    "overrides, expected_tier, expected_driver",
    [
        ({"hr_bpm": 35.0}, "urgent_escalation", "severe_bradycardia"),
        ({"hr_bpm": 45.0}, "prompt_review", "bradycardia"),
        ({"hr_bpm": 140.0}, "urgent_escalation", "marked_tachycardia"),
        ({"hr_bpm": 115.0}, "prompt_review", "tachycardia"),
        ({"pr_ms": 240.0}, "prompt_review", "first_degree_av_block"),
        ({"pr_ms": 90.0}, "prompt_review", "short_pr_interval"),
        ({"qrs_ms": 130.0}, "prompt_review", "qrs_widening"),
        ({"qtc_bazett_ms": 510.0}, "urgent_escalation", "qtc_markedly_prolonged"),
        ({"qtc_bazett_ms": 490.0}, "prompt_review", "qtc_prolonged"),
        ({"axis_deg": -120.0}, "prompt_review", "axis_extreme_lead_reversal"),
        ({"t_amplitude_mv": 0.8}, "prompt_review", "peaked_t_waves"),
        ({"t_amplitude_mv": 0.8, "qrs_ms": 118.0}, "urgent_escalation", "hyperkalemia_pattern"),
        ({"st_deviation_mv": 0.14}, "urgent_escalation", "st_elevation_suspected"),
        ({"st_deviation_mv": -0.14}, "prompt_review", "st_depression_suspected"),
    ],
)
def test_structured_triage_rules(overrides, expected_tier, expected_driver):
    triage = stratify(_custom_measurements(**overrides), _pass_quality())
    assert triage["tier"] == expected_tier
    assert expected_driver in {d["code"] for d in triage["drivers"]}
    assert triage["rationale"]
    assert triage["guideline_notes"]


def test_af_with_rapid_ventricular_response_is_urgent():
    m = _custom_measurements(
        hr_bpm=142.0,
        irregular_rr=True,
        p_waves_present=False,
        p_present_fraction=0.05,
    )
    triage = stratify(m, _pass_quality())
    assert triage["tier"] == "urgent_escalation"
    codes = {d["code"] for d in triage["drivers"]}
    assert "af_rapid_ventricular_response" in codes


def test_quality_warn_adds_caveat_and_prompt_review():
    quality = {**_pass_quality(), "status": "warn"}
    triage = stratify(mock_measurements("warn"), quality)
    assert triage["tier"] == "prompt_review"
    assert "quality_caveat" in {d["code"] for d in triage["drivers"]}
    assert triage["confidence"] == "low"


def test_extraction_failure_is_unclassified_manual_review():
    triage = stratify(None, _pass_quality(), extraction_error="No waveform trace detected.")
    assert triage["tier"] == "unclassified"
    assert "Manual Review" in triage["label"]
    assert triage["drivers"][0]["code"] == "extraction_failure"
    assert triage["confidence"] == "low"


def test_mock_adapter_mode_is_deterministic_and_marked():
    arr = _load("normal_sinus.png")
    r1 = run_pipeline(arr, mode="mock")
    r2 = run_pipeline(arr, mode="mock")
    assert r1["measurement_source"] == "mock_adapter"
    assert r1["measurements"]["features"]["mock"] is True
    assert r1["measurements"]["intervals"] == r2["measurements"]["intervals"]
    assert r1["triage"]["tier"] == "routine_review"


def test_pipeline_output_is_json_serialisable():
    import json

    result = run_pipeline(_load("normal_sinus.png"), mode="auto")
    encoded = json.dumps(result)
    assert "routine_review" in encoded
    assert "disclaimer" in json.loads(encoded)
