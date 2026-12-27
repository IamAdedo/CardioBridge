import Link from "next/link";
import { redirect } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  ChevronRight,
  Clock,
  FileText,
  FolderOpen,
  Plus,
  ScanLine,
  ShieldCheck,
} from "lucide-react";
import { getSessionUser } from "@/lib/auth";
import { listCasesForUser, type CaseSummary } from "@/lib/cases";
import { formatUtc, roleLabel, shortCaseId } from "@/lib/clinical";
import { CaseStatusBadge, QualityBadge, TierBadge } from "@/components/Badges";

export const metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

function greeting(): string {
  const hour = new Date().getUTCHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

export default async function DashboardPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const cases = await listCasesForUser(user, 100);
  const awaiting = cases.filter((c) => c.status === "awaiting_review");
  const highPriority = awaiting.filter((c) => c.effective_tier === "urgent_escalation" || c.effective_tier === "prompt_review");
  const signedOff = cases.filter((c) => c.status === "signed_off");
  const recent = cases.slice(0, 6);

  const stats = [
    {
      label: "Awaiting sign-off",
      value: awaiting.length,
      hint: "Need clinician verification",
      icon: Clock,
      tone: "bg-sky-50 text-sky-700",
    },
    {
      label: "Priority queue",
      value: highPriority.length,
      hint: "Urgent or prompt, unsigned",
      icon: AlertTriangle,
      tone: "bg-amber-50 text-amber-700",
    },
    {
      label: "Signed off",
      value: signedOff.length,
      hint: "Ready for PDF or handoff",
      icon: BadgeCheck,
      tone: "bg-emerald-50 text-emerald-700",
    },
    {
      label: "Active cases",
      value: cases.length,
      hint: "Within retention window",
      icon: FolderOpen,
      tone: "bg-slate-100 text-slate-700",
    },
  ];

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.09em] text-teal-700">
            {user.facility_code} · {roleLabel(user.role)}
          </p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px]">
            {greeting()}, {user.full_name.split(" ")[0]}.
          </h1>
          <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-slate-500">
            Capture a de-identified 12-lead ECG, review the quality-gated triage, and sign off a structured handoff.
          </p>
        </div>
        <Link
          href="/capture"
          className="cb-focus inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-950"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Capture &amp; redact ECG
        </Link>
      </header>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4" aria-label="Case overview">
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <div key={stat.label} className="cb-card p-4 sm:p-5">
              <div className="flex items-start justify-between gap-2">
                <div className="text-[12px] font-semibold text-slate-500">{stat.label}</div>
                <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${stat.tone}`}>
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
              </div>
              <div className="mt-2 text-[28px] font-bold leading-none tracking-tight text-slate-900">{stat.value}</div>
              <div className="mt-2 text-[11.5px] leading-snug text-slate-500">{stat.hint}</div>
            </div>
          );
        })}
      </section>

      <section className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="cb-card overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div>
              <h2 className="text-[15px] font-bold tracking-tight text-slate-900">Recent cases</h2>
              <p className="mt-0.5 text-[12px] text-slate-500">De-identified ECG encounters at your facility</p>
            </div>
            <Link
              href="/cases"
              className="cb-focus inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12.5px] font-semibold text-teal-800 hover:bg-teal-50"
            >
              View all
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>

          {recent.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-teal-50 text-teal-700">
                <ScanLine className="h-6 w-6" aria-hidden="true" />
              </div>
              <h3 className="mt-4 text-[15px] font-bold text-slate-900">No cases yet</h3>
              <p className="mx-auto mt-1.5 max-w-sm text-[13px] leading-relaxed text-slate-500">
                Upload or photograph a 12-lead ECG. You will redact patient identifiers on-device before anything is
                sent for triage.
              </p>
              <Link
                href="/capture"
                className="cb-focus mt-5 inline-flex items-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-950"
              >
                Start a capture
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>
          ) : (
            <>
              <div className="divide-y divide-slate-100 lg:hidden">
                {recent.map((item) => (
                  <Link key={item.id} href={`/cases/${item.id}`} className="cb-focus block px-5 py-4 hover:bg-slate-50/80">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="font-mono text-[13px] font-semibold text-slate-900">{shortCaseId(item.id)}</div>
                        <div className="mt-1 text-[11.5px] text-slate-500">{formatUtc(item.created_at)}</div>
                      </div>
                      <TierBadge tier={item.effective_tier} compact />
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <QualityBadge status={item.quality_status} />
                      <CaseStatusBadge status={item.status} />
                    </div>
                  </Link>
                ))}
              </div>
              <div className="hidden overflow-x-auto lg:block">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 text-[11px] font-bold uppercase tracking-[0.06em] text-slate-500">
                      <th className="px-5 py-3">Case</th>
                      <th className="px-4 py-3">Triage tier</th>
                      <th className="px-4 py-3">Quality</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Captured</th>
                      <th className="px-5 py-3" aria-label="Open" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {recent.map((item) => (
                      <tr key={item.id} className="group transition hover:bg-slate-50/80">
                        <td className="px-5 py-3.5">
                          <Link href={`/cases/${item.id}`} className="cb-focus block font-mono text-[13px] font-semibold text-slate-900 group-hover:text-teal-800">
                            {shortCaseId(item.id)}
                          </Link>
                          <div className="text-[11.5px] text-slate-500">by {item.clinician_name ?? "Clinician"}</div>
                        </td>
                        <td className="px-4 py-3.5">
                          <TierBadge tier={item.effective_tier} />
                        </td>
                        <td className="px-4 py-3.5">
                          <QualityBadge status={item.quality_status} />
                        </td>
                        <td className="px-4 py-3.5">
                          <CaseStatusBadge status={item.status} />
                        </td>
                        <td className="px-4 py-3.5 text-[12.5px] text-slate-600">{formatUtc(item.created_at)}</td>
                        <td className="px-5 py-3.5 text-right">
                          <Link
                            href={`/cases/${item.id}`}
                            aria-label={`Open case ${shortCaseId(item.id)}`}
                            className="cb-focus inline-flex rounded-lg p-1.5 text-slate-400 group-hover:text-teal-700"
                          >
                            <ChevronRight className="h-4 w-4" aria-hidden="true" />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <aside className="space-y-4">
          <div className="cb-card p-5">
            <h2 className="text-[15px] font-bold tracking-tight text-slate-900">Capture-to-handoff flow</h2>
            <ol className="mt-4 space-y-4">
              {[
                {
                  icon: ShieldCheck,
                  title: "1 · Redact on-device",
                  body: "Header strip pre-highlighted. Black-box brush and fresh canvas re-encode strip metadata.",
                },
                {
                  icon: ScanLine,
                  title: "2 · Quality-gated triage",
                  body: "Poor strips are blocked from Routine Review and return recapture prompts instead.",
                },
                {
                  icon: FileText,
                  title: "3 · Verify & hand off",
                  body: "Confirm, adjust, or reject each value. Export a PDF or expiring read-only link.",
                },
              ].map((step) => {
                const Icon = step.icon;
                return (
                  <li key={step.title} className="flex gap-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div>
                      <div className="text-[13px] font-semibold text-slate-800">{step.title}</div>
                      <p className="mt-0.5 text-[12px] leading-relaxed text-slate-500">{step.body}</p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
          <div className="rounded-2xl border border-teal-100 bg-gradient-to-br from-teal-50 to-white p-5">
            <div className="flex items-center gap-2 text-[13px] font-bold text-teal-950">
              <ShieldCheck className="h-4 w-4 text-teal-700" aria-hidden="true" />
              Privacy boundary
            </div>
            <p className="mt-1.5 text-[12px] leading-relaxed text-teal-950/70">
              Redacted PNG/WebP under 1.2 MB crosses the cloud boundary. Original photos never leave this device.
              Encrypted storage auto-purges after the retention window.
            </p>
          </div>
        </aside>
      </section>
    </div>
  );
}
