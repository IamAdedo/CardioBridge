import type { IntervalKey, TriageTier } from "./types";

export interface IntervalFieldMeta {
  key: IntervalKey;
  label: string;
  short: string;
  unit: string;
  reference: string;
  decimals: number;
}

export const INTERVAL_FIELDS: IntervalFieldMeta[] = [
  { key: "hr_bpm", label: "Heart rate", short: "HR", unit: "bpm", reference: "60–100 bpm", decimals: 0 },
  { key: "pr_ms", label: "PR interval", short: "PR", unit: "ms", reference: "120–200 ms", decimals: 0 },
  { key: "qrs_ms", label: "QRS duration", short: "QRS", unit: "ms", reference: "< 120 ms", decimals: 0 },
  { key: "qt_ms", label: "QT interval", short: "QT", unit: "ms", reference: "rate-dependent", decimals: 0 },
  {
    key: "qtc_bazett_ms",
    label: "QTc (Bazett)",
    short: "QTcB",
    unit: "ms",
    reference: "flag ≥ 480 ms",
    decimals: 0,
  },
  {
    key: "qtc_fridericia_ms",
    label: "QTc (Fridericia)",
    short: "QTcF",
    unit: "ms",
    reference: "flag ≥ 480 ms",
    decimals: 0,
  },
  { key: "axis_deg", label: "Frontal axis", short: "Axis", unit: "°", reference: "−30° to +90°", decimals: 0 },
];

export const INTERVAL_FIELD_MAP: Record<IntervalKey, IntervalFieldMeta> = Object.fromEntries(
  INTERVAL_FIELDS.map((f) => [f.key, f]),
) as Record<IntervalKey, IntervalFieldMeta>;

export const TIERS: TriageTier[] = [
  "urgent_escalation",
  "prompt_review",
  "routine_review",
  "unclassified",
];

export const TIER_META: Record<
  TriageTier,
  { label: string; short: string; description: string; badge: string; dot: string; panel: string; bar: string }
> = {
  urgent_escalation: {
    label: "Urgent Escalation",
    short: "Urgent",
    description: "Time-critical findings — escalate for immediate clinician assessment.",
    badge: "bg-red-50 text-red-800 ring-red-200",
    dot: "bg-red-600",
    panel: "border-red-200 bg-red-50/70",
    bar: "bg-red-600",
  },
  prompt_review: {
    label: "Prompt Review",
    short: "Prompt",
    description: "Findings needing timely clinician review; do not defer.",
    badge: "bg-amber-50 text-amber-900 ring-amber-200",
    dot: "bg-amber-500",
    panel: "border-amber-200 bg-amber-50/70",
    bar: "bg-amber-500",
  },
  routine_review: {
    label: "Routine Review",
    short: "Routine",
    description: "No automated high-risk flags detected; standard clinician sign-off still required.",
    badge: "bg-emerald-50 text-emerald-800 ring-emerald-200",
    dot: "bg-emerald-600",
    panel: "border-emerald-200 bg-emerald-50/70",
    bar: "bg-emerald-600",
  },
  unclassified: {
    label: "Unclassified",
    short: "Unclassified",
    description: "Automated reading withheld or unavailable — recapture or manual clinician review.",
    badge: "bg-slate-100 text-slate-800 ring-slate-300",
    dot: "bg-slate-500",
    panel: "border-slate-300 bg-slate-50",
    bar: "bg-slate-500",
  },
};

export const ROLE_LABELS: Record<string, string> = {
  junior_doctor: "Junior Doctor / House Officer",
  ecg_technologist: "ECG Technologist",
  nurse: "Nurse",
  consultant_cardiologist: "Consultant Cardiologist",
  admin: "Administrator",
};

export function tierLabel(tier: string): string {
  return TIER_META[tier as TriageTier]?.label ?? tier;
}

export function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

export function shortCaseId(id: string): string {
  return `CB-${id.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

const UTC_DATE_TIME = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "UTC",
});

export function formatUtc(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const date = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(date.getTime())) return "—";
  return `${UTC_DATE_TIME.format(date)} UTC`;
}

export function formatRelativeFuture(iso: string, now: Date = new Date()): string {
  const target = new Date(iso).getTime();
  const diffMs = target - now.getTime();
  if (diffMs <= 0) return "expired";
  const hours = Math.floor(diffMs / 3_600_000);
  const minutes = Math.floor((diffMs % 3_600_000) / 60_000);
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    return `in ${days}d ${hours % 24}h`;
  }
  if (hours >= 1) return `in ${hours}h ${minutes}m`;
  return `in ${Math.max(1, minutes)}m`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatInterval(item: { value: number | null; unit: string } | null | undefined): string {
  if (!item || item.value === null || item.value === undefined) return "Not measurable";
  return `${Math.round(item.value)} ${item.unit}`;
}

export function confidenceLabel(confidence: string): string {
  switch (confidence) {
    case "high":
      return "High confidence";
    case "medium":
      return "Medium confidence";
    case "low":
      return "Low confidence";
    default:
      return confidence;
  }
}

export function effectiveTier(caseTier: TriageTier, verifiedTier: TriageTier | null | undefined): TriageTier {
  return verifiedTier ?? caseTier;
}
