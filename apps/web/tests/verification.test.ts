import { describe, expect, it } from "vitest";
import {
  buildVerifiedPayload,
  effectiveTier,
  requiredFields,
  validateVerification,
  verifiedIntervalValue,
  type VerificationRequest,
} from "@/lib/verification";
import type { InferenceResult, IntervalKey, SessionUser, TriageTier } from "@/lib/types";

const INTERVAL_KEYS: IntervalKey[] = [
  "hr_bpm",
  "pr_ms",
  "qrs_ms",
  "qt_ms",
  "qtc_bazett_ms",
  "qtc_fridericia_ms",
  "axis_deg",
];

function makeAiResult(overrides: { tier?: TriageTier; drivers?: InferenceResult["triage"]["drivers"] } = {}): InferenceResult {
  const intervals = Object.fromEntries(
    INTERVAL_KEYS.map((key) => [
      key,
      { value: 100, unit: key === "hr_bpm" ? "bpm" : key === "axis_deg" ? "°" : "ms", ci_low: null, ci_high: null, confidence: "high" as const },
    ]),
  ) as InferenceResult["measurements"] extends infer M ? (M extends { intervals: infer I } ? I : never) : never;

  const triage = {
    tier: overrides.tier ?? ("prompt_review" as TriageTier),
    label: "Prompt Review",
    confidence: "moderate",
    rationale: "Tachycardia with irregular rhythm.",
    uncertainty: "Limited leads.",
    drivers: overrides.drivers ?? [
      {
        code: "tachycardia",
        severity: "prompt" as const,
        label: "Tachycardia",
        rationale: "HR above 100 bpm.",
        guideline_note: null,
      },
      {
        code: "irregular_rr",
        severity: "prompt" as const,
        label: "Irregular RR intervals",
        rationale: "RR CV elevated.",
        guideline_note: null,
      },
    ],
    guideline_notes: [],
    disclaimer: "Decision support only.",
  };

  return {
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
        beats_detected: 8,
        rr_cv: 0.2,
        irregular_rr: true,
        p_waves_present: false,
        st_deviation_mv: 0,
        t_amplitude_mv: 0.2,
        t_width_ms: 160,
        axis_confidence: "high",
        mock: false,
      },
    },
    triage,
    measurement_source: "image",
    extraction_error: null,
    redaction_verified: true,
    disclaimer: "Decision support only.",
  };
}

function confirmedDecisions(ai: InferenceResult): Record<string, { action: "confirm" }> {
  const out: Record<string, { action: "confirm" }> = {};
  for (const field of requiredFields(ai)) out[field.key] = { action: "confirm" };
  return out;
}

const USER: SessionUser = {
  id: "user-1",
  email: "doctor@cardiobridge.local",
  full_name: "Dr. Ada Okafor",
  role: "junior_doctor",
  facility_code: "PHC-LAG-001",
  verified_at: "2026-01-01T00:00:00.000Z",
};

describe("validateVerification", () => {
  it("enumerates every required field: intervals, triage tier, and each flag", () => {
    const fields = requiredFields(makeAiResult());
    expect(fields.filter((f) => f.kind === "interval").map((f) => f.key)).toEqual(INTERVAL_KEYS);
    expect(fields.find((f) => f.kind === "triage_tier")?.key).toBe("triage_tier");
    expect(fields.filter((f) => f.kind === "flag").map((f) => f.key)).toEqual([
      "flag:tachycardia",
      "flag:irregular_rr",
    ]);
  });

  it("rejects a missing request body, missing attestation, or missing decisions", () => {
    const ai = makeAiResult();
    expect(validateVerification(ai, null)).toMatchObject({ ok: false });
    expect(validateVerification(ai, { decisions: confirmedDecisions(ai) })).toMatchObject({ ok: false });
    const noDecisions = validateVerification(ai, { attestation: true });
    expect(noDecisions.ok).toBe(false);
    if (!noDecisions.ok) expect(noDecisions.errors.join(" ")).toMatch(/decision/i);
  });

  it("accepts a complete confirm-all attestation", () => {
    const ai = makeAiResult();
    const result = validateVerification(ai, {
      attestation: true,
      decisions: confirmedDecisions(ai),
      notes: "  Reviewed against source ECG.  ",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.decisions).toHaveLength(10);
    expect(result.value.decisions.every((d) => d.action === "confirm")).toBe(true);
    expect(result.value.notes).toBe("Reviewed against source ECG.");
    expect(result.value.triage_tier).toMatchObject({ value: "prompt_review", action: "confirm" });
    expect(result.value.flags.tachycardia.action).toBe("confirm");
    expect(result.value.intervals.hr_bpm).toMatchObject({ value: 100, action: "confirm" });
  });

  it("requires a decision for every field and rejects unknown keys", () => {
    const ai = makeAiResult();
    const decisions = confirmedDecisions(ai);
    delete decisions.qrs_ms;
    const missing = validateVerification(ai, { attestation: true, decisions });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.errors.join(" ")).toMatch(/QRS duration/);

    const unknown = validateVerification(ai, {
      attestation: true,
      decisions: { ...confirmedDecisions(ai), injected: { action: "confirm" } },
    });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.errors.join(" ")).toMatch(/Unknown decision field/);
  });

  it("requires a clinical reason when adjusting an interval and enforces bounds", () => {
    const ai = makeAiResult();
    const base = (): Record<string, { action: string; value?: unknown; reason?: string }> => confirmedDecisions(ai);

    const noReason = validateVerification(ai, {
      attestation: true,
      decisions: { ...base(), hr_bpm: { action: "adjust", value: 112 } },
    });
    expect(noReason.ok).toBe(false);
    if (!noReason.ok) expect(noReason.errors.join(" ")).toMatch(/reason is required/);

    const outOfRange = validateVerification(ai, {
      attestation: true,
      decisions: { ...base(), hr_bpm: { action: "adjust", value: 999, reason: "Manual count" } },
    });
    expect(outOfRange.ok).toBe(false);
    if (!outOfRange.ok) expect(outOfRange.errors.join(" ")).toMatch(/between 20 and 300/);

    const nonNumeric = validateVerification(ai, {
      attestation: true,
      decisions: { ...base(), hr_bpm: { action: "adjust", value: "abc", reason: "Manual count" } },
    });
    expect(nonNumeric.ok).toBe(false);

    const valid = validateVerification(ai, {
      attestation: true,
      decisions: { ...base(), hr_bpm: { action: "adjust", value: 112.34, reason: "Manual count from lead II" } },
    });
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    expect(valid.value.intervals.hr_bpm).toMatchObject({
      ai_value: 100,
      value: 112.3,
      action: "adjust",
      reason: "Manual count from lead II",
    });
    const override = valid.value.decisions.find((d) => d.fieldName === "hr_bpm");
    expect(override).toMatchObject({ aiValue: 100, clinicianValue: 112.3, action: "adjust" });
  });

  it("requires a reason when rejecting an interval and records null (Not reported)", () => {
    const ai = makeAiResult();
    const decisions = confirmedDecisions(ai) as Record<string, { action: string; reason?: string }>;
    decisions.pr_ms = { action: "reject" };
    expect(validateVerification(ai, { attestation: true, decisions }).ok).toBe(false);

    decisions.pr_ms = { action: "reject", reason: "Artifact over lead II" };
    const result = validateVerification(ai, { attestation: true, decisions });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.intervals.pr_ms).toMatchObject({
      value: null,
      ai_value: 100,
      action: "reject",
      reason: "Artifact over lead II",
    });
  });

  it("requires a valid different tier and a reason for triage-tier overrides", () => {
    const ai = makeAiResult();
    const base = (): Record<string, { action: string; value?: unknown; reason?: string }> => confirmedDecisions(ai);

    const badTier = validateVerification(ai, {
      attestation: true,
      decisions: { ...base(), triage_tier: { action: "adjust", value: "bogus", reason: "x" } },
    });
    expect(badTier.ok).toBe(false);

    const noReason = validateVerification(ai, {
      attestation: true,
      decisions: { ...base(), triage_tier: { action: "adjust", value: "urgent_escalation" } },
    });
    expect(noReason.ok).toBe(false);

    const rejectedTier = validateVerification(ai, {
      attestation: true,
      decisions: { ...base(), triage_tier: { action: "reject", reason: "x" } },
    });
    expect(rejectedTier.ok).toBe(false);

    const valid = validateVerification(ai, {
      attestation: true,
      decisions: {
        ...base(),
        triage_tier: { action: "adjust", value: "urgent_escalation", reason: "ST elevation on manual review" },
      },
    });
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    expect(valid.value.triage_tier).toMatchObject({
      ai_value: "prompt_review",
      value: "urgent_escalation",
      action: "adjust",
    });
  });

  it("allows flags to be confirmed or dismissed, with a reason for dismissal", () => {
    const ai = makeAiResult();
    const base = (): Record<string, { action: string; reason?: string }> => confirmedDecisions(ai);

    const noReason = validateVerification(ai, {
      attestation: true,
      decisions: { ...base(), "flag:tachycardia": { action: "reject" } },
    });
    expect(noReason.ok).toBe(false);
    if (!noReason.ok) expect(noReason.errors.join(" ")).toMatch(/reason is required/);

    const badAction = validateVerification(ai, {
      attestation: true,
      decisions: { ...base(), "flag:tachycardia": { action: "adjust", reason: "x" } },
    });
    expect(badAction.ok).toBe(false);

    const valid = validateVerification(ai, {
      attestation: true,
      decisions: {
        ...base(),
        "flag:irregular_rr": { action: "reject", reason: "Confirmed sinus on manual review" },
      },
    });
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    expect(valid.value.flags.irregular_rr).toMatchObject({
      action: "reject",
      value: false,
      reason: "Confirmed sinus on manual review",
    });
    expect(valid.value.flags.tachycardia).toMatchObject({ action: "confirm", value: true });
  });

  it("enforces the 4000 character notes limit", () => {
    const ai = makeAiResult();
    const result = validateVerification(ai, {
      attestation: true,
      decisions: confirmedDecisions(ai),
      notes: "x".repeat(4001),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toMatch(/4000/);
  });

  it("works for quality-failed cases with no measurements (tier + flags only)", () => {
    const ai = makeAiResult({ tier: "unclassified", drivers: [] });
    ai.measurements = null;
    const result = validateVerification(ai as InferenceResult, {
      attestation: true,
      decisions: { triage_tier: { action: "adjust", value: "unclassified", reason: "Manual review required" } },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.intervals).toEqual({});
    expect(result.value.flags).toEqual({});
  });
});

describe("buildVerifiedPayload & helpers", () => {
  it("embeds the clinician verifier and timestamp; effective tier and interval helpers read it back", () => {
    const ai = makeAiResult();
    const decisions: VerificationRequest["decisions"] = {
      ...confirmedDecisions(ai),
      hr_bpm: { action: "adjust", value: 118, reason: "Manual" },
    };
    const validation = validateVerification(ai, { attestation: true, decisions });
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;

    const verifiedIso = "2026-03-01T12:30:00.000Z";
    const payload = buildVerifiedPayload(USER, validation.value, verifiedIso);
    expect(payload.verified_at).toBe(verifiedIso);
    expect(payload.verifier).toEqual({
      id: "user-1",
      full_name: "Dr. Ada Okafor",
      role: "junior_doctor",
      facility_code: "PHC-LAG-001",
      verified_at: verifiedIso,
    });

    expect(effectiveTier(payload, "unclassified")).toBe("prompt_review");
    expect(effectiveTier(null, "unclassified")).toBe("unclassified");
    expect(verifiedIntervalValue(payload, "hr_bpm", 100)).toEqual({
      value: 118,
      action: "adjust",
      reason: "Manual",
      ai_value: 100,
    });
    expect(verifiedIntervalValue(payload, "qt_ms", 100)).toEqual({
      value: 100,
      action: "confirm",
      reason: null,
      ai_value: 100,
    });
  });
});
