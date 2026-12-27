import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { generateCasePdf } from "@/lib/pdf";
import type { CaseRow, InferenceResult, VerifiedPayload } from "@/lib/types";

const FIXTURE = path.resolve(__dirname, "..", "..", "..", "fixtures", "normal_sinus.png");

function makeCase(overrides: Partial<CaseRow> = {}): CaseRow {
  const intervals = {
    hr_bpm: { value: 72.3, unit: "bpm", ci_low: 69.1, ci_high: 75.5, confidence: "high" as const },
    pr_ms: { value: 170, unit: "ms", ci_low: 162, ci_high: 178, confidence: "high" as const },
    qrs_ms: { value: 90, unit: "ms", ci_low: 86, ci_high: 94, confidence: "high" as const },
    qt_ms: { value: 390, unit: "ms", ci_low: 378, ci_high: 402, confidence: "high" as const },
    qtc_bazett_ms: { value: 428.1, unit: "ms", ci_low: 415, ci_high: 441, confidence: "high" as const },
    qtc_fridericia_ms: { value: 402.3, unit: "ms", ci_low: 392, ci_high: 412, confidence: "high" as const },
    axis_deg: { value: 60.7, unit: "°", ci_low: 56, ci_high: 65, confidence: "high" as const },
  };

  const ai: InferenceResult = {
    schema_version: "1.0",
    quality: {
      status: "pass",
      checks: { grid_contrast: { status: "pass", message: "Grid contrast adequate." } },
      blocking_failures: [],
      issues: [],
      recapture_prompts: [],
      metrics: {},
    },
    measurements: {
      source: "image",
      calibration: { px_per_mm: 10, ms_per_px: 4, mv_per_px: 1, confidence: "high" },
      intervals,
      features: {
        beats_detected: 12,
        duration_sec: 10,
        rr_cv: 0.03,
        irregular_rr: false,
        p_waves_present: true,
        p_present_fraction: 1,
        st_deviation_mv: 0,
        t_amplitude_mv: 0.3,
        t_width_ms: 160,
        axis_confidence: "high",
        mock: false,
      },
    },
    triage: {
      tier: "routine_review",
      label: "Routine Review",
      confidence: "high",
      rationale: "Normal sinus rhythm at 72 bpm with no automated high-risk flags.",
      uncertainty: "Automated interval estimates are decision support; clinician review required.",
      drivers: [],
      guideline_notes: ["No automated high-risk features detected."],
      disclaimer: "Clinical decision support only. Not an autonomous diagnosis.",
    },
    measurement_source: "image",
    extraction_error: null,
    redaction_verified: true,
    disclaimer: "Clinical decision support only. Not an autonomous diagnosis.",
  };

  const verified: VerifiedPayload = {
    intervals: {
      hr_bpm: { ai_value: 72.3, value: 72.3, unit: "bpm", action: "confirm", reason: null },
      pr_ms: { ai_value: 170, value: 170, unit: "ms", action: "confirm", reason: null },
      qrs_ms: { ai_value: 90, value: 90, unit: "ms", action: "confirm", reason: null },
      qt_ms: { ai_value: 390, value: 390, unit: "ms", action: "confirm", reason: null },
      qtc_bazett_ms: { ai_value: 428.1, value: 428.1, unit: "ms", action: "confirm", reason: null },
      qtc_fridericia_ms: { ai_value: 402.3, value: 402.3, unit: "ms", action: "confirm", reason: null },
      axis_deg: { ai_value: 60.7, value: 60.7, unit: "°", action: "confirm", reason: null },
    },
    triage_tier: { ai_value: "routine_review", value: "routine_review", action: "confirm", reason: null },
    flags: {},
    verified_at: "2026-03-01T12:30:00.000Z",
    verifier: {
      id: "user-1",
      full_name: "Dr. Ada Okafor",
      role: "junior_doctor",
      facility_code: "PHC-LAG-001",
      verified_at: "2026-03-01T12:30:00.000Z",
    },
  };

  return {
    id: "12345678-1234-4321-8765-1234567890ab",
    clinician_id: "user-1",
    facility_code: "PHC-LAG-001",
    redacted_image_path: "cases/12345678-1234-4321-8765-1234567890ab.enc",
    image_mime_type: "image/png",
    image_sha256: "a".repeat(64),
    image_bytes: 100_000,
    image_width: 1600,
    image_height: 1000,
    quality_status: "pass",
    quality_report_json: ai.quality,
    triage_tier: "routine_review",
    ai_intervals_json: ai.measurements,
    ai_result_json: ai,
    verified_intervals_json: verified,
    clinician_notes: "Reviewed against source ECG. Standard follow-up.\nNon-ASCII check: ≥ 480 ms — no interval prolongation.",
    status: "signed_off",
    signed_off_at: "2026-03-01T12:30:00.000Z",
    signed_off_by: "user-1",
    expires_at: "2026-03-31T12:00:00.000Z",
    purged_at: null,
    created_at: "2026-03-01T12:00:00.000Z",
    signed_off_by_name: "Dr. Ada Okafor",
    ...overrides,
  };
}

describe("generateCasePdf", () => {
  it("produces a valid, loadable A4 PDF embedding the redacted image", async () => {
    const image = await readFile(FIXTURE);
    const bytes = await generateCasePdf(makeCase(), image);
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(10_000);

    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
    const [page] = doc.getPages();
    expect(Math.round(page.getWidth())).toBe(595);
    expect(Math.round(page.getHeight())).toBe(842);
    expect(doc.getTitle()).toContain("CB-12345678");
    expect(doc.getAuthor()).toBe("CardioBridge Clinical Decision Support");
  });

  it("handles a quality-failed case without measurements and with quality/override notes", async () => {
    const image = await readFile(FIXTURE);
    const base = makeCase();
    const ai: InferenceResult = {
      ...base.ai_result_json,
      measurements: null,
      triage: {
        ...base.ai_result_json.triage,
        tier: "unclassified",
        rationale: "Image quality gate failed; automated interpretation withheld.",
        uncertainty: "Recapture recommended.",
        drivers: [],
      },
      extraction_error: "Quality gate failed.",
    };
    const row = makeCase({
      quality_status: "fail",
      triage_tier: "unclassified",
      ai_intervals_json: null,
      ai_result_json: ai,
      verified_intervals_json: {
        intervals: {},
        triage_tier: { ai_value: "unclassified", value: "unclassified", action: "confirm", reason: null },
        flags: {},
        verified_at: "2026-03-01T12:30:00.000Z",
        verifier: base.verified_intervals_json!.verifier,
      },
      quality_report_json: {
        ...base.quality_report_json,
        status: "fail",
        blocking_failures: ["grid_contrast"],
        issues: [
          { code: "grid_contrast_low", severity: "fail", message: "Grid contrast too low.", detail: "Retake in even lighting." },
        ],
        recapture_prompts: ["Retake in even lighting."],
      },
      clinician_notes: null,
    });
    const bytes = await generateCasePdf(row, image);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
  });

  it("still emits a PDF when the image cannot be embedded", async () => {
    const bytes = await generateCasePdf(makeCase(), Buffer.from("not-an-image"));
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
  });
});
