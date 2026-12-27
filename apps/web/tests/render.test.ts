import { describe, expect, it } from "vitest";
import { escapeHtml, renderDenialHtml, renderHandoffHtml, type PublicHandoffCase } from "@/lib/handoff-page";
import type { InferenceResult, TriageTier, VerifiedPayload } from "@/lib/types";

function makeCase(overrides: Partial<PublicHandoffCase> = {}): PublicHandoffCase {
  const intervals = {
    hr_bpm: { value: 92, unit: "bpm", ci_low: 88, ci_high: 96, confidence: "high" as const },
    pr_ms: { value: 168, unit: "ms", ci_low: 150, ci_high: 186, confidence: "high" as const },
    qrs_ms: { value: 90, unit: "ms", ci_low: 84, ci_high: 96, confidence: "high" as const },
    qt_ms: { value: 390, unit: "ms", ci_low: 370, ci_high: 410, confidence: "medium" as const },
    qtc_bazett_ms: { value: 482, unit: "ms", ci_low: 460, ci_high: 500, confidence: "medium" as const },
    qtc_fridericia_ms: { value: 440, unit: "ms", ci_low: 420, ci_high: 460, confidence: "medium" as const },
    axis_deg: { value: 60, unit: "°", ci_low: 50, ci_high: 70, confidence: "high" as const },
  };

  const ai: InferenceResult = {
    schema_version: "1.0",
    quality: {
      status: "pass",
      checks: {},
      blocking_failures: [],
      issues: [],
      recapture_prompts: [],
      metrics: {},
    },
    measurements: {
      source: "image",
      calibration: { px_per_mm: 10, ms_per_px: 4, mv_per_px: 0.01, confidence: "high" },
      intervals,
      features: {
        beats_detected: 9,
        rr_cv: 0.04,
        irregular_rr: false,
        p_waves_present: true,
        st_deviation_mv: 0,
        t_amplitude_mv: 0.25,
        t_width_ms: 160,
        axis_confidence: "high",
        mock: false,
      },
    },
    triage: {
      tier: "prompt_review",
      label: "Prompt Review",
      confidence: "moderate",
      rationale: "Prolonged QTcB requires timely clinician review.",
      uncertainty: "QT measurement is sensitive to T-wave end definition.",
      drivers: [
        {
          code: "qtc_prolonged",
          severity: "prompt",
          label: "QTc prolongation",
          rationale: "QTcB >= 480 ms.",
          guideline_note: "Review QT-prolonging drugs and electrolytes.",
        },
      ],
      guideline_notes: ["Check potassium and magnesium."],
      disclaimer: "Decision support only.",
    },
    measurement_source: "image",
    extraction_error: null,
    redaction_verified: true,
    disclaimer: "Decision support only.",
  };

  const verified: VerifiedPayload = {
    intervals: {
      hr_bpm: { ai_value: 92, value: 92, unit: "bpm", action: "confirm", reason: null },
      qtc_bazett_ms: {
        ai_value: 482,
        value: 496,
        unit: "ms",
        action: "adjust",
        reason: "Manual measurement on lead II",
      },
      pr_ms: { ai_value: 168, value: null, unit: "ms", action: "reject", reason: "Artifact over lead II" },
    },
    triage_tier: { ai_value: "prompt_review", value: "prompt_review", action: "confirm", reason: null },
    flags: {
      qtc_prolonged: {
        action: "confirm",
        value: true,
        label: "QTc prolongation",
        severity: "prompt",
        reason: null,
      },
    },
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
    image_mime_type: "image/webp",
    image_sha256: "a".repeat(64),
    image_bytes: 100_000,
    image_width: 1600,
    image_height: 1000,
    quality_status: "pass",
    quality_report_json: ai.quality,
    triage_tier: "prompt_review",
    ai_intervals_json: ai.measurements,
    ai_result_json: ai,
    verified_intervals_json: verified,
    clinician_notes: "Reviewed. Repeat ECG in 15 minutes.",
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

describe("escapeHtml", () => {
  it("escapes all HTML-significant characters", () => {
    expect(escapeHtml(`<script>alert("x&y'z")</script>`)).toBe(
      "&lt;script&gt;alert(&quot;x&amp;y&#39;z&quot;)&lt;/script&gt;",
    );
    expect(escapeHtml(null)).toBe("");
  });
});

describe("public handoff page renderer", () => {
  it("renders verified values, overrides, flags, and the read-only image endpoint", () => {
    const token = "abc_DEF-1234567890abcdefghijklmnop";
    const html = renderHandoffHtml(makeCase(), token, new Date("2026-03-02T12:00:00.000Z"));
    expect(html).toContain("CardioBridge handoff - CB-12345678");
    expect(html).toContain("Read-only consult handoff");
    expect(html).toContain("Prompt Review");
    expect(html).toContain("496 ms");
    expect(html).toContain("Adjusted");
    expect(html).toContain("Manual measurement on lead II");
    expect(html).toContain("Not reported");
    expect(html).toContain("Rejected");
    expect(html).toContain("QTc prolongation");
    expect(html).toContain("Clinician confirmed");
    expect(html).toContain("Dr. Ada Okafor");
    expect(html).toContain(`src="/handoff/${token}/image"`);
    expect(html).toContain("Link access expires");
  });

  it("escapes clinician-controlled content to prevent HTML/script injection", () => {
    const hostile = `<img src=x onerror="alert('pwned')">`;
    const html = renderHandoffHtml(
      makeCase({ clinician_notes: hostile }),
      "abc_DEF-1234567890abcdefghijklmnop",
      new Date("2026-03-02T12:00:00.000Z"),
    );
    expect(html).not.toContain(hostile);
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(&#39;pwned&#39;)&quot;&gt;");
  });

  it("shows the overridden tier when the clinician changed the AI tier", () => {
    const row = makeCase();
    row.verified_intervals_json = {
      ...row.verified_intervals_json!,
      triage_tier: {
        ai_value: "routine_review" as TriageTier,
        value: "urgent_escalation",
        action: "adjust",
        reason: "ST elevation on review",
      },
    };
    const html = renderHandoffHtml(row, "abc_DEF-1234567890abcdefghijklmnop", new Date("2026-03-02T12:00:00.000Z"));
    expect(html).toContain("Urgent Escalation");
    expect(html).toContain("overridden by clinician");
  });

  it("handles quality-failed cases with withheld measurements", () => {
    const row = makeCase();
    row.ai_result_json = {
      ...row.ai_result_json,
      measurements: null,
      triage: { ...row.ai_result_json.triage, tier: "unclassified", drivers: [] },
    };
    row.ai_intervals_json = null;
    row.triage_tier = "unclassified";
    row.quality_status = "fail";
    row.quality_report_json = {
      ...row.ai_result_json.quality,
      status: "fail",
      issues: [
        { code: "grid_contrast_low", severity: "fail", message: "Grid contrast too low.", detail: "Recapture." },
      ],
      blocking_failures: ["grid_contrast"],
      recapture_prompts: ["Retake in even lighting."],
    };
    row.verified_intervals_json = {
      intervals: {},
      triage_tier: { ai_value: "unclassified", value: "unclassified", action: "confirm", reason: null },
      flags: {},
      verified_at: "2026-03-01T12:30:00.000Z",
      verifier: row.verified_intervals_json!.verifier,
    };
    const html = renderHandoffHtml(row, "abc_DEF-1234567890abcdefghijklmnop", new Date("2026-03-02T12:00:00.000Z"));
    expect(html).toContain("Unclassified");
    expect(html).toContain("Automated interval measurements were withheld");
    expect(html).toContain("Grid contrast too low.");
    expect(html).toContain("No automated high-risk flags were raised");
  });
});

describe("denial pages", () => {
  it("returns minimal HTML with no case data or token for 404 and 410", () => {
    const notFound = renderDenialHtml(404);
    const gone = renderDenialHtml(410);
    expect(notFound).toContain("was not found");
    expect(notFound).not.toContain("expired or been revoked");
    expect(gone).toContain("expired or been revoked");
    expect(gone).toContain("No ECG image or case data was returned");
    for (const html of [notFound, gone]) {
      expect(html).not.toContain("/image");
      expect(html).not.toContain("<img");
    }
  });
});
