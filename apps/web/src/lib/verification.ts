import { INTERVAL_FIELDS, TIER_META, TIERS } from "./clinical";
import type {
  DecisionAction,
  InferenceResult,
  IntervalKey,
  SessionUser,
  TriageTier,
  VerifiedFlagEntry,
  VerifiedIntervalEntry,
  VerifiedPayload,
} from "./types";

export interface DecisionInput {
  action?: string;
  value?: unknown;
  reason?: unknown;
}

export interface VerificationRequest {
  decisions?: Record<string, DecisionInput>;
  notes?: unknown;
  attestation?: unknown;
}

export interface RequiredField {
  key: string;
  kind: "interval" | "triage_tier" | "flag";
  label: string;
  intervalKey?: IntervalKey;
  flagCode?: string;
}

export interface NormalizedDecision {
  fieldName: string;
  kind: "interval" | "triage_tier" | "flag";
  action: DecisionAction;
  aiValue: number | string | boolean | null;
  clinicianValue: number | string | boolean | null;
  reason: string | null;
}

export interface NormalizedVerification {
  decisions: NormalizedDecision[];
  notes: string;
  intervals: VerifiedPayload["intervals"];
  triage_tier: VerifiedPayload["triage_tier"];
  flags: VerifiedPayload["flags"];
}

export type VerificationValidation =
  | { ok: true; value: NormalizedVerification }
  | { ok: false; errors: string[] };

export const INTERVAL_BOUNDS: Record<IntervalKey, [number, number]> = {
  hr_bpm: [20, 300],
  pr_ms: [50, 500],
  qrs_ms: [40, 300],
  qt_ms: [100, 800],
  qtc_bazett_ms: [100, 800],
  qtc_fridericia_ms: [100, 800],
  axis_deg: [-180, 180],
};

export function requiredFields(aiResult: InferenceResult): RequiredField[] {
  const fields: RequiredField[] = [];
  const intervals = aiResult.measurements?.intervals;
  if (intervals) {
    for (const meta of INTERVAL_FIELDS) {
      if (intervals[meta.key]) {
        fields.push({
          key: meta.key,
          kind: "interval",
          label: meta.label,
          intervalKey: meta.key,
        });
      }
    }
  }
  fields.push({ key: "triage_tier", kind: "triage_tier", label: "Triage tier" });
  for (const driver of aiResult.triage.drivers) {
    fields.push({
      key: `flag:${driver.code}`,
      kind: "flag",
      label: driver.label,
      flagCode: driver.code,
    });
  }
  return fields;
}

function cleanReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function validateVerification(
  aiResult: InferenceResult,
  input: VerificationRequest | null | undefined,
): VerificationValidation {
  if (!input || typeof input !== "object") {
    return { ok: false, errors: ["Request body is required."] };
  }
  if (input.attestation !== true) {
    return {
      ok: false,
      errors: ["Clinician attestation is required: confirm you reviewed the source ECG and verified these values."],
    };
  }
  if (!input.decisions || typeof input.decisions !== "object") {
    return { ok: false, errors: ["A decision is required for every interval, the triage tier, and every flag."] };
  }

  const required = requiredFields(aiResult);
  const errors: string[] = [];
  const normalizedDecisions: NormalizedDecision[] = [];
  const intervals: Record<string, VerifiedIntervalEntry> = {};
  const flags: Record<string, VerifiedFlagEntry> = {};
  let triageTierEntry: VerifiedPayload["triage_tier"] | null = null;

  const allowedKeys = new Set(required.map((f) => f.key));
  for (const key of Object.keys(input.decisions)) {
    if (!allowedKeys.has(key)) {
      errors.push(`Unknown decision field: ${key}`);
    }
  }

  for (const field of required) {
    const decision = input.decisions[field.key];
    if (!decision || typeof decision !== "object") {
      errors.push(`${field.label}: a decision is required.`);
      continue;
    }
    const action = decision.action as DecisionAction;
    if (!["confirm", "adjust", "reject"].includes(action)) {
      errors.push(`${field.label}: action must be confirm, adjust, or reject.`);
      continue;
    }
    const reason = cleanReason(decision.reason);

    if (field.kind === "interval" && field.intervalKey) {
      const key = field.intervalKey;
      const aiItem = aiResult.measurements?.intervals[key];
      if (!aiItem) continue;
      const aiValue = aiItem.value;
      if (action === "confirm") {
        intervals[key] = {
          ai_value: aiValue,
          value: aiValue,
          unit: aiItem.unit,
          action: "confirm",
          reason,
        };
        normalizedDecisions.push({
          fieldName: key,
          kind: "interval",
          action,
          aiValue,
          clinicianValue: aiValue,
          reason,
        });
      } else if (action === "adjust") {
        const numeric = typeof decision.value === "number" ? decision.value : Number(decision.value);
        const [min, max] = INTERVAL_BOUNDS[key];
        if (!Number.isFinite(numeric) || numeric < min || numeric > max) {
          errors.push(`${field.label}: adjusted value must be between ${min} and ${max} ${aiItem.unit}.`);
          continue;
        }
        if (!reason) {
          errors.push(`${field.label}: a reason is required when adjusting a value.`);
          continue;
        }
        const rounded = Math.round(numeric * 10) / 10;
        intervals[key] = {
          ai_value: aiValue,
          value: rounded,
          unit: aiItem.unit,
          action: "adjust",
          reason,
        };
        normalizedDecisions.push({
          fieldName: key,
          kind: "interval",
          action,
          aiValue,
          clinicianValue: rounded,
          reason,
        });
      } else {
        if (!reason) {
          errors.push(`${field.label}: a reason is required when rejecting a value.`);
          continue;
        }
        intervals[key] = {
          ai_value: aiValue,
          value: null,
          unit: aiItem.unit,
          action: "reject",
          reason,
        };
        normalizedDecisions.push({
          fieldName: key,
          kind: "interval",
          action,
          aiValue,
          clinicianValue: null,
          reason,
        });
      }
      continue;
    }

    if (field.kind === "triage_tier") {
      const aiTier = aiResult.triage.tier;
      if (action === "confirm") {
        triageTierEntry = {
          ai_value: aiTier,
          value: aiTier,
          action: "confirm",
          reason,
        };
        normalizedDecisions.push({
          fieldName: "triage_tier",
          kind: "triage_tier",
          action,
          aiValue: aiTier,
          clinicianValue: aiTier,
          reason,
        });
      } else if (action === "adjust") {
        if (typeof decision.value !== "string" || !TIERS.includes(decision.value as TriageTier)) {
          errors.push("Triage tier: override value must be a valid triage tier.");
          continue;
        }
        if (!reason) {
          errors.push("Triage tier: a reason is required when overriding the AI tier.");
          continue;
        }
        const value = decision.value as TriageTier;
        triageTierEntry = {
          ai_value: aiTier,
          value,
          action: "adjust",
          reason,
        };
        normalizedDecisions.push({
          fieldName: "triage_tier",
          kind: "triage_tier",
          action,
          aiValue: aiTier,
          clinicianValue: value,
          reason,
        });
      } else {
        errors.push("Triage tier: use confirm or adjust (choose Unclassified if the AI tier should not stand).");
      }
      continue;
    }

    if (field.kind === "flag" && field.flagCode) {
      const driver = aiResult.triage.drivers.find((d) => d.code === field.flagCode);
      if (!driver) continue;
      if (action === "confirm") {
        flags[field.flagCode] = {
          action: "confirm",
          value: true,
          label: driver.label,
          severity: driver.severity,
          reason,
        };
        normalizedDecisions.push({
          fieldName: `flag:${field.flagCode}`,
          kind: "flag",
          action: "confirm",
          aiValue: true,
          clinicianValue: true,
          reason,
        });
      } else if (action === "reject") {
        if (!reason) {
          errors.push(`${field.label}: a reason is required when dismissing a flag.`);
          continue;
        }
        flags[field.flagCode] = {
          action: "reject",
          value: false,
          label: driver.label,
          severity: driver.severity,
          reason,
        };
        normalizedDecisions.push({
          fieldName: `flag:${field.flagCode}`,
          kind: "flag",
          action: "reject",
          aiValue: true,
          clinicianValue: false,
          reason,
        });
      } else {
        errors.push(`${field.label}: flags can only be confirmed or dismissed.`);
      }
    }
  }

  let notes = "";
  if (input.notes !== undefined && input.notes !== null) {
    if (typeof input.notes !== "string") {
      errors.push("Clinician notes must be text.");
    } else {
      notes = input.notes.trim();
      if (notes.length > 4000) {
        errors.push("Clinician notes must be 4000 characters or fewer.");
      }
    }
  }

  if (errors.length > 0 || !triageTierEntry) {
    return { ok: false, errors: errors.length > 0 ? errors : ["Verification could not be completed."] };
  }

  return {
    ok: true,
    value: {
      decisions: normalizedDecisions,
      notes,
      intervals,
      triage_tier: triageTierEntry,
      flags,
    },
  };
}

export function buildVerifiedPayload(
  user: SessionUser,
  normalized: Pick<NormalizedVerification, "intervals" | "triage_tier" | "flags">,
  verifiedAtIso: string,
): VerifiedPayload {
  return {
    intervals: normalized.intervals,
    triage_tier: normalized.triage_tier,
    flags: normalized.flags,
    verified_at: verifiedAtIso,
    verifier: {
      id: user.id,
      full_name: user.full_name,
      role: user.role,
      facility_code: user.facility_code,
      verified_at: verifiedAtIso,
    },
  };
}

export function effectiveTier(verified: VerifiedPayload | null | undefined, fallback: TriageTier): TriageTier {
  return verified?.triage_tier?.value ?? fallback;
}

export function verifiedIntervalValue(
  verified: VerifiedPayload | null | undefined,
  key: IntervalKey,
  fallback: number | null,
): { value: number | null; action: DecisionAction; reason: string | null; ai_value: number | null } {
  const entry = verified?.intervals?.[key];
  if (!entry) {
    return { value: fallback, action: "confirm", reason: null, ai_value: fallback };
  }
  return {
    value: entry.value,
    action: entry.action,
    reason: entry.reason,
    ai_value: entry.ai_value,
  };
}

export function tierDisplayLabel(tier: TriageTier): string {
  return TIER_META[tier]?.label ?? tier;
}
