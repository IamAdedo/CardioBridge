import { AlertTriangle, Camera, CheckCircle2, Info, XCircle } from "lucide-react";
import { QualityBadge } from "@/components/Badges";
import type { QualityReport } from "@/lib/types";

const CHECK_LABELS: Record<string, string> = {
  resolution: "Resolution",
  blur: "Sharpness",
  glare: "Glare",
  grid_contrast: "Grid contrast",
  clipping: "Clipping",
  skew: "Page alignment",
  baseline_wander: "Baseline stability",
};

const CHECK_ORDER = ["resolution", "blur", "glare", "grid_contrast", "clipping", "skew", "baseline_wander"];

function StatusIcon({ status }: { status: "pass" | "warn" | "fail" }) {
  if (status === "pass") return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />;
  if (status === "warn") return <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />;
  return <XCircle className="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />;
}

export function QualityPanel({ quality }: { quality: QualityReport }) {
  const checks = CHECK_ORDER.filter((key) => quality.checks?.[key]);
  const blocking = quality.blocking_failures ?? [];

  return (
    <section className="cb-card p-5" aria-label="Capture quality audit">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[15px] font-bold tracking-tight text-slate-900">Capture quality audit</h2>
          <p className="mt-0.5 text-[12px] text-slate-500">
            {quality.status === "pass"
              ? "All image checks passed before measurements were extracted."
              : quality.status === "warn"
                ? "Marginal capture — automated findings carry a quality caveat."
                : "Automated measurements withheld. Recapture or interpret manually."}
          </p>
        </div>
        <QualityBadge status={quality.status} />
      </div>

      {quality.status === "fail" ? (
        <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4">
          <div className="flex items-start gap-2.5">
            <Camera className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
            <div>
              <div className="text-[13px] font-bold text-red-900">Recapture recommended</div>
              {blocking.length > 0 ? (
                <div className="mt-1 text-[11.5px] font-semibold uppercase tracking-[0.05em] text-red-700">
                  Blocking checks: {blocking.map((b) => CHECK_LABELS[b] ?? b).join(", ")}
                </div>
              ) : null}
              <ul className="mt-2 space-y-1.5 text-[12.5px] leading-relaxed text-red-900">
                {(quality.recapture_prompts?.length
                  ? quality.recapture_prompts
                  : quality.issues.map((issue) => issue.message)
                ).map((prompt, index) => (
                  <li key={index} className="flex gap-2">
                    <span aria-hidden="true">•</span>
                    <span>{prompt}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      ) : null}

      {quality.status === "warn" ? (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            <div>
              <div className="text-[13px] font-bold text-amber-950">Marginal quality caveat</div>
              <ul className="mt-1.5 space-y-1 text-[12.5px] leading-relaxed text-amber-950/85">
                {quality.issues.map((issue, index) => (
                  <li key={index}>{issue.message}</li>
                ))}
              </ul>
              <p className="mt-2 text-[11.5px] leading-relaxed text-amber-950/70">
                A quality warning prevents Routine Review. Confirm all values directly against the source ECG.
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {checks.length > 0 ? (
        <ul className="mt-4 grid gap-2 sm:grid-cols-2">
          {checks.map((key) => {
            const check = quality.checks[key];
            return (
              <li
                key={key}
                className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 ${
                  check.status === "pass"
                    ? "border-slate-200 bg-slate-50/60"
                    : check.status === "warn"
                      ? "border-amber-200 bg-amber-50/60"
                      : "border-red-200 bg-red-50/60"
                }`}
              >
                <StatusIcon status={check.status} />
                <div className="min-w-0">
                  <div className="text-[12px] font-bold text-slate-800">{CHECK_LABELS[key] ?? key}</div>
                  <div className="mt-0.5 text-[11.5px] leading-snug text-slate-600">{check.message}</div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
