"""Invariant 2 — Quality Gate tests."""

from __future__ import annotations

import numpy as np
import pytest
from PIL import Image

from app.ecg import mock_measurements
from app.pipeline import run_pipeline
from app.quality import audit_quality
from app.triage import stratify
from tests.conftest import FIXTURES


def _load(name: str) -> np.ndarray:
    return np.asarray(Image.open(FIXTURES / name).convert("RGB"))


@pytest.mark.parametrize(
    "fixture, expected_status, expected_blocking",
    [
        ("normal_sinus.png", "pass", []),
        ("af_irregular.png", "pass", []),
        ("urgent_stemi.png", "pass", []),
        ("blurred.png", "fail", ["blur"]),
        ("low_contrast.png", "fail", ["grid_contrast"]),
        ("artifact_clipped.png", "fail", ["clipping"]),
        ("glare.png", "fail", ["glare"]),
        ("baseline_wander.png", "fail", ["baseline_wander"]),
        ("skewed.png", "warn", []),
    ],
)
def test_quality_fixture_classification(fixture, expected_status, expected_blocking):
    report = audit_quality(_load(fixture))
    assert report["status"] == expected_status
    assert report["blocking_failures"] == expected_blocking


def test_skew_angle_estimated_from_grid_orientation():
    report = audit_quality(_load("skewed.png"))
    assert abs(report["metrics"]["skew_deg"] - 3.0) <= 0.6
    assert report["checks"]["skew"]["status"] == "warn"


def test_every_issue_has_actionable_recapture_prompt():
    for fixture in ["blurred.png", "low_contrast.png", "artifact_clipped.png", "glare.png"]:
        report = audit_quality(_load(fixture))
        assert report["recapture_prompts"], fixture
        assert all(isinstance(p, str) and len(p) > 15 for p in report["recapture_prompts"])
        assert report["issues"]
        for issue in report["issues"]:
            assert issue["code"] and issue["severity"] in ("warn", "fail") and issue["message"]


@pytest.mark.parametrize("fixture", ["low_contrast.png", "artifact_clipped.png"])
def test_failed_grid_or_clipping_never_gets_routine_review(fixture):
    result = run_pipeline(_load(fixture), mode="auto")
    assert result["quality"]["status"] == "fail"
    assert result["triage"]["tier"] != "routine_review"
    assert result["triage"]["tier"] == "unclassified"
    assert result["measurements"] is None
    assert result["quality"]["recapture_prompts"]


@pytest.mark.parametrize("blocking", ["grid_contrast", "clipping"])
def test_stratify_guard_blocks_routine_even_if_status_says_pass(blocking):
    fake_quality = {
        "status": "pass",
        "blocking_failures": [blocking],
        "recapture_prompts": ["Retake the ECG."],
        "checks": {},
        "issues": [],
    }
    triage = stratify(mock_measurements("pass"), fake_quality)
    assert triage["tier"] == "unclassified"
    assert triage["tier"] != "routine_review"


def test_failed_quality_withholds_automated_measurements():
    result = run_pipeline(_load("blurred.png"), mode="auto")
    assert result["measurements"] is None
    assert result["triage"]["tier"] == "unclassified"
    assert "recapture" in result["triage"]["rationale"].lower() or "quality" in result["triage"]["rationale"].lower()


def test_quality_warning_cannot_be_routine_when_measurements_have_caveat():
    # A marginal-quality strip should be escalated to at least Prompt Review, not Routine.
    result = run_pipeline(_load("skewed.png"), mode="auto")
    assert result["quality"]["status"] == "warn"
    assert result["triage"]["tier"] == "prompt_review"
    assert any(d["code"] == "quality_caveat" for d in result["triage"]["drivers"])
