"""Invariant 1 — Privacy Gate.

The inference API must reject any image that:
  * does not carry an explicit client-side redaction attestation,
  * carries metadata (EXIF / text / XMP / timestamp chunks),
  * is not a cleanly re-encoded PNG or WebP, or
  * carries a missing/invalid HMAC proof binding the attestation to the exact image bytes.
"""

from __future__ import annotations

import hashlib
import hmac
import struct
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

# Deliberately a whitelist. Anything outside this list (eXIf, tEXt, zTXt, iTXt, tIME,
# and unknown private chunks) is rejected as potential metadata/PII leakage.
ALLOWED_PNG_CHUNKS = {
    b"IHDR",
    b"PLTE",
    b"IDAT",
    b"IEND",
    b"sRGB",
    b"gAMA",
    b"cHRM",
    b"pHYs",
    b"bKGD",
    b"tRNS",
    b"iCCP",
}

ALLOWED_WEBP_CHUNKS = {b"VP8 ", b"VP8L", b"VP8X", b"ALPH", b"ANIM", b"ANMF", b"ICCP"}


class PrivacyGateError(ValueError):
    def __init__(self, code: str, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


@dataclass(frozen=True)
class ContainerInfo:
    mime_type: str
    width: int | None
    height: int | None


def compute_redaction_proof(image_bytes: bytes, confirmed_at: str, secret: str) -> str:
    """HMAC proof shared with the Next.js gateway. Binds attestation to exact bytes."""
    digest = hashlib.sha256(image_bytes).hexdigest()
    message = f"{digest}:{confirmed_at}".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), message, hashlib.sha256).hexdigest()


def _parse_png(data: bytes) -> ContainerInfo:
    if len(data) < 33:
        raise PrivacyGateError("invalid_image", "PNG payload is truncated.")
    offset = len(PNG_SIGNATURE)
    width = height = None
    seen_ihdr = False
    seen_iend = False

    while offset < len(data):
        if offset + 8 > len(data):
            raise PrivacyGateError("invalid_image", "PNG chunk header is truncated.")
        (length,) = struct.unpack(">I", data[offset : offset + 4])
        chunk_type = data[offset + 4 : offset + 8]
        chunk_end = offset + 8 + length + 4
        if chunk_end > len(data):
            raise PrivacyGateError("invalid_image", "PNG chunk extends past the payload.")
        if chunk_type not in ALLOWED_PNG_CHUNKS:
            raise PrivacyGateError(
                "metadata_detected",
                f"PNG contains disallowed metadata/ancillary chunk '{chunk_type.decode('latin-1', 'replace')}'.",
            )
        if not seen_ihdr:
            if chunk_type != b"IHDR" or length != 13:
                raise PrivacyGateError("invalid_image", "PNG must begin with a valid IHDR chunk.")
            width, height = struct.unpack(">II", data[offset + 8 : offset + 16])
            if width == 0 or height == 0 or width > 20000 or height > 20000:
                raise PrivacyGateError("invalid_image", "PNG dimensions are out of bounds.")
            seen_ihdr = True
        elif chunk_type == b"IHDR":
            raise PrivacyGateError("invalid_image", "PNG contains duplicate IHDR chunks.")
        if chunk_type == b"IEND":
            if length != 0:
                raise PrivacyGateError("invalid_image", "PNG IEND chunk is malformed.")
            seen_iend = True
            offset = chunk_end
            break
        offset = chunk_end

    if not seen_ihdr or not seen_iend:
        raise PrivacyGateError("invalid_image", "PNG is missing required chunks.")
    if offset != len(data):
        raise PrivacyGateError("trailing_data", "PNG contains trailing bytes after IEND.")
    return ContainerInfo(mime_type="image/png", width=width, height=height)


def _parse_webp(data: bytes) -> ContainerInfo:
    if len(data) < 12:
        raise PrivacyGateError("invalid_image", "WebP payload is truncated.")
    (riff_size,) = struct.unpack("<I", data[4:8])
    if riff_size + 8 != len(data):
        raise PrivacyGateError("invalid_image", "WebP RIFF size does not match payload length.")
    offset = 12
    while offset + 8 <= len(data):
        fourcc = data[offset : offset + 4]
        (size,) = struct.unpack("<I", data[offset + 4 : offset + 8])
        if fourcc in (b"EXIF", b"XMP "):
            raise PrivacyGateError(
                "metadata_detected",
                f"WebP contains disallowed metadata chunk '{fourcc.decode('latin-1')}'.",
            )
        if fourcc not in ALLOWED_WEBP_CHUNKS:
            raise PrivacyGateError(
                "metadata_detected",
                f"WebP contains disallowed chunk '{fourcc.decode('latin-1', 'replace')}'.",
            )
        offset += 8 + size + (size % 2)
    if offset != len(data):
        raise PrivacyGateError("invalid_image", "WebP chunk table is malformed.")
    return ContainerInfo(mime_type="image/webp", width=None, height=None)


def inspect_container(data: bytes) -> ContainerInfo:
    """Validate the binary container WITHOUT decoding pixel data."""
    if data.startswith(PNG_SIGNATURE):
        return _parse_png(data)
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return _parse_webp(data)
    raise PrivacyGateError(
        "unsupported_media_type",
        "Only freshly re-encoded PNG or WebP uploads are accepted (JPEG/EXIF uploads are rejected).",
    )


def _parse_confirmed_at(confirmed_at: str) -> datetime:
    value = (confirmed_at or "").strip()
    if not value:
        raise PrivacyGateError("attestation_missing", "redaction_confirmed_at is required.")
    if value.endswith("Z"):
        value = value[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError as exc:
        raise PrivacyGateError(
            "attestation_invalid", "redaction_confirmed_at must be an ISO-8601 timestamp."
        ) from exc
    if parsed.tzinfo is None:
        raise PrivacyGateError(
            "attestation_invalid", "redaction_confirmed_at must include a timezone offset."
        )
    return parsed.astimezone(timezone.utc)


def validate_privacy_gate(
    *,
    image_bytes: bytes,
    redaction_attestation: str | None,
    redaction_confirmed_at: str | None,
    proof: str | None,
    secret: str,
    max_age_seconds: int = 3600,
    max_future_skew_seconds: int = 300,
) -> ContainerInfo:
    """Enforce Invariant 1. Raises PrivacyGateError on any violation."""
    if (redaction_attestation or "").strip().lower() != "true":
        raise PrivacyGateError(
            "attestation_missing",
            "Upload rejected: client-side redaction attestation is required before inference.",
            403,
        )
    if not proof:
        raise PrivacyGateError(
            "proof_missing",
            "Upload rejected: signed redaction proof header X-Redaction-Proof is required.",
            403,
        )

    confirmed = _parse_confirmed_at(redaction_confirmed_at or "")
    now = datetime.now(timezone.utc)
    if confirmed > now + timedelta(seconds=max_future_skew_seconds):
        raise PrivacyGateError("attestation_invalid", "Redaction confirmation timestamp is in the future.")
    if confirmed < now - timedelta(seconds=max_age_seconds):
        raise PrivacyGateError("attestation_expired", "Redaction confirmation has expired; re-confirm before upload.")

    expected = compute_redaction_proof(image_bytes, redaction_confirmed_at or "", secret)
    if not hmac.compare_digest(expected, proof.strip().lower()):
        raise PrivacyGateError(
            "proof_invalid",
            "Upload rejected: redaction proof does not match the submitted image bytes.",
            403,
        )

    return inspect_container(image_bytes)
