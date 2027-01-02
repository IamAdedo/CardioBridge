"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BadgeCheck,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Info,
  Loader2,
  ShieldCheck,
  SlidersHorizontal,
  Stethoscope,
  X,
} from "lucide-react";
import { CaseStatusBadge, TierBadge } from "@/components/Badges";
import {
  INTERVAL_FIELDS,
  TIER_META,
  TIERS,
  confidenceLabel,
  formatBytes,
  formatInterval,
  formatUtc,
  roleLabel,
  shortCaseId,
} from "@/lib/clinical";
import type {
  CaseRow,
  DecisionAction,
  InferenceResult,
  IntervalKey,
  IntervalMeasurement,
  SessionUser,
  TriageTier,
  VerifiedPayload,
} from "@/lib/types";
import { INTERVAL_BOUNDS } from "@/lib/verification";
import { CaseActivityPanel } from "./CaseActivityPanel";
import { HandoffPanel } from "./HandoffPanel";
import { QualityPanel } from "./QualityPanel";

type IntervalDecision = { action: DecisionAction; value: string; reason: string };
type FlagDecision = { action: "confirm" | "reject"; reason: string };
type TierDecision = { action: "confirm" | "adjust"; value: TriageTier; reason: string };

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function initIntervalDecisions(caseRow: CaseRow): Partial<Record<IntervalKey, IntervalDecision>> {
  const out: Partial<Record<IntervalKey, IntervalDecision>> = {};
  const aiIntervals = caseRow.ai_result_json.measurements?.intervals;
  if (!aiIntervals) return out;
  for (const meta of INTERVAL_FIELDS) {
    const aiItem = aiIntervals[meta.key];
    if (!aiItem) continue;
    const verified = caseRow.verified_intervals_json?.intervals?.[meta.key];
    if (verified) {
      out[meta.key] = {
        action: verified.action,
        value: verified.value !== null ? String(verified.value) : "",
        reason: verified.reason ?? "",
      };
    } else {
      out[meta.key] = {
        action: "confirm",
        value: aiItem.value !== null ? String(round1(aiItem.value)) : "",
        reason: "",
      };
    }
  }
  return out;
}

function initTierDecision(caseRow: CaseRow): TierDecision {
  const aiTier = caseRow.ai_result_json.triage.tier;
  const verified = caseRow.verified_intervals_json?.triage_tier;
  if (verified) {
    return {
      action: verified.action === "adjust" ? "adjust" : "confirm",
      value: verified.value,
      reason: verified.reason ?? "",
    };
  }
  return { action: "confirm", value: aiTier, reason: "" };
}

function initFlagDecisions(caseRow: CaseRow): Record<string, FlagDecision> {
  const out: Record<string, FlagDecision> = {};
  const verified = caseRow.verified_intervals_json?.flags;
  for (const driver of caseRow.ai_result_json.triage.drivers) {
    const entry = verified?.[driver.code];
    out[driver.code] = {
      action: entry?.action === "reject" ? "reject" : "confirm",
      reason: entry?.reason ?? "",
    };
  }
  return out;
}

function ConfidencePill({ confidence }: { confidence: string }) {
  const styles =
    confidence === "high"
      ? "bg-emerald-50 text-emerald-700 ring-emerald-200"
      : confidence === "medium"
        ? "bg-sky-50 text-sky-700 ring-sky-200"
        : "bg-amber-50 text-amber-800 ring-amber-200";
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] font-semibold ring-1 ring-inset ${styles}`}>
      {confidenceLabel(confidence)}
    </span>
  );
}

function DecisionPill({ action }: { action?: DecisionAction }) {
  if (action === "confirm") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11.5px] font-semibold text-emerald-800 ring-1 ring-inset ring-emerald-200">
        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
        Confirmed
      </span>
    );
  }
  if (action === "adjust") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-[11.5px] font-semibold text-amber-900 ring-1 ring-inset ring-amber-200">
        <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
        Adjusted
      </span>
    );
  }
  if (action === "reject") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-1 text-[11.5px] font-semibold text-red-800 ring-1 ring-inset ring-red-200">
        <X className="h-3.5 w-3.5" aria-hidden="true" />
        Rejected
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-1 text-[11.5px] font-semibold text-slate-600 ring-1 ring-inset ring-slate-200">
      Pending
    </span>
  );
}

function AiValueBlock({
  meta,
  aiItem,
  verifiedValue,
}: {
  meta: (typeof INTERVAL_FIELDS)[number];
  aiItem: IntervalMeasurement;
  verifiedValue?: { value: number | null; unit: string; action: DecisionAction; reason: string | null } | null;
}) {
  const hasCi =
    aiItem.value !== null && (aiItem.ci_low !== null || aiItem.ci_high !== null) && aiItem.ci_low !== undefined;
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[14px] font-bold text-slate-900">{meta.label}</span>
        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-slate-500">
          {meta.short}
        </span>
      </div>
      <div className="mt-0.5 text-[11.5px] text-slate-500">
        Reference: {meta.reference} · {meta.unit}
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <span className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-slate-400">AI estimate</span>
        <span className={`text-[15px] font-bold ${aiItem.value === null ? "text-slate-400" : "text-slate-800"}`}>
          {formatInterval(aiItem)}
        </span>
        <ConfidencePill confidence={aiItem.confidence} />
      </div>
      {hasCi ? (
        <div className="mt-1 text-[11px] leading-relaxed text-slate-500">
          Estimate interval {round1(aiItem.ci_low as number)}–{round1(aiItem.ci_high as number)} {aiItem.unit}
          {aiItem.note ? ` · ${aiItem.note}` : ""}
        </div>
      ) : aiItem.note ? (
        <div className="mt-1 text-[11px] leading-relaxed text-slate-500">{aiItem.note}</div>
      ) : null}
      {verifiedValue && verifiedValue.action !== "confirm" ? (
        <div className="mt-2 inline-flex rounded-lg bg-slate-100 px-2 py-1 text-[11.5px] font-semibold text-slate-700">
          Verified: {verifiedValue.value === null ? "Not reported" : `${round1(verifiedValue.value)} ${verifiedValue.unit}`}
        </div>
      ) : null}
    </div>
  );
}

function actionButtonClass(active: boolean, tone: "confirm" | "adjust" | "reject"): string {
  if (!active) {
    return "border-slate-200 bg-white text-slate-600 hover:bg-slate-50";
  }
  if (tone === "confirm") return "border-teal-700 bg-teal-900 text-white";
  if (tone === "adjust") return "border-amber-500 bg-amber-500 text-white";
  return "border-red-600 bg-red-600 text-white";
}

export function ReviewWorkspace({ initialCase, user }: { initialCase: CaseRow; user: SessionUser }) {
  const router = useRouter();
  const [caseData, setCaseData] = useState<CaseRow>(initialCase);
  const locked = caseData.status === "signed_off";
  const ai: InferenceResult = caseData.ai_result_json;
  const verified: VerifiedPayload | null = caseData.verified_intervals_json;
  const drivers = ai.triage.drivers;
  const intervalMetas = INTERVAL_FIELDS.filter((meta) => Boolean(ai.measurements?.intervals?.[meta.key]));

  const [intervalDecisions, setIntervalDecisions] = useState<Partial<Record<IntervalKey, IntervalDecision>>>(() =>
    initIntervalDecisions(initialCase),
  );
  const [tierDecision, setTierDecision] = useState<TierDecision>(() => initTierDecision(initialCase));
  const [flagDecisions, setFlagDecisions] = useState<Record<string, FlagDecision>>(() => initFlagDecisions(initialCase));
  const [notes, setNotes] = useState(initialCase.clinician_notes ?? "");
  const [attestation, setAttestation] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);

  function updateInterval(key: IntervalKey, patch: Partial<IntervalDecision>) {
    setIntervalDecisions((prev) => {
      const current = prev[key] ?? { action: "confirm", value: "", reason: "" };
      return { ...prev, [key]: { ...current, ...patch } };
    });
  }

  function updateFlag(code: string, patch: Partial<FlagDecision>) {
    setFlagDecisions((prev) => {
      const current = prev[code] ?? { action: "confirm", reason: "" };
      return { ...prev, [code]: { ...current, ...patch } };
    });
  }

  function chooseTierAction(action: "confirm" | "adjust") {
    if (locked) return;
    setTierDecision((prev) => {
      if (action === "confirm") return { ...prev, action: "confirm" };
      const fallback = TIERS.find((tier) => tier !== ai.triage.tier) ?? "routine_review";
      return {
        ...prev,
        action: "adjust",
        value: prev.value === ai.triage.tier ? fallback : prev.value,
      };
    });
  }

  const clientIssues: string[] = [];
  if (!locked) {
    if (!attestation) {
      clientIssues.push("Confirm the clinician attestation before signing off.");
    }
    for (const meta of intervalMetas) {
      const aiItem = ai.measurements?.intervals?.[meta.key];
      const decision = intervalDecisions[meta.key];
      if (!aiItem || !decision) continue;
      if (decision.action === "adjust") {
        const [min, max] = INTERVAL_BOUNDS[meta.key];
        const numeric = Number(decision.value);
        if (decision.value.trim() === "" || !Number.isFinite(numeric) || numeric < min || numeric > max) {
          clientIssues.push(`${meta.label}: adjusted value must be between ${min} and ${max} ${aiItem.unit}.`);
        }
        if (!decision.reason.trim()) {
          clientIssues.push(`${meta.label}: add a clinical reason for the adjustment.`);
        }
      } else if (decision.action === "reject") {
        if (!decision.reason.trim()) {
          clientIssues.push(`${meta.label}: add a clinical reason for rejecting this value.`);
        }
      }
    }
    if (tierDecision.action === "adjust") {
      if (tierDecision.value === ai.triage.tier) {
        clientIssues.push("Triage tier: choose a different tier or switch back to Confirm.");
      }
      if (!tierDecision.reason.trim()) {
        clientIssues.push("Triage tier: add a clinical reason for overriding the AI tier.");
      }
    }
    for (const driver of drivers) {
      const decision = flagDecisions[driver.code] ?? { action: "confirm", reason: "" };
      if (decision.action === "reject" && !decision.reason.trim()) {
        clientIssues.push(`Flag “${driver.label}”: add a reason for dismissing it.`);
      }
    }
    if (notes.length > 4000) {
      clientIssues.push("Clinician notes must be 4000 characters or fewer.");
    }
  }

  async function handleSignOff() {
    if (locked || saving || clientIssues.length > 0) return;
    setSaving(true);
    setErrors([]);
    setNotice(null);
    try {
      const decisions: Record<string, { action: string; value?: unknown; reason?: string }> = {};
      for (const meta of intervalMetas) {
        const decision = intervalDecisions[meta.key];
        if (!decision) continue;
        if (decision.action === "adjust") {
          decisions[meta.key] = {
            action: "adjust",
            value: decision.value.trim() === "" ? null : Number(decision.value),
            reason: decision.reason.trim() || undefined,
          };
        } else {
          decisions[meta.key] = {
            action: decision.action,
            reason: decision.reason.trim() || undefined,
          };
        }
      }
      decisions.triage_tier =
        tierDecision.action === "adjust"
          ? { action: "adjust", value: tierDecision.value, reason: tierDecision.reason.trim() || undefined }
          : { action: "confirm" };
      for (const driver of drivers) {
        const decision = flagDecisions[driver.code] ?? { action: "confirm", reason: "" };
        decisions[`flag:${driver.code}`] = {
          action: decision.action,
          reason: decision.reason.trim() || undefined,
        };
      }

      const response = await fetch(`/api/cases/${caseData.id}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decisions, notes, attestation: true }),
      });
      const payload = (await response.json().catch(() => null)) as
        | { case?: CaseRow; error?: { message?: string; details?: unknown } }
        | null;
      if (!response.ok || !payload?.case) {
        const details = Array.isArray(payload?.error?.details)
          ? (payload?.error?.details as unknown[]).map((item) => String(item))
          : [];
        setErrors([payload?.error?.message ?? "Unable to sign off this case.", ...details]);
        return;
      }
      setCaseData(payload.case);
      setNotice("Case signed off and locked. Consult PDF and expiring handoff links are now unlocked.");
      router.refresh();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch {
      setErrors(["Network error while signing off. Your decisions are still here — please retry."]);
    } finally {
      setSaving(false);
    }
  }

  const verifier = verified?.verifier;
  const caseCreator =
    (caseData as CaseRow & { clinician_name?: string | null }).clinician_name ?? user.full_name;
  const verifiedTier: TriageTier = verified?.triage_tier?.value ?? ai.triage.tier;
  const tierMeta = TIER_META[verifiedTier];

  return (
    <div className="space-y-5">
      <div>
        <Link
          href="/cases"
          className="cb-focus inline-flex items-center gap-1.5 rounded-lg text-[12.5px] font-semibold text-slate-500 hover:text-teal-800"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to cases
        </Link>
        <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px]">
                Case {shortCaseId(caseData.id)}
              </h1>
              <CaseStatusBadge status={caseData.status} />
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                Captured {formatUtc(caseData.created_at)}
              </span>
              <span>Captured by {caseCreator}</span>
              <span>Retention until {formatUtc(caseData.expires_at)}</span>
            </div>
          </div>
          {locked ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-full bg-emerald-50 px-3 py-1.5 text-[12px] font-semibold text-emerald-800 ring-1 ring-inset ring-emerald-200">
              <BadgeCheck className="h-4 w-4" aria-hidden="true" />
              Signed off {formatUtc(caseData.signed_off_at)}
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-full bg-amber-50 px-3 py-1.5 text-[12px] font-semibold text-amber-900 ring-1 ring-inset ring-amber-200">
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              Awaiting clinician sign-off
            </span>
          )}
        </div>
      </div>

      {notice ? (
        <div role="status" className="flex items-start gap-2.5 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-[13px] font-medium text-emerald-900">
          <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {notice}
        </div>
      ) : null}
      {errors.length > 0 ? (
        <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-red-800">
          <div className="font-bold">{errors[0]}</div>
          {errors.length > 1 ? (
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[12.5px]">
              {errors.slice(1).map((message, index) => (
                <li key={index}>{message}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_390px]">
        <div className="space-y-4">
          <section className="cb-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-4">
              <div>
                <h2 className="text-[15px] font-bold tracking-tight text-slate-900">Redacted 12-lead ECG</h2>
                <div className="mt-0.5 text-[11.5px] text-slate-500">
                  {caseData.image_width} × {caseData.image_height} px · {formatBytes(caseData.image_bytes)} ·{" "}
                  {caseData.image_mime_type.replace("image/", "").toUpperCase()}
                </div>
              </div>
              <a
                href={`/api/cases/${caseData.id}/image`}
                target="_blank"
                rel="noopener noreferrer"
                className="cb-focus inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-semibold text-slate-600 hover:bg-slate-50"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                Open full size
              </a>
            </div>
            <div className="cb-canvas-checker flex items-center justify-center p-3 sm:p-4">
              {imageFailed ? (
                <div className="px-6 py-14 text-center text-[13px] text-slate-500">
                  Encrypted ECG image could not be loaded. Retry or check server storage configuration.
                </div>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/api/cases/${caseData.id}/image`}
                  alt={`Redacted 12-lead ECG for case ${shortCaseId(caseData.id)}`}
                  onError={() => setImageFailed(true)}
                  className="block h-auto max-h-[58vh] w-auto max-w-full rounded-lg bg-white ring-1 ring-slate-900/10"
                />
              )}
            </div>
            <div className="flex items-start gap-2 border-t border-slate-100 px-5 py-3 text-[11.5px] leading-relaxed text-slate-500">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-700" aria-hidden="true" />
              Patient identifiers were redacted on-device before upload; EXIF/GPS metadata was stripped by fresh canvas
              re-encoding. The stored copy is AES-256-GCM encrypted at rest.
            </div>
          </section>

          <QualityPanel quality={caseData.quality_report_json} />
        </div>

        <div className="space-y-4">
          <section className={`cb-card overflow-hidden border ${locked ? tierMeta.panel : ""}`}>
            <div className="border-b border-slate-100/80 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[15px] font-bold tracking-tight text-slate-900">Automated triage assessment</h2>
                <ConfidencePill confidence={ai.triage.confidence} />
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-slate-500">AI tier</span>
                <TierBadge tier={ai.triage.tier} />
              </div>
              <p className="mt-3 text-[13px] leading-relaxed text-slate-700">{ai.triage.rationale}</p>
              <div className="mt-3 flex items-start gap-2 rounded-xl border border-slate-200 bg-white/75 px-3 py-2.5 text-[12px] leading-relaxed text-slate-600">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                <span>
                  <strong className="font-semibold text-slate-700">Uncertainty:</strong> {ai.triage.uncertainty}
                </span>
              </div>
            </div>

            <div className="p-5">
              {locked ? (
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-[0.06em] text-slate-500">
                    Clinician-verified triage tier
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <TierBadge tier={verifiedTier} />
                    {verified?.triage_tier?.action === "adjust" ? (
                      <span className="text-[11.5px] font-semibold text-amber-800">
                        Overridden from {TIER_META[ai.triage.tier].label}
                      </span>
                    ) : (
                      <span className="text-[11.5px] font-medium text-slate-500">AI tier confirmed</span>
                    )}
                  </div>
                  {verified?.triage_tier?.reason ? (
                    <p className="mt-2 rounded-lg bg-white/70 px-3 py-2 text-[12px] leading-relaxed text-slate-600">
                      <span className="font-semibold text-slate-700">Reason:</span> {verified.triage_tier.reason}
                    </p>
                  ) : null}
                </div>
              ) : (
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-[0.06em] text-slate-500">
                    Clinician tier decision
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      aria-pressed={tierDecision.action === "confirm"}
                      onClick={() => chooseTierAction("confirm")}
                      disabled={saving}
                      className={`cb-focus inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-[12.5px] font-semibold transition ${actionButtonClass(
                        tierDecision.action === "confirm",
                        "confirm",
                      )}`}
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      Confirm AI tier
                    </button>
                    <button
                      type="button"
                      aria-pressed={tierDecision.action === "adjust"}
                      onClick={() => chooseTierAction("adjust")}
                      disabled={saving}
                      className={`cb-focus inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-[12.5px] font-semibold transition ${actionButtonClass(
                        tierDecision.action === "adjust",
                        "adjust",
                      )}`}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                      Override tier
                    </button>
                  </div>
                  {tierDecision.action === "adjust" ? (
                    <div className="mt-3 space-y-3 rounded-xl border border-amber-200 bg-amber-50/60 p-3.5">
                      <div>
                        <label htmlFor="tier-override" className="mb-1.5 block text-[12px] font-semibold text-slate-700">
                          Clinician triage tier
                        </label>
                        <select
                          id="tier-override"
                          value={tierDecision.value}
                          onChange={(event) =>
                            setTierDecision((prev) => ({ ...prev, value: event.target.value as TriageTier }))
                          }
                          disabled={saving}
                          className="cb-focus w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[13px] font-medium text-slate-800"
                        >
                          {TIERS.map((tier) => (
                            <option key={tier} value={tier}>
                              {TIER_META[tier].label}
                              {tier === ai.triage.tier ? " (same as AI)" : ""}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="tier-reason" className="mb-1.5 block text-[12px] font-semibold text-slate-700">
                          Reason for override <span className="text-red-600">*</span>
                        </label>
                        <textarea
                          id="tier-reason"
                          rows={2}
                          value={tierDecision.reason}
                          onChange={(event) => setTierDecision((prev) => ({ ...prev, reason: event.target.value }))}
                          disabled={saving}
                          placeholder="e.g. ST elevation in V2–V4 on manual review — escalate immediately"
                          className={`cb-focus w-full resize-y rounded-lg border bg-white px-3 py-2 text-[12.5px] text-slate-800 placeholder:text-slate-400 ${
                            tierDecision.reason.trim() ? "border-slate-200" : "border-red-300"
                          }`}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          </section>

          <section className="cb-card p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[15px] font-bold tracking-tight text-slate-900">Triage flags</h2>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600">
                {drivers.length}
              </span>
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
              {locked
                ? "Clinician decisions for each automated flag."
                : "Confirm or dismiss each flag. Dismissals require a clinical reason and are logged."}
            </p>

            {drivers.length === 0 ? (
              <div className="mt-3 flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-3 text-[12.5px] text-slate-600">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                No automated high-risk flags were raised. Standard clinician interpretation is still required.
              </div>
            ) : (
              <ul className="mt-3 space-y-3">
                {drivers.map((driver) => {
                  const stored = verified?.flags?.[driver.code];
                  const decision = flagDecisions[driver.code] ?? { action: "confirm", reason: "" };
                  const isUrgent = driver.severity === "urgent";
                  return (
                    <li key={driver.code} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="text-[13px] font-bold text-slate-900">{driver.label}</div>
                        <span
                          className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.05em] ring-1 ring-inset ${
                            isUrgent
                              ? "bg-red-50 text-red-800 ring-red-200"
                              : "bg-amber-50 text-amber-900 ring-amber-200"
                          }`}
                        >
                          {driver.severity}
                        </span>
                      </div>
                      <p className="mt-1 text-[12px] leading-relaxed text-slate-600">{driver.rationale}</p>
                      {driver.guideline_note ? (
                        <p className="mt-2 flex items-start gap-1.5 text-[11.5px] leading-relaxed text-slate-500">
                          <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          {driver.guideline_note}
                        </p>
                      ) : null}

                      {locked ? (
                        <div className="mt-2.5">
                          {stored ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-semibold ring-1 ring-inset ${
                                  stored.action === "confirm"
                                    ? "bg-emerald-50 text-emerald-800 ring-emerald-200"
                                    : "bg-red-50 text-red-800 ring-red-200"
                                }`}
                              >
                                {stored.action === "confirm" ? (
                                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                ) : (
                                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                {stored.action === "confirm" ? "Confirmed by clinician" : "Dismissed by clinician"}
                              </span>
                              {stored.reason ? (
                                <span className="text-[11.5px] text-slate-600">Reason: {stored.reason}</span>
                              ) : null}
                            </div>
                          ) : (
                            <DecisionPill />
                          )}
                        </div>
                      ) : (
                        <>
                          <div className="mt-2.5 grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              aria-pressed={decision.action === "confirm"}
                              onClick={() => updateFlag(driver.code, { action: "confirm" })}
                              disabled={saving}
                              className={`cb-focus inline-flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-[12px] font-semibold transition ${actionButtonClass(
                                decision.action === "confirm",
                                "confirm",
                              )}`}
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              Confirm flag
                            </button>
                            <button
                              type="button"
                              aria-pressed={decision.action === "reject"}
                              onClick={() => updateFlag(driver.code, { action: "reject" })}
                              disabled={saving}
                              className={`cb-focus inline-flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-[12px] font-semibold transition ${actionButtonClass(
                                decision.action === "reject",
                                "reject",
                              )}`}
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                              Dismiss flag
                            </button>
                          </div>
                          {decision.action === "reject" ? (
                            <div className="mt-2.5">
                              <label
                                htmlFor={`flag-reason-${driver.code}`}
                                className="mb-1 block text-[11.5px] font-semibold text-slate-700"
                              >
                                Reason for dismissal <span className="text-red-600">*</span>
                              </label>
                              <textarea
                                id={`flag-reason-${driver.code}`}
                                rows={2}
                                value={decision.reason}
                                onChange={(event) => updateFlag(driver.code, { reason: event.target.value })}
                                disabled={saving}
                                placeholder="e.g. Artifact on repeat strip; confirmed sinus rhythm on manual review"
                                className={`cb-focus w-full resize-y rounded-lg border bg-white px-3 py-2 text-[12px] text-slate-800 placeholder:text-slate-400 ${
                                  decision.reason.trim() ? "border-slate-200" : "border-red-300"
                                }`}
                              />
                            </div>
                          ) : null}
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {ai.triage.guideline_notes.length > 0 ? (
            <section className="cb-card p-5">
              <h2 className="flex items-center gap-2 text-[14px] font-bold tracking-tight text-slate-900">
                <FileText className="h-4 w-4 text-teal-700" aria-hidden="true" />
                Guideline notes
              </h2>
              <ul className="mt-2.5 space-y-2">
                {ai.triage.guideline_notes.map((note, index) => (
                  <li key={index} className="flex gap-2 text-[12px] leading-relaxed text-slate-600">
                    <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-teal-600" aria-hidden="true" />
                    <span>{note}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="flex items-start gap-2 rounded-2xl border border-slate-200 bg-slate-50/80 px-4 py-3 text-[11.5px] leading-relaxed text-slate-500">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {ai.triage.disclaimer ||
                "Clinical decision support only. Automated output does not replace clinician judgement or standard 12-lead ECG interpretation."}
            </span>
          </div>
        </div>
      </div>

      <section className="cb-card overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-[15px] font-bold tracking-tight text-slate-900">Measurements &amp; verification</h2>
            <p className="mt-0.5 text-[12px] text-slate-500">
              {locked
                ? "Clinician-verified record with original AI estimates and override reasons."
                : "Confirm, adjust, or reject every automated interval. Adjustments and rejections need a reason."}
            </p>
          </div>
          {ai.measurements?.features?.mock ? (
            <span className="rounded-full bg-violet-50 px-2.5 py-1 text-[11px] font-semibold text-violet-800 ring-1 ring-inset ring-violet-200">
              Mock adapter data
            </span>
          ) : null}
        </div>

        {!ai.measurements || intervalMetas.length === 0 ? (
          <div className="p-5">
            <div className="rounded-xl border border-red-200 bg-red-50 p-4">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
                <div>
                  <div className="text-[13px] font-bold text-red-900">Automated measurements withheld</div>
                  <p className="mt-1 text-[12.5px] leading-relaxed text-red-900/85">
                    {ai.extraction_error
                      ? `${ai.extraction_error} `
                      : "The capture did not pass the quality gate, so no automated intervals were reported. "}
                    Interpret the ECG manually, choose the appropriate triage tier, and document your findings — or
                    recapture a cleaner strip.
                  </p>
                  <Link
                    href="/capture"
                    className="cb-focus mt-3 inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-[12px] font-semibold text-red-800 hover:bg-red-100"
                  >
                    Recapture ECG
                  </Link>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {intervalMetas.map((meta) => {
              const aiItem = ai.measurements!.intervals[meta.key];
              const decision = intervalDecisions[meta.key] ?? { action: "confirm", value: "", reason: "" };
              const verifiedEntry = verified?.intervals?.[meta.key];
              return (
                <li key={meta.key} className="p-4 sm:p-5">
                  <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] xl:items-start">
                    <AiValueBlock meta={meta} aiItem={aiItem} verifiedValue={verifiedEntry ?? null} />

                    {locked ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-slate-500">
                              Clinician verified
                            </div>
                            <div className="mt-0.5 text-[17px] font-bold text-slate-900">
                              {verifiedEntry
                                ? verifiedEntry.value === null
                                  ? "Not reported"
                                  : `${round1(verifiedEntry.value)} ${verifiedEntry.unit}`
                                : formatInterval(aiItem)}
                            </div>
                          </div>
                          <DecisionPill action={verifiedEntry?.action} />
                        </div>
                        {verifiedEntry?.reason ? (
                          <p className="mt-2 text-[12px] leading-relaxed text-slate-600">
                            <span className="font-semibold text-slate-700">Reason:</span> {verifiedEntry.reason}
                          </p>
                        ) : (
                          <p className="mt-2 text-[11.5px] text-slate-500">
                            {verifiedEntry?.action === "confirm"
                              ? "AI estimate confirmed against the source ECG."
                              : verifiedEntry?.action === "reject"
                                ? "Rejected — omitted from the handoff."
                                : "No clinician decision recorded."}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5">
                        <div className="grid grid-cols-3 gap-2" role="group" aria-label={`${meta.label} decision`}>
                          {(
                            [
                              { key: "confirm", label: "Confirm", icon: Check },
                              { key: "adjust", label: "Adjust", icon: SlidersHorizontal },
                              { key: "reject", label: "Reject", icon: X },
                            ] as const
                          ).map((option) => {
                            const Icon = option.icon;
                            const active = decision.action === option.key;
                            return (
                              <button
                                key={option.key}
                                type="button"
                                aria-pressed={active}
                                disabled={saving}
                                onClick={() => updateInterval(meta.key, { action: option.key })}
                                className={`cb-focus inline-flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-[12px] font-semibold transition ${actionButtonClass(
                                  active,
                                  option.key,
                                )}`}
                              >
                                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                                {option.label}
                              </button>
                            );
                          })}
                        </div>

                        {decision.action === "adjust" ? (
                          <div className="mt-3">
                            <label
                              htmlFor={`interval-${meta.key}`}
                              className="mb-1.5 block text-[11.5px] font-semibold text-slate-700"
                            >
                              Adjusted value ({meta.unit}) <span className="text-red-600">*</span>
                            </label>
                            <div className="relative">
                              <input
                                id={`interval-${meta.key}`}
                                type="number"
                                inputMode="decimal"
                                step={meta.decimals === 0 ? 1 : 0.1}
                                min={INTERVAL_BOUNDS[meta.key][0]}
                                max={INTERVAL_BOUNDS[meta.key][1]}
                                value={decision.value}
                                onChange={(event) => updateInterval(meta.key, { value: event.target.value })}
                                disabled={saving}
                                className="cb-focus w-full rounded-lg border border-slate-200 bg-white px-3 py-2 pr-12 text-[13px] font-semibold text-slate-900"
                              />
                              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] font-medium text-slate-400">
                                {aiItem.unit}
                              </span>
                            </div>
                            <div className="mt-1 text-[11px] text-slate-500">
                              Accepted range {INTERVAL_BOUNDS[meta.key][0]}–{INTERVAL_BOUNDS[meta.key][1]} {aiItem.unit}
                            </div>
                          </div>
                        ) : null}

                        {decision.action === "reject" ? (
                          <p className="mt-2.5 text-[11.5px] leading-relaxed text-red-800">
                            Rejected measurements are recorded as “Not reported” in the handoff. The AI estimate and your
                            reason stay in the audit log.
                          </p>
                        ) : null}

                        {decision.action !== "confirm" ? (
                          <div className="mt-3">
                            <label
                              htmlFor={`interval-reason-${meta.key}`}
                              className="mb-1.5 block text-[11.5px] font-semibold text-slate-700"
                            >
                              Clinical reason <span className="text-red-600">*</span>
                            </label>
                            <textarea
                              id={`interval-reason-${meta.key}`}
                              rows={2}
                              value={decision.reason}
                              onChange={(event) => updateInterval(meta.key, { reason: event.target.value })}
                              disabled={saving}
                              placeholder={
                                decision.action === "adjust"
                                  ? "e.g. Measured manually on lead II; excludes terminal T-wave"
                                  : "e.g. Unreliable due to tracing artifact over lead V2"
                              }
                              className={`cb-focus w-full resize-y rounded-lg border bg-white px-3 py-2 text-[12px] text-slate-800 placeholder:text-slate-400 ${
                                decision.reason.trim() ? "border-slate-200" : "border-red-300"
                              }`}
                            />
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="cb-card p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-700">
            <Stethoscope className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-[15px] font-bold tracking-tight text-slate-900">Clinician notes &amp; sign-off</h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-slate-500">
              Document your interpretation and attest that you reviewed the source ECG. Every decision is recorded in
              the immutable, de-identified override log.
            </p>
          </div>
        </div>

        {locked ? (
          <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 text-[13px] font-bold text-emerald-900">
                <BadgeCheck className="h-4 w-4" aria-hidden="true" />
                Signed off and locked
              </div>
              <span className="text-[11.5px] font-medium text-emerald-800">
                {formatUtc(verifier?.verified_at ?? caseData.signed_off_at)}
              </span>
            </div>
            <p className="mt-1.5 text-[12px] leading-relaxed text-emerald-950/75">
              {verifier
                ? `Verified by ${verifier.full_name} (${roleLabel(verifier.role)}, ${verifier.facility_code}). Edits are locked; all override events are retained separately for calibration audit.`
                : "Case signed off. Edits are locked; override events are retained separately for calibration audit."}
            </p>
            <div className="mt-3 whitespace-pre-wrap rounded-lg border border-emerald-200 bg-white px-3.5 py-3 text-[13px] leading-relaxed text-slate-700">
              {caseData.clinician_notes?.trim() ? caseData.clinician_notes : "No additional clinician notes recorded."}
            </div>
          </div>
        ) : (
          <>
            <div className="mt-4">
              <label htmlFor="clinician-notes" className="mb-1.5 block text-[12.5px] font-semibold text-slate-700">
                Clinician notes (optional)
              </label>
              <textarea
                id="clinician-notes"
                rows={4}
                maxLength={4000}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                disabled={saving}
                placeholder="Clinical context, manual ECG interpretation, medication/allergy context, escalation plan…"
                className="cb-focus w-full resize-y rounded-xl border border-slate-200 bg-white px-3.5 py-3 text-[13px] leading-relaxed text-slate-800 placeholder:text-slate-400"
              />
              <div className="mt-1 text-right text-[11px] text-slate-400">{notes.length}/4000</div>
            </div>

            <label
              htmlFor="clinician-attestation"
              className={`mt-3 flex cursor-pointer gap-3 rounded-xl border p-4 transition ${
                attestation ? "border-teal-300 bg-teal-50/60" : "border-slate-200 bg-slate-50/70 hover:border-slate-300"
              }`}
            >
              <input
                id="clinician-attestation"
                type="checkbox"
                checked={attestation}
                onChange={(event) => setAttestation(event.target.checked)}
                disabled={saving}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300"
              />
              <span className="text-[12.5px] leading-relaxed text-slate-700">
                <strong className="font-semibold text-slate-900">Clinician attestation.</strong> I have independently
                reviewed the redacted source ECG and confirmed, adjusted, or rejected every interval, flag, and triage
                tier in this case. I understand CardioBridge is clinical decision support, not an autonomous diagnosis,
                and that signing off locks this record.
              </span>
            </label>

            {clientIssues.length > 0 ? (
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3">
                <div className="text-[12.5px] font-bold text-amber-950">Before you can sign off</div>
                <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[12px] leading-relaxed text-amber-950/85">
                  {clientIssues.map((issue, index) => (
                    <li key={index}>{issue}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-[11.5px] leading-relaxed text-slate-500">
                Sign-off writes override events and an immutable audit record. Once signed, the case cannot be edited.
              </p>
              <button
                type="button"
                onClick={() => void handleSignOff()}
                disabled={saving || clientIssues.length > 0}
                className="cb-focus inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-950 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 disabled:shadow-none"
              >
                {saving ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                )}
                {saving ? "Signing off…" : "Sign off & lock case"}
              </button>
            </div>
          </>
        )}
      </section>

      <HandoffPanel caseId={caseData.id} signedOff={locked} />

      <CaseActivityPanel caseId={caseData.id} />
    </div>
  );
}
