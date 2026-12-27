"""Invariant 1 — Privacy Gate tests."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from app.security import (
    PrivacyGateError,
    compute_redaction_proof,
    inspect_container,
    validate_privacy_gate,
)
from tests.conftest import FIXTURES, make_form

SECRET = "unit-test-secret"


def _ts(delta_seconds: int = 0) -> str:
    return (datetime.now(timezone.utc) + timedelta(seconds=delta_seconds)).isoformat().replace("+00:00", "Z")


def _clean_png() -> bytes:
    return (FIXTURES / "normal_sinus.png").read_bytes()


def _validate(image_bytes: bytes, **overrides):
    confirmed = overrides.pop("confirmed_at", _ts())
    attestation = overrides.pop("attestation", "true")
    proof = overrides.pop("proof", None)
    if proof is None:
        proof = compute_redaction_proof(image_bytes, confirmed, overrides.pop("secret", SECRET))
    kwargs = dict(
        image_bytes=image_bytes,
        redaction_attestation=attestation,
        redaction_confirmed_at=confirmed,
        proof=proof,
        secret=SECRET,
    )
    kwargs.update(overrides)
    return validate_privacy_gate(**kwargs)


def test_clean_fresh_png_is_accepted():
    info = _validate(_clean_png())
    assert info.mime_type == "image/png"
    assert info.width == 1600 and info.height == 1000


def test_missing_or_false_attestation_is_rejected():
    data = _clean_png()
    for attestation in ("", "false", "0", "no"):
        with pytest.raises(PrivacyGateError) as exc:
            _validate(data, attestation=attestation)
        assert exc.value.code == "attestation_missing"
        assert exc.value.status_code == 403


def test_missing_proof_is_rejected():
    data = _clean_png()
    with pytest.raises(PrivacyGateError) as exc:
        _validate(data, proof="")
    assert exc.value.code == "proof_missing"


def test_tampered_bytes_invalidate_proof():
    data = bytearray(_clean_png())
    data[-1] ^= 0xFF
    confirmed = _ts()
    proof = compute_redaction_proof(_clean_png(), confirmed, SECRET)
    with pytest.raises(PrivacyGateError) as exc:
        _validate(bytes(data), confirmed_at=confirmed, proof=proof)
    assert exc.value.code == "proof_invalid"


def test_wrong_secret_invalidates_proof():
    data = _clean_png()
    confirmed = _ts()
    proof = compute_redaction_proof(data, confirmed, "other-secret")
    with pytest.raises(PrivacyGateError) as exc:
        _validate(data, confirmed_at=confirmed, proof=proof)
    assert exc.value.code == "proof_invalid"


def test_expired_and_future_attestation_rejected():
    data = _clean_png()
    with pytest.raises(PrivacyGateError) as exc:
        _validate(data, confirmed_at=_ts(-7200), max_age_seconds=3600)
    assert exc.value.code == "attestation_expired"
    with pytest.raises(PrivacyGateError) as exc:
        _validate(data, confirmed_at=_ts(3600), max_future_skew_seconds=300)
    assert exc.value.code == "attestation_invalid"


def test_naive_timestamp_rejected():
    data = _clean_png()
    confirmed = "2026-12-27T10:00:00"
    proof = compute_redaction_proof(data, confirmed, SECRET)
    with pytest.raises(PrivacyGateError) as exc:
        _validate(data, confirmed_at=confirmed, proof=proof)
    assert exc.value.code == "attestation_invalid"


def test_png_with_exif_or_text_metadata_rejected():
    data = (FIXTURES / "exif_metadata.png").read_bytes()
    with pytest.raises(PrivacyGateError) as exc:
        inspect_container(data)
    assert exc.value.code == "metadata_detected"


@pytest.mark.parametrize("chunk", [b"eXIf", b"tEXt", b"zTXt", b"iTXt", b"tIME"])
def test_each_png_metadata_chunk_type_rejected(chunk: bytes):
    png = _clean_png()
    # Insert a disallowed chunk right after IHDR (offset 8 + 25 bytes).
    payload = b"Patient=Test"
    import struct
    import zlib

    inserted = (
        struct.pack(">I", len(payload))
        + chunk
        + payload
        + struct.pack(">I", zlib.crc32(chunk + payload) & 0xFFFFFFFF)
    )
    mangled = png[:33] + inserted + png[33:]
    with pytest.raises(PrivacyGateError) as exc:
        inspect_container(mangled)
    assert exc.value.code == "metadata_detected"


def test_jpeg_with_exif_rejected():
    data = (FIXTURES / "exif_metadata.jpg").read_bytes()
    with pytest.raises(PrivacyGateError) as exc:
        inspect_container(data)
    assert exc.value.code == "unsupported_media_type"


def test_trailing_data_after_png_iend_rejected():
    data = _clean_png() + b"hidden-pii"
    with pytest.raises(PrivacyGateError) as exc:
        inspect_container(data)
    assert exc.value.code == "trailing_data"


def test_webp_exif_chunk_rejected():
    payload = b"exifdata"
    raw = b"RIFF" + (4 + 8 + len(payload)).to_bytes(4, "little") + b"WEBP"
    raw += b"EXIF" + len(payload).to_bytes(4, "little") + payload
    with pytest.raises(PrivacyGateError) as exc:
        inspect_container(raw)
    assert exc.value.code == "metadata_detected"


def test_webp_clean_container_accepted():
    raw = b"RIFF" + (4 + 8 + 4).to_bytes(4, "little") + b"WEBP"
    raw += b"VP8 " + (4).to_bytes(4, "little") + b"1234"
    info = inspect_container(raw)
    assert info.mime_type == "image/webp"


def test_api_rejects_missing_attestation(client, settings, monkeypatch):
    monkeypatch.setenv("INFERENCE_SHARED_SECRET", SECRET)
    data = _clean_png()
    form = make_form(data, attestation="", secret=SECRET)
    response = client.post(
        "/v1/triage",
        files={"image": ("ecg.png", data, "image/png")},
        data=form["data"],
        headers=form["headers"],
    )
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "attestation_missing"


def test_api_rejects_exif_png_even_with_valid_proof(client, settings, monkeypatch):
    monkeypatch.setenv("INFERENCE_SHARED_SECRET", SECRET)
    data = (FIXTURES / "exif_metadata.png").read_bytes()
    form = make_form(data, secret=SECRET)
    response = client.post(
        "/v1/triage",
        files={"image": ("ecg.png", data, "image/png")},
        data=form["data"],
        headers=form["headers"],
    )
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "metadata_detected"


def test_api_rejects_jpeg_upload(client, settings, monkeypatch):
    monkeypatch.setenv("INFERENCE_SHARED_SECRET", SECRET)
    data = (FIXTURES / "exif_metadata.jpg").read_bytes()
    form = make_form(data, secret=SECRET)
    response = client.post(
        "/v1/triage",
        files={"image": ("ecg.jpg", data, "image/jpeg")},
        data=form["data"],
        headers=form["headers"],
    )
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "unsupported_media_type"


def test_api_rejects_oversized_payload(client, settings, monkeypatch):
    monkeypatch.setenv("INFERENCE_SHARED_SECRET", SECRET)
    data = b"\x89PNG\r\n\x1a\n" + b"0" * 1_200_000
    form = make_form(data, secret=SECRET)
    response = client.post(
        "/v1/triage",
        files={"image": ("ecg.png", data, "image/png")},
        data=form["data"],
        headers=form["headers"],
    )
    assert response.status_code == 413
    assert response.json()["detail"]["code"] == "payload_too_large"


def test_api_accepts_clean_redacted_upload(client, settings, monkeypatch):
    monkeypatch.setenv("INFERENCE_SHARED_SECRET", SECRET)
    data = _clean_png()
    form = make_form(data, secret=SECRET)
    response = client.post(
        "/v1/triage",
        files={"image": ("ecg.png", data, "image/png")},
        data=form["data"],
        headers=form["headers"],
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["redaction_verified"] is True
    assert body["input_summary"]["mime_type"] == "image/png"


def test_health_endpoint(client):
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"
