"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ChevronRight, Plus, Search } from "lucide-react";
import type { CaseSummary } from "@/lib/cases";
import { formatUtc, shortCaseId } from "@/lib/clinical";
import { CaseStatusBadge, QualityBadge, TierBadge } from "@/components/Badges";

type Filter = "all" | "awaiting" | "priority" | "signed_off";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All cases" },
  { key: "awaiting", label: "Awaiting review" },
  { key: "priority", label: "Priority queue" },
  { key: "signed_off", label: "Signed off" },
];

export function CasesExplorer({ cases, facilityCode }: { cases: CaseSummary[]; facilityCode: string }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");

  const counts = useMemo(
    () => ({
      all: cases.length,
      awaiting: cases.filter((c) => c.status === "awaiting_review").length,
      priority: cases.filter(
        (c) =>
          c.status === "awaiting_review" &&
          (c.effective_tier === "urgent_escalation" || c.effective_tier === "prompt_review"),
      ).length,
      signed_off: cases.filter((c) => c.status === "signed_off").length,
    }),
    [cases],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toUpperCase();
    return cases.filter((item) => {
      if (filter === "awaiting" && item.status !== "awaiting_review") return false;
      if (filter === "signed_off" && item.status !== "signed_off") return false;
      if (
        filter === "priority" &&
        !(
          item.status === "awaiting_review" &&
          (item.effective_tier === "urgent_escalation" || item.effective_tier === "prompt_review")
        )
      ) {
        return false;
      }
      if (!q) return true;
      const short = shortCaseId(item.id).toUpperCase();
      return short.includes(q) || item.id.toUpperCase().includes(q) || item.effective_tier.toUpperCase().includes(q);
    });
  }, [cases, filter, query]);

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.09em] text-teal-700">{facilityCode}</p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px]">Case worklist</h1>
          <p className="mt-1.5 text-sm text-slate-500">
            {counts.all} active de-identified case{counts.all === 1 ? "" : "s"} · sorted by most recent capture
          </p>
        </div>
        <Link
          href="/capture"
          className="cb-focus inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-teal-950"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          New capture
        </Link>
      </header>

      <div className="cb-card overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:p-5">
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter cases">
            {FILTERS.map((item) => {
              const active = filter === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(item.key)}
                  className={`cb-focus inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-semibold transition ${
                    active
                      ? "bg-teal-900 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200/80 hover:text-slate-900"
                  }`}
                >
                  {item.label}
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10.5px] font-bold ${
                      active ? "bg-white/15 text-teal-50" : "bg-white text-slate-500"
                    }`}
                  >
                    {counts[item.key]}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search by case ID or tier…"
              aria-label="Search cases"
              className="cb-focus w-full rounded-xl border border-slate-200 bg-white py-2 pl-10 pr-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600"
            />
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="px-5 py-14 text-center">
            <h2 className="text-[15px] font-bold text-slate-900">
              {cases.length === 0 ? "No cases captured yet" : "No cases match these filters"}
            </h2>
            <p className="mx-auto mt-1.5 max-w-sm text-[13px] text-slate-500">
              {cases.length === 0
                ? "Start a capture to redact an ECG on-device and run the quality gate."
                : "Try clearing the search or switching back to all cases."}
            </p>
            {cases.length === 0 ? (
              <Link
                href="/capture"
                className="cb-focus mt-5 inline-flex items-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-950"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Capture ECG
              </Link>
            ) : null}
          </div>
        ) : (
          <>
            <div className="divide-y divide-slate-100 lg:hidden">
              {filtered.map((item) => (
                <Link key={item.id} href={`/cases/${item.id}`} className="cb-focus block px-4 py-4 hover:bg-slate-50/80">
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
            <div className="hidden overflow-x-auto lg:block cb-scroll">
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
                  {filtered.map((item) => (
                    <tr key={item.id} className="group transition hover:bg-slate-50/80">
                      <td className="px-5 py-3.5">
                        <Link
                          href={`/cases/${item.id}`}
                          className="cb-focus block font-mono text-[13px] font-semibold text-slate-900 group-hover:text-teal-800"
                        >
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
    </div>
  );
}
