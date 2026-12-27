import { INTERVAL_FIELDS, TIER_META, formatUtc, roleLabel, shortCaseId } from "./clinical";
import type { CaseRow, TriageTier, VerifiedPayload } from "./types";
import { effectiveTier } from "./verification";

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const TIER_ACCENT: Record<TriageTier, { fg: string; bg: string; border: string }> = {
  urgent_escalation: { fg: "#991b1b", bg: "#fef2f2", border: "#fecaca" },
  prompt_review: { fg: "#92400e", bg: "#fffbeb", border: "#fde68a" },
  routine_review: { fg: "#065f46", bg: "#ecfdf5", border: "#a7f3d0" },
  unclassified: { fg: "#334155", bg: "#f1f5f9", border: "#cbd5e1" },
};

function shell(title: string, body: string, extraHead = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<meta name="referrer" content="no-referrer" />
<title>${escapeHtml(title)}</title>
${extraHead}
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #f4f7f8; color: #0f2429; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; line-height: 1.5; -webkit-font-smoothing: antialiased; }
  .page { max-width: 880px; margin: 0 auto; padding: 20px 16px 56px; }
  .topbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 18px; }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; letter-spacing: -0.01em; font-size: 17px; }
  .brand-mark { width: 34px; height: 34px; border-radius: 10px; background: #0d3b42; display: grid; place-items: center; color: #7dd3c7; }
  .readonly { font-size: 12px; font-weight: 600; color: #0f5c66; background: #e3f3f4; border: 1px solid #bfe3e6; border-radius: 999px; padding: 5px 11px; }
  .card { background: #fff; border: 1px solid #dbe4e6; border-radius: 16px; padding: 20px; box-shadow: 0 1px 2px rgba(15, 36, 41, 0.04); margin-bottom: 16px; }
  .eyebrow { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #0e7490; margin: 0 0 8px; }
  h1 { font-size: 22px; margin: 0 0 6px; letter-spacing: -0.02em; }
  h2 { font-size: 15px; margin: 0 0 12px; letter-spacing: -0.01em; }
  p { margin: 0 0 10px; }
  .muted { color: #5a6b70; font-size: 13px; }
  .tier { border-radius: 14px; padding: 16px; border: 1px solid; margin-bottom: 16px; }
  .tier .label { font-size: 22px; font-weight: 800; letter-spacing: -0.02em; margin-bottom: 4px; }
  .tier .sub { font-size: 13px; font-weight: 600; opacity: 0.85; margin-bottom: 8px; }
  .meta-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 18px; }
  .meta-label { font-size: 10px; letter-spacing: 0.06em; text-transform: uppercase; color: #6b7c80; font-weight: 700; }
  .meta-value { font-size: 13.5px; color: #163238; font-weight: 500; word-break: break-word; }
  .image-wrap { border: 1px solid #dbe4e6; border-radius: 12px; overflow: hidden; background: #f8fafb; }
  .image-wrap img { display: block; width: 100%; height: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
  th { text-align: left; font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.06em; color: #5f7175; padding: 8px 10px; background: #f2f6f7; border-bottom: 1px solid #dbe4e6; }
  td { padding: 10px; border-bottom: 1px solid #e8eef0; vertical-align: top; }
  tr:last-child td { border-bottom: none; }
  .val { font-weight: 700; color: #0f2429; }
  .ai-val { display: block; font-size: 11.5px; color: #6b7c80; margin-top: 2px; }
  .pill { display: inline-block; font-size: 11px; font-weight: 700; border-radius: 999px; padding: 2px 8px; }
  .pill-ok { background: #ecfdf5; color: #065f46; }
  .pill-warn { background: #fffbeb; color: #92400e; }
  .pill-red { background: #fef2f2; color: #991b1b; }
  .list { margin: 0; padding-left: 18px; font-size: 13.5px; color: #33494e; }
  .list li { margin-bottom: 6px; }
  .notes { white-space: pre-wrap; font-size: 14px; color: #163238; }
  .disclaimer { background: #f2f6f7; border: 1px solid #dbe4e6; border-radius: 12px; padding: 14px; font-size: 12.5px; color: #51646a; }
  .print-btn { appearance: none; border: 1px solid #bfe3e6; background: #fff; color: #0f5c66; font-weight: 600; font-size: 13px; padding: 8px 14px; border-radius: 10px; cursor: pointer; }
  .print-btn:hover { background: #effafa; }
  @media (max-width: 560px) { .meta-grid { grid-template-columns: 1fr; } .card { padding: 16px; border-radius: 14px; } th, td { padding: 8px 6px; } }
  @media print { body { background: #fff; } .page { max-width: none; padding: 0; } .card { box-shadow: none; break-inside: avoid; } .no-print { display: none !important; } }
</style>
</head>
<body>
<div class="page">${body}</div>
</body>
</html>`;
}

function brandHeader(): string {
  return `<header class="topbar">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12h4l2.5-7 4 14 2.5-7H22"/></svg>
      </span>
      CardioBridge
    </div>
    <span class="readonly">Read-only consult handoff</span>
  </header>`;
}

export function renderDenialHtml(status: 404 | 410): string {
  const expired = status === 410;
  return shell(
    expired ? "Handoff link expired or revoked" : "Handoff link not found",
    `${brandHeader()}
    <main class="card" style="text-align:center; padding: 38px 22px;">
      <p class="eyebrow">${expired ? "Link no longer active" : "Unavailable"}</p>
      <h1>${expired ? "This handoff link has expired or been revoked." : "This handoff link was not found."}</h1>
      <p class="muted" style="max-width: 460px; margin: 8px auto 0;">
        ${
          expired
            ? "For patient privacy, consult links expire automatically and can be revoked by the treating clinician. No ECG image or case data was returned. Ask the referring clinician to issue a new link."
            : "The link may be mistyped, or the case may have been removed under the retention policy. No ECG image or case data was returned."
        }
      </p>
    </main>`,
  );
}

function actionPill(action: string): string {
  if (action === "confirm" || action === "confirmed") return `<span class="pill pill-ok">Confirmed</span>`;
  if (action === "adjust") return `<span class="pill pill-warn">Adjusted</span>`;
  return `<span class="pill pill-red">Rejected</span>`;
}

export interface PublicHandoffCase extends CaseRow {
  verified_intervals_json: VerifiedPayload | null;
}

export function renderHandoffHtml(caseRow: PublicHandoffCase, token: string, linkExpiresAt: Date): string {
  const verified = caseRow.verified_intervals_json;
  const ai = caseRow.ai_result_json;
  const tier = effectiveTier(verified, caseRow.triage_tier);
  const tierMeta = TIER_META[tier];
  const accent = TIER_ACCENT[tier];
  const verifier = verified?.verifier;
  const encodedToken = encodeURIComponent(token);

  const metaItems: [string, string][] = [
    ["Case reference", shortCaseId(caseRow.id)],
    ["Facility", caseRow.facility_code],
    ["ECG captured", formatUtc(caseRow.created_at)],
    ["Clinician sign-off", formatUtc(caseRow.signed_off_at)],
    [
      "Verified by",
      verifier ? `${verifier.full_name} - ${roleLabel(verifier.role)}` : (caseRow.signed_off_by_name ?? "Clinician"),
    ],
    ["Link access expires", formatUtc(linkExpiresAt)],
  ];

  const intervalRows = INTERVAL_FIELDS.map((meta) => {
    const aiItem = ai.measurements?.intervals?.[meta.key];
    if (!aiItem) return "";
    const entry = verified?.intervals?.[meta.key];
    const finalValue = entry ? entry.value : aiItem.value;
    const display = finalValue === null ? "Not reported" : `${Math.round(finalValue * 10) / 10} ${aiItem.unit}`;
    const aiDisplay = aiItem.value === null ? "Not measurable" : `${Math.round(aiItem.value * 10) / 10} ${aiItem.unit}`;
    const showAi = !entry || entry.action !== "confirm" || entry.value !== aiItem.value;
    const reason = entry?.reason
      ? `<div class="muted" style="margin-top:4px; font-size:12px;">${escapeHtml(entry.reason)}</div>`
      : "";
    return `<tr>
      <td><strong>${escapeHtml(meta.label)}</strong><div class="muted" style="font-size:11.5px;">Ref: ${escapeHtml(meta.reference)}</div></td>
      <td><span class="val">${escapeHtml(display)}</span>${showAi ? `<span class="ai-val">AI: ${escapeHtml(aiDisplay)}</span>` : ""}</td>
      <td>${entry ? actionPill(entry.action) : `<span class="pill pill-warn">Pending</span>`}${reason}</td>
    </tr>`;
  }).join("");

  const flagItems = ai.triage.drivers
    .map((driver) => {
      const entry = verified?.flags?.[driver.code];
      const state = entry
        ? entry.action === "confirm"
          ? `<span class="pill pill-ok">Clinician confirmed</span>`
          : `<span class="pill pill-red">Clinician dismissed</span>`
        : `<span class="pill pill-warn">Unreviewed</span>`;
      return `<li><strong>${escapeHtml(driver.label)}</strong> (${escapeHtml(driver.severity)}) - ${state}${
        entry?.reason ? `<div class="muted" style="margin-top:2px;">${escapeHtml(entry.reason)}</div>` : ""
      }<div class="muted" style="margin-top:2px;">${escapeHtml(driver.rationale)}</div></li>`;
    })
    .join("");

  const guidelineItems = ai.triage.guideline_notes.map((n) => `<li>${escapeHtml(n)}</li>`).join("");
  const qualityIssues = caseRow.quality_report_json.issues
    .map(
      (issue) =>
        `<li><strong>${escapeHtml(issue.severity.toUpperCase())}:</strong> ${escapeHtml(issue.message)} ${escapeHtml(issue.detail)}</li>`,
    )
    .join("");

  const body = `${brandHeader()}
  <div class="tier" style="color:${accent.fg}; background:${accent.bg}; border-color:${accent.border};">
    <div class="eyebrow" style="color:${accent.fg}; opacity:0.8;">Clinician-verified triage tier</div>
    <div class="label">${escapeHtml(tierMeta.label)}</div>
    <div class="sub">AI tier: ${escapeHtml(TIER_META[caseRow.triage_tier].label)}${
      caseRow.triage_tier !== tier ? " - overridden by clinician" : " - confirmed by clinician"
    }</div>
    <p style="margin:0; font-size:13.5px; color:#24393e;">${escapeHtml(ai.triage.rationale)}</p>
    <p style="margin:8px 0 0; font-size:12.5px; color:#4b6065;"><strong>Uncertainty:</strong> ${escapeHtml(ai.triage.uncertainty)}</p>
  </div>

  <section class="card">
    <h2>Verified handoff summary</h2>
    <div class="meta-grid">
      ${metaItems
        .map(
          ([label, value]) =>
            `<div><div class="meta-label">${escapeHtml(label)}</div><div class="meta-value">${escapeHtml(value)}</div></div>`,
        )
        .join("")}
    </div>
  </section>

  <section class="card">
    <p class="eyebrow">Redacted 12-lead ECG</p>
    <div class="image-wrap">
      <img src="/handoff/${encodedToken}/image" alt="Redacted 12-lead ECG for ${escapeHtml(shortCaseId(caseRow.id))}" loading="eager" />
    </div>
    <p class="muted" style="margin: 10px 0 0;">Patient identifiers were redacted on-device before upload; image metadata was stripped by fresh canvas re-encoding.</p>
  </section>

  <section class="card">
    <h2>Verified measurements</h2>
    ${
      intervalRows
        ? `<div style="overflow-x:auto;"><table>
            <thead><tr><th>Parameter</th><th>Clinician verified</th><th>Decision</th></tr></thead>
            <tbody>${intervalRows}</tbody>
          </table></div>`
        : `<p class="muted">Automated interval measurements were withheld because the quality gate did not pass. Manual clinician interpretation of the source ECG is required.</p>`
    }
  </section>

  <section class="card">
    <h2>Triage flags</h2>
    ${flagItems ? `<ul class="list">${flagItems}</ul>` : `<p class="muted">No automated high-risk flags were raised. Standard clinician interpretation still applies.</p>`}
  </section>

  ${guidelineItems ? `<section class="card"><h2>Guideline notes</h2><ul class="list">${guidelineItems}</ul></section>` : ""}

  ${
    qualityIssues
      ? `<section class="card"><h2>Image quality notes</h2><ul class="list">${qualityIssues}</ul></section>`
      : ""
  }

  <section class="card">
    <h2>Clinician notes</h2>
    <p class="notes">${caseRow.clinician_notes?.trim() ? escapeHtml(caseRow.clinician_notes.trim()) : "No additional clinician notes recorded."}</p>
    <p class="muted" style="margin: 12px 0 0;">${
      verifier
        ? `Attested by ${escapeHtml(verifier.full_name)} (${escapeHtml(roleLabel(verifier.role))}, ${escapeHtml(verifier.facility_code)}) at ${escapeHtml(formatUtc(verifier.verified_at ?? caseRow.signed_off_at))}: values were reviewed against the source ECG.`
        : "Clinician attestation recorded at sign-off."
    }</p>
  </section>

  <div class="disclaimer">
    <strong>Clinical decision support only.</strong> ${escapeHtml(
      ai.disclaimer ||
        "This report does not replace clinician judgement, standard 12-lead ECG interpretation, or emergency care pathways.",
    )}
  </div>

  <div class="no-print" style="display:flex; justify-content:flex-end; margin-top:16px;">
    <button class="print-btn" type="button" onclick="window.print()">Print this handoff</button>
  </div>`;

  return shell(
    `CardioBridge handoff - ${shortCaseId(caseRow.id)}`,
    body,
    `<meta http-equiv="Cache-Control" content="no-store" />`,
  );
}
