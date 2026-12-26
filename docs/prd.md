# Product Requirements Document (PRD): CardioBridge

| Field | Detail |
| :--- | :--- |
| **Product Name** | **CardioBridge** |
| **Version** | `v1.0.0-mvp` |
| **Target Environment** | Nigeria / Resource-constrained emergency & outpatient clinics |
| **Regulatory Baseline** | Nigeria Data Protection Act (NDP Act) 2023 & NDPC GAID 2025 |
| **Product Class** | Human-in-the-loop Clinical Decision Support (CDS) — *not* an autonomous diagnostic device |

---

## 1. Executive Summary & Problem Statement
Clinicians in resource-constrained clinics and emergency departments (EDs) frequently work without on-site cardiologists and rely on thermal-paper 12-lead ECG printouts that degrade over time and are difficult to share cleanly over messaging apps. Meanwhile, recent 2026 emergency department data shows AI-enabled ECG triage can raise arrhythmia detection accuracy (88.8% vs. 82.5%, $p = 0.002$) and cut mean recognition time from 4.73 minutes to 1.82 minutes ($p < 0.001$) when deployed as decision support alongside physicians.

However, uploading raw patient ECG photos to cloud AI tools exposes **Sensitive Personal Data** (health status and patient identifiers) regulated under the NDP Act 2023 and the NDPC General Application and Implementation Directive (GAID) 2025.

**CardioBridge** solves both problems in one workflow: a mobile-first web/PWA platform that **redacts patient PII strictly on-device before upload**, performs signal/interval quality checks and triage risk stratification, and outputs a **clinician-verifiable consult handoff** ready for WhatsApp or PDF referral.

---

## 2. Goals & Non-Goals

### Goals (V1)
* **Zero-PII Cloud Boundary:** Physically strip or mask patient names, hospital IDs, dates of birth, and facility headers in the browser before any network request leaves the client device.
* **Fast Structured Triage:** Extract core parameters (HR, PR, QRS, QTc, axis) and surface high-stakes triage cues (e.g., STEMI mimics, AF, hyperkalemia flags) with explicit confidence/uncertainty bands.
* **Quality-First Gate:** Detect image blur, glare, severe baseline wander, clipping, or suspected lead-reversal artifacts *before* presenting automated measurements.
* **Verifiable Handoff:** Export a single-page structured PDF and shareable expiring link with guideline notes and clinician override/confirmation timestamps.

### Non-Goals (V1)
* Autonomous diagnosis or automated treatment orders (all outputs require clinician sign-off).
* Direct integration with proprietary hospital EHR/LIS systems (HL7/FHIR export is scoped for V2).
* Long-term patient record storage or billing/claims processing.

---

## 3. Target Users & Core Jobs-to-be-Done
1. **Junior Doctors / House Officers / ED Clinicians:** Need a rapid second look on a thermal ECG strip at 2 AM to prioritize urgent escalations without waiting hours for a specialist.
2. **ECG Technologists & Nurses:** Need an easy way to capture clean, de-identified strips and package structured handoffs for remote cardiologists.
3. **Consulting Cardiologists:** Need legible, artifact-checked 12-lead images paired with structured intervals and clinical context instead of crooked, glare-heavy WhatsApp photos.

---

## 4. Functional Requirements

### Module A: Client-Side Capture & NDPA Redaction Gate
* **FR-A1 (Capture & Deskew):** Users can capture a 12-lead ECG via camera or upload JPEG/PNG/PDF. An interactive HTML5 Canvas provides 4-corner perspective correction and rotation.
* **FR-A2 (Mandatory Header Redaction):** On upload, the UI pre-highlights the top header strip (typical patient PII zone) and provides a black-box brush tool. The "Run Triage" button remains disabled until the user confirms redaction of PII regions.
* **FR-A3 (EXIF & Metadata Stripping):** Re-encode the cropped/redacted canvas as a fresh PNG blob in-browser so GPS, device, and timestamp metadata are stripped prior to transmission.

### Module B: Signal Quality & Triage Engine
* **FR-B1 (Image Quality Audit):** Backend evaluates resolution, skew angle, grid contrast, and clipping. Poor-quality captures return actionable recapture prompts (e.g., *"Lead V2–V4 clipped; retake without overhead glare"*).
* **FR-B2 (Interval Measurement & Sanity Checks):** Outputs estimated HR, PR, QRS, QTc (Bazett/Fridericia flagged clearly), and electrical axis. Flags physiologically implausible measurements for manual override.
* **FR-B3 (Structured Risk Stratification):** Classifies strips into `Urgent Escalation`, `Prompt Review`, or `Routine Review` with plain-language physiological rationale and explicit uncertainty labels.

### Module C: Clinician Verification & Handoff
* **FR-C1 (Human-in-the-Loop Sign-off):** Clinicians can confirm, adjust, or reject each interval and flag. Every override is logged (de-identified) for calibration auditing.
* **FR-C2 (Consult Handoff Export):** Generates a clean, printable A4/mobile PDF containing the redacted 12-lead image, verified measurements, triage tier, and clinician notes, plus an optional expiring read-only link (default TTL: 24 hours).

---

## 5. Non-Functional Requirements & Compliance
* **Privacy by Design (NDPA / GAID 2025):** Health data qualifies as Sensitive Personal Data under Nigeria's NDP Act 2023, and deployments of new AI/automated processing on sensitive data trigger Data Protection Impact Assessment (DPIA) considerations under NDPC guidance. V1 enforces zero-PII cloud storage, explicit clinician attestation, and automated data-retention purge jobs (configurable, default 30 days).
* **Low-Bandwidth Resilience:** Client compresses redacted PNG/WebP payloads to less than 1.2 MB before upload so triage completes reliably on 3G/unstable hospital Wi-Fi.
* **Performance Targets:** Client-side redaction & compression less than 2 s; server quality audit + triage inference less than 8 s (p95).
* **Security & Auditability:** TLS 1.3 in transit, encryption at rest, signed expiring URLs for handoff links, and immutable audit logs for clinician overrides and link access.

---

## 6. Technical Architecture & Core Invariants

### Recommended Stack
* **Frontend (PWA):** Next.js (App Router), TypeScript, Tailwind CSS, HTML5 Canvas (client-side deskew, EXIF strip, PII redaction).
* **Inference Worker:** Python + FastAPI (containerized via Docker) handling image quality checks, grid calibration, waveform analysis, and structured JSON output.
* **Backend & Database:** Supabase / PostgreSQL for de-identified case metadata, clinician accounts, override logs, and short-lived encrypted object storage.

### Core Schema (High-Level)
* `users` (`id`, `role`, `facility_code`, `verified_at`)
* `cases` (`id`, `clinician_id`, `redacted_image_path`, `quality_status`, `triage_tier`, `ai_intervals_json`, `verified_intervals_json`, `expires_at`, `created_at`)
* `override_events` (`id`, `case_id`, `field_name`, `ai_value`, `clinician_value`, `reason`, `created_at`)
* `handoff_links` (`id`, `case_id`, `token_hash`, `expires_at`, `revoked_at`)

### Non-Negotiable Testable Invariants (TDD Targets)
1. **Invariant 1 (Privacy Gate):** *No image containing unredacted metadata (EXIF) or bypassing the client-side redaction attestation flag can be accepted by the inference API.*
2. **Invariant 2 (Quality Gate):** *No strip failing minimum grid-contrast or clipping checks may receive an automated `Routine Review` label.*
3. **Invariant 3 (Link Expiry):** *Any request to a handoff link past `expires_at` or after revocation must return `404/410` with zero image bytes transferred.*

---

## 7. Success Metrics (Pilot Phase)
* **Time to Structured Handoff:** Median capture-to-PDF time less than 90 seconds.
* **Redaction Compliance:** 100% of audited test uploads contain zero readable patient identifiers.
* **Clinician Agreement Rate:** Greater than 85% concordance on interval estimates (after quality gate filtering) and measurable reduction in rejected/blurry referral photos.
* **Override Loop:** 100% of clinician corrections captured in `override_events` to quantify false-positive and false-negative rates before any V2 model tuning.

---

## 8. Two-Week MVP Roadmap

* **Days 1–3 (Privacy & Capture Core):** Next.js PWA shell, camera/upload picker, 4-corner Canvas deskew, header redaction brush, EXIF stripping, and automated test for Invariant 1.
* **Days 4–7 (Inference Worker & Quality Gate):** Dockerized FastAPI service, blur/glare/clipping checks, structured interval extraction + mock/fallback adapter for local TDD, and automated test for Invariant 2.
* **Days 8–10 (Clinician Review & Persistence):** Supabase schema, auth, interactive interval override UI, and `override_events` audit logging.
* **Days 11–14 (Handoff & Pilot Packaging):** PDF consult report generator, expiring share links with Invariant 3 test, seed test strips (normal, AF, artifact-heavy), and end-to-end Docker Compose setup.
