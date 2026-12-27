export type Confidence = "high" | "medium" | "low";

export type TriageTier =
  | "urgent_escalation"
  | "prompt_review"
  | "routine_review"
  | "unclassified";

export type IntervalKey =
  | "hr_bpm"
  | "pr_ms"
  | "qrs_ms"
  | "qt_ms"
  | "qtc_bazett_ms"
  | "qtc_fridericia_ms"
  | "axis_deg";

export interface IntervalMeasurement {
  value: number | null;
  unit: string;
  ci_low: number | null;
  ci_high: number | null;
  confidence: Confidence;
  note?: string;
}

export interface Measurements {
  source: string;
  calibration: {
    px_per_mm: number;
    ms_per_px: number;
    mv_per_px: number;
    confidence: string;
  };
  intervals: Record<IntervalKey, IntervalMeasurement>;
  features: {
    beats_detected: number;
    duration_sec?: number;
    rr_cv: number;
    irregular_rr: boolean;
    p_waves_present: boolean;
    p_present_fraction?: number;
    st_deviation_mv: number;
    t_amplitude_mv: number;
    t_width_ms: number | null;
    axis_confidence: string;
    mock: boolean;
  };
}

export interface QualityCheck {
  status: "pass" | "warn" | "fail";
  message: string;
  [key: string]: unknown;
}

export interface QualityIssue {
  code: string;
  severity: "warn" | "fail";
  message: string;
  detail: string;
}

export interface QualityReport {
  status: "pass" | "warn" | "fail";
  checks: Record<string, QualityCheck>;
  blocking_failures: string[];
  issues: QualityIssue[];
  recapture_prompts: string[];
  metrics: Record<string, number>;
}

export interface TriageDriver {
  code: string;
  severity: "urgent" | "prompt";
  label: string;
  rationale: string;
  guideline_note?: string | null;
}

export interface TriageResult {
  tier: TriageTier;
  label: string;
  confidence: string;
  rationale: string;
  uncertainty: string;
  drivers: TriageDriver[];
  guideline_notes: string[];
  disclaimer: string;
}

export interface InferenceResult {
  schema_version: string;
  quality: QualityReport;
  measurements: Measurements | null;
  triage: TriageResult;
  measurement_source: string | null;
  extraction_error: string | null;
  redaction_verified: boolean;
  disclaimer: string;
  input_summary?: {
    mime_type: string;
    bytes: number;
    width: number;
    height: number;
  };
}

export type Role =
  | "junior_doctor"
  | "ecg_technologist"
  | "nurse"
  | "consultant_cardiologist"
  | "admin";

export interface SessionUser {
  id: string;
  email: string;
  full_name: string;
  role: Role;
  facility_code: string;
  verified_at: string | null;
}

export interface CaseRow {
  id: string;
  clinician_id: string;
  facility_code: string;
  redacted_image_path: string;
  image_mime_type: "image/png" | "image/webp";
  image_sha256: string;
  image_bytes: number;
  image_width: number;
  image_height: number;
  quality_status: "pass" | "warn" | "fail";
  quality_report_json: QualityReport;
  triage_tier: TriageTier;
  ai_intervals_json: Measurements | null;
  ai_result_json: InferenceResult;
  verified_intervals_json: VerifiedPayload | null;
  clinician_notes: string | null;
  status: "awaiting_review" | "signed_off";
  signed_off_at: string | null;
  signed_off_by: string | null;
  expires_at: string;
  purged_at: string | null;
  created_at: string;
  signed_off_by_name?: string | null;
  clinician_name?: string | null;
}

export interface VerifiedIntervalEntry {
  ai_value: number | null;
  value: number | null;
  unit: string;
  action: DecisionAction;
  reason: string | null;
}

export interface VerifiedFlagEntry {
  action: "confirm" | "reject";
  value: boolean;
  label: string;
  severity: "urgent" | "prompt";
  reason: string | null;
}

export type DecisionAction = "confirm" | "adjust" | "reject";

export interface VerifiedPayload {
  intervals: Record<string, VerifiedIntervalEntry>;
  triage_tier: {
    ai_value: TriageTier;
    value: TriageTier;
    action: "confirm" | "adjust";
    reason: string | null;
  };
  flags: Record<string, VerifiedFlagEntry>;
  verified_at: string;
  verifier: {
    id: string;
    full_name: string;
    role: Role;
    facility_code: string;
    verified_at?: string;
  };
}

export interface HandoffLinkView {
  id: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
  last_accessed_at: string | null;
  access_count: number;
  status: "active" | "expired" | "revoked";
}
