from __future__ import annotations

import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / "fixtures"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import get_settings  # noqa: E402
from app.main import app  # noqa: E402
from app.security import compute_redaction_proof  # noqa: E402


@pytest.fixture(scope="session")
def fixtures_dir() -> Path:
    return FIXTURES


@pytest.fixture(scope="session")
def client() -> TestClient:
    return TestClient(app)


@pytest.fixture()
def settings(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("INFERENCE_MODE", "auto")
    monkeypatch.setenv("INFERENCE_SHARED_SECRET", "test-secret")
    return get_settings()


def make_form(
    image_bytes: bytes,
    *,
    attestation: str = "true",
    confirmed_at: str | None = None,
    secret: str = "test-secret",
    proof: str | None = None,
) -> dict:
    timestamp = confirmed_at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    computed = proof if proof is not None else compute_redaction_proof(image_bytes, timestamp, secret)
    return {
        "data": {
            "redaction_attestation": attestation,
            "redaction_confirmed_at": timestamp,
        },
        "headers": {"X-Redaction-Proof": computed},
    }
