import { TIER_META } from "@/lib/clinical";
import type { TriageTier } from "@/lib/types";

export function TierBadge({ tier, compact = false }: { tier: TriageTier; compact?: boolean }) {
  const meta = TIER_META[tier];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-semibold ring-1 ring-inset ${meta.badge}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} aria-hidden="true" />
      {compact ? meta.short : meta.label}
    </span>
  );
}

export function QualityBadge({ status }: { status: "pass" | "warn" | "fail" }) {
  const styles =
    status === "pass"
      ? "bg-emerald-50 text-emerald-800 ring-emerald-200"
      : status === "warn"
        ? "bg-amber-50 text-amber-900 ring-amber-200"
        : "bg-red-50 text-red-800 ring-red-200";
  const label = status === "pass" ? "Quality pass" : status === "warn" ? "Quality warn" : "Quality fail";
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11.5px] font-semibold ring-1 ring-inset ${styles}`}>
      {label}
    </span>
  );
}

export function CaseStatusBadge({ status }: { status: "awaiting_review" | "signed_off" }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11.5px] font-semibold ring-1 ring-inset ${
        status === "signed_off"
          ? "bg-sky-50 text-sky-800 ring-sky-200"
          : "bg-slate-100 text-slate-700 ring-slate-200"
      }`}
    >
      {status === "signed_off" ? "Signed off" : "Awaiting review"}
    </span>
  );
}
