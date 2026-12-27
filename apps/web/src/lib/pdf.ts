import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import sharp from "sharp";
import { INTERVAL_FIELDS, TIER_META, formatUtc, roleLabel, shortCaseId } from "./clinical";
import type { CaseRow, TriageTier, VerifiedIntervalEntry } from "./types";
import { effectiveTier } from "./verification";

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 44;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const BOTTOM_LIMIT = MARGIN + 34;

const COLORS = {
  ink: rgb(0.07, 0.15, 0.18),
  slate: rgb(0.32, 0.39, 0.42),
  muted: rgb(0.45, 0.52, 0.55),
  line: rgb(0.86, 0.89, 0.9),
  panel: rgb(0.95, 0.97, 0.97),
  white: rgb(1, 1, 1),
  teal: rgb(0.05, 0.42, 0.48),
  navy: rgb(0.06, 0.18, 0.22),
  red: rgb(0.72, 0.14, 0.16),
  redBg: rgb(0.99, 0.92, 0.92),
  amber: rgb(0.66, 0.42, 0.05),
  amberBg: rgb(0.99, 0.96, 0.88),
  green: rgb(0.06, 0.45, 0.28),
  greenBg: rgb(0.91, 0.97, 0.93),
  grey: rgb(0.33, 0.4, 0.43),
  greyBg: rgb(0.94, 0.96, 0.97),
};

function tierColors(tier: TriageTier): { fg: RGB; bg: RGB } {
  switch (tier) {
    case "urgent_escalation":
      return { fg: COLORS.red, bg: COLORS.redBg };
    case "prompt_review":
      return { fg: COLORS.amber, bg: COLORS.amberBg };
    case "routine_review":
      return { fg: COLORS.green, bg: COLORS.greenBg };
    default:
      return { fg: COLORS.grey, bg: COLORS.greyBg };
  }
}

/** pdf-lib standard fonts only cover WinAnsi; transliterate common clinical symbols. */
function sanitize(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\u2265/g, ">=")
    .replace(/\u2264/g, "<=")
    .replace(/\u2212/g, "-")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, "...")
    .replace(/\u2192/g, "->")
    .replace(/\u2022/g, "-")
    .replace(/\t/g, "  ")
    .replace(/[^\x0A\x20-\x7E\xA0-\xFF]/g, "");
}

interface TextOptions {
  size?: number;
  color?: RGB;
  font?: PDFFont;
  lineHeight?: number;
  x?: number;
  maxWidth?: number;
}

class ReportBuilder {
  doc: PDFDocument;
  page!: PDFPage;
  y = PAGE_HEIGHT - MARGIN;
  font: PDFFont;
  bold: PDFFont;

  constructor(doc: PDFDocument, font: PDFFont, bold: PDFFont) {
    this.doc = doc;
    this.font = font;
    this.bold = bold;
    this.newPage();
  }

  newPage() {
    this.page = this.doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    this.y = PAGE_HEIGHT - MARGIN;
  }

  ensure(space: number) {
    if (this.y - space < BOTTOM_LIMIT) this.newPage();
  }

  wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
    const clean = sanitize(text);
    const lines: string[] = [];
    for (const paragraph of clean.split(/\r?\n/)) {
      if (paragraph.trim().length === 0) {
        lines.push("");
        continue;
      }
      const words = paragraph.split(/\s+/);
      let current = "";
      for (const word of words) {
        const candidate = current ? `${current} ${word}` : word;
        if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
          current = candidate;
          continue;
        }
        if (current) lines.push(current);
        if (font.widthOfTextAtSize(word, size) <= maxWidth) {
          current = word;
          continue;
        }
        let chunk = "";
        for (const ch of word) {
          if (font.widthOfTextAtSize(chunk + ch, size) > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      }
      if (current) lines.push(current);
    }
    return lines.length > 0 ? lines : [""];
  }

  text(text: string, options: TextOptions = {}): number {
    const size = options.size ?? 9.5;
    const lineHeight = options.lineHeight ?? size * 1.38;
    const x = options.x ?? MARGIN;
    const maxWidth = options.maxWidth ?? CONTENT_WIDTH;
    const font = options.font ?? this.font;
    const color = options.color ?? COLORS.ink;
    const lines = this.wrap(text, font, size, maxWidth);
    for (const line of lines) {
      this.ensure(lineHeight);
      if (line) {
        this.page.drawText(line, { x, y: this.y - size, size, font, color });
      }
      this.y -= lineHeight;
    }
    return this.y;
  }

  sectionTitle(title: string) {
    this.ensure(30);
    this.y -= 10;
    this.page.drawText(sanitize(title.toUpperCase()), {
      x: MARGIN,
      y: this.y - 8.5,
      size: 8.5,
      font: this.bold,
      color: COLORS.teal,
    });
    this.y -= 14;
    this.page.drawLine({
      start: { x: MARGIN, y: this.y },
      end: { x: PAGE_WIDTH - MARGIN, y: this.y },
      thickness: 0.75,
      color: COLORS.line,
    });
    this.y -= 8;
  }
}

function intervalRowValue(entry: VerifiedIntervalEntry | undefined, aiValue: number | null): string {
  if (!entry) return aiValue === null ? "—" : String(Math.round(aiValue * 10) / 10);
  if (entry.value === null) return "Not reported";
  return `${Math.round(entry.value * 10) / 10} ${entry.unit}`;
}

function actionLabel(entry: VerifiedIntervalEntry | undefined): string {
  if (!entry) return "Pending";
  switch (entry.action) {
    case "confirm":
      return "Confirmed";
    case "adjust":
      return "Adjusted";
    case "reject":
      return "Rejected";
    default:
      return entry.action;
  }
}

export async function generateCasePdf(caseRow: CaseRow, imageBytes: Buffer): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(`CardioBridge Consult Handoff ${shortCaseId(caseRow.id)}`);
  doc.setAuthor("CardioBridge Clinical Decision Support");
  doc.setSubject("Clinician-verified ECG consult handoff (de-identified)");
  doc.setCreator("CardioBridge MVP");

  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const builder = new ReportBuilder(doc, font, bold);

  // Header band
  builder.page.drawRectangle({ x: 0, y: PAGE_HEIGHT - 82, width: PAGE_WIDTH, height: 82, color: COLORS.navy });
  builder.page.drawText("CardioBridge", {
    x: MARGIN,
    y: PAGE_HEIGHT - 40,
    size: 20,
    font: bold,
    color: COLORS.white,
  });
  builder.page.drawText("Consult Handoff Report - Clinician Verified", {
    x: MARGIN,
    y: PAGE_HEIGHT - 58,
    size: 10,
    font,
    color: rgb(0.8, 0.9, 0.92),
  });
  builder.page.drawText("DECISION SUPPORT - NOT AN AUTONOMOUS DIAGNOSIS", {
    x: PAGE_WIDTH - MARGIN - bold.widthOfTextAtSize("DECISION SUPPORT - NOT AN AUTONOMOUS DIAGNOSIS", 7),
    y: PAGE_HEIGHT - 40,
    size: 7,
    font: bold,
    color: rgb(0.8, 0.9, 0.92),
  });
  builder.y = PAGE_HEIGHT - 102;

  const verified = caseRow.verified_intervals_json;
  const ai = caseRow.ai_result_json;
  const tier = effectiveTier(verified, caseRow.triage_tier);
  const tierMeta = TIER_META[tier];
  const tierCol = tierColors(tier);

  // Triage badge panel
  builder.ensure(66);
  const panelTop = builder.y;
  const panelHeight = 58;
  builder.page.drawRectangle({
    x: MARGIN,
    y: panelTop - panelHeight,
    width: CONTENT_WIDTH,
    height: panelHeight,
    color: tierCol.bg,
    borderColor: tierCol.fg,
    borderWidth: 0.6,
  });
  builder.page.drawText("CLINICIAN-VERIFIED TRIAGE TIER", {
    x: MARGIN + 12,
    y: panelTop - 16,
    size: 7.5,
    font: bold,
    color: tierCol.fg,
  });
  builder.page.drawText(sanitize(tierMeta.label), {
    x: MARGIN + 12,
    y: panelTop - 34,
    size: 16,
    font: bold,
    color: tierCol.fg,
  });
  builder.page.drawText(
    sanitize(
      `AI tier: ${TIER_META[caseRow.triage_tier].label}${
        caseRow.triage_tier !== tier ? "  |  Overridden by clinician" : "  |  Confirmed by clinician"
      }`,
    ),
    { x: MARGIN + 12, y: panelTop - 48, size: 8, font, color: tierCol.fg },
  );
  builder.y = panelTop - panelHeight - 14;

  // Meta grid
  const verifier = verified?.verifier;
  const metaRows: [string, string][] = [
    ["Case ID", shortCaseId(caseRow.id)],
    ["Facility", caseRow.facility_code],
    ["Captured", formatUtc(caseRow.created_at)],
    ["Signed off", formatUtc(caseRow.signed_off_at)],
    [
      "Verifying clinician",
      verifier ? `${verifier.full_name} (${roleLabel(verifier.role)})` : (caseRow.signed_off_by_name ?? "Clinician"),
    ],
    ["Quality audit", `${caseRow.quality_status.toUpperCase()} - ${caseRow.image_width} x ${caseRow.image_height} px`],
  ];
  const colWidth = CONTENT_WIDTH / 2;
  for (let i = 0; i < metaRows.length; i += 2) {
    builder.ensure(24);
    const rowTop = builder.y;
    for (let col = 0; col < 2; col++) {
      const item = metaRows[i + col];
      if (!item) continue;
      const x = MARGIN + col * colWidth;
      builder.page.drawText(sanitize(item[0].toUpperCase()), {
        x,
        y: rowTop - 7.5,
        size: 6.5,
        font: bold,
        color: COLORS.muted,
      });
      const fitted = builder.wrap(item[1], font, 9, colWidth - 10)[0] ?? "";
      builder.page.drawText(sanitize(fitted), {
        x,
        y: rowTop - 19,
        size: 9,
        font,
        color: COLORS.ink,
      });
    }
    builder.y = rowTop - 26;
  }

  // Redacted ECG image
  builder.sectionTitle("Redacted 12-lead ECG");
  let embeddedImage: Awaited<ReturnType<PDFDocument["embedPng"]>> | null = null;
  try {
    const png = await sharp(imageBytes).png().toBuffer();
    embeddedImage = await doc.embedPng(png);
  } catch {
    embeddedImage = null;
  }
  if (embeddedImage) {
    const scale = Math.min(CONTENT_WIDTH / embeddedImage.width, 300 / embeddedImage.height, 1);
    const drawW = embeddedImage.width * scale;
    const drawH = embeddedImage.height * scale;
    builder.ensure(drawH + 16);
    const x = MARGIN + (CONTENT_WIDTH - drawW) / 2;
    const imageBottom = builder.y - drawH;
    builder.page.drawImage(embeddedImage, { x, y: imageBottom, width: drawW, height: drawH });
    builder.page.drawRectangle({
      x,
      y: imageBottom,
      width: drawW,
      height: drawH,
      borderColor: COLORS.line,
      borderWidth: 0.75,
    });
    builder.y = imageBottom - 8;
    builder.text("PII redacted on-device before upload; metadata stripped by fresh canvas re-encode.", {
      size: 7.5,
      color: COLORS.muted,
    });
  } else {
    builder.text("Redacted ECG image could not be embedded in this export.", { color: COLORS.red, size: 8.5 });
  }

  // Intervals table
  builder.sectionTitle("Verified measurements");
  const columns = [
    { label: "Parameter", width: 128 },
    { label: "AI", width: 76 },
    { label: "Clinician verified", width: 92 },
    { label: "Decision", width: 62 },
    { label: "Rationale", width: CONTENT_WIDTH - 128 - 76 - 92 - 62 },
  ];
  const drawTableHeader = () => {
    builder.ensure(22);
    const top = builder.y;
    builder.page.drawRectangle({ x: MARGIN, y: top - 16, width: CONTENT_WIDTH, height: 16, color: COLORS.panel });
    let x = MARGIN + 5;
    for (const column of columns) {
      builder.page.drawText(column.label.toUpperCase(), {
        x,
        y: top - 11,
        size: 6.5,
        font: bold,
        color: COLORS.slate,
      });
      x += column.width;
    }
    builder.y = top - 16;
  };
  drawTableHeader();

  const intervals = ai.measurements?.intervals;
  if (intervals) {
    for (const meta of INTERVAL_FIELDS) {
      const aiItem = intervals[meta.key];
      if (!aiItem) continue;
      const entry = verified?.intervals?.[meta.key];
      const aiText = aiItem.value === null ? "Not measurable" : `${Math.round(aiItem.value * 10) / 10} ${aiItem.unit}`;
      const verifiedText = intervalRowValue(entry, aiItem.value);
      const reason = entry?.reason ?? "";
      const wrappedReason = builder.wrap(reason, font, 8, columns[4].width - 8);
      const rowLines = Math.max(1, Math.min(wrappedReason.length, 4));
      const rowHeight = 16 + (rowLines - 1) * 10;
      builder.ensure(rowHeight);
      const top = builder.y;
      const values = [meta.label, aiText, verifiedText, actionLabel(entry), reason || "—"];
      let x = MARGIN + 5;
      for (let c = 0; c < columns.length; c++) {
        const isResult = c === 2;
        const isReason = c === 4;
        if (isReason) {
          const lines = builder.wrap(values[c], font, 8, columns[c].width - 8).slice(0, 4);
          lines.forEach((line, idx) => {
            builder.page.drawText(line, { x, y: top - 11 - idx * 10, size: 8, font, color: COLORS.slate });
          });
        } else {
          const clipped = values[c].length > 34 ? `${values[c].slice(0, 31)}...` : values[c];
          builder.page.drawText(sanitize(clipped), {
            x,
            y: top - 11,
            size: 8,
            font: isResult ? bold : c === 0 ? bold : font,
            color: c === 0 ? COLORS.ink : c === 3 && entry?.action !== "confirm" ? COLORS.amber : COLORS.slate,
          });
        }
        x += columns[c].width;
      }
      builder.page.drawLine({
        start: { x: MARGIN, y: top - rowHeight },
        end: { x: PAGE_WIDTH - MARGIN, y: top - rowHeight },
        thickness: 0.5,
        color: COLORS.line,
      });
      builder.y = top - rowHeight;
    }
  } else {
    builder.text("Automated intervals were withheld because the quality gate did not pass. Manual clinician review is required.", {
      size: 8.5,
      color: COLORS.slate,
    });
  }

  // Triage rationale & uncertainty
  builder.sectionTitle("Triage rationale & uncertainty");
  builder.text(ai.triage.rationale, { size: 8.5, color: COLORS.ink });
  builder.y -= 2;
  builder.text(`Uncertainty: ${ai.triage.uncertainty}`, { size: 8.5, color: COLORS.slate });
  if (ai.triage.drivers.length > 0) {
    builder.y -= 4;
    for (const driver of ai.triage.drivers) {
      const entry = verified?.flags?.[driver.code];
      const decision = entry
        ? entry.action === "confirm"
          ? "Clinician confirmed"
          : "Clinician dismissed"
        : "Unreviewed";
      builder.ensure(18);
      const lineText = `- ${driver.label} (${driver.severity}): ${decision}${entry?.reason ? ` - ${entry.reason}` : ""}`;
      builder.text(lineText, { size: 8.2, color: COLORS.slate });
    }
  } else {
    builder.text("- No automated high-risk flags were raised.", { size: 8.2, color: COLORS.slate });
  }

  // Guideline notes
  if (ai.triage.guideline_notes.length > 0) {
    builder.sectionTitle("Guideline notes");
    for (const note of ai.triage.guideline_notes) {
      builder.text(`- ${note}`, { size: 8.2, color: COLORS.slate });
    }
  }

  // Quality notes
  builder.sectionTitle("Quality audit");
  if (caseRow.quality_report_json.issues.length > 0) {
    for (const issue of caseRow.quality_report_json.issues) {
      builder.text(`- ${issue.severity.toUpperCase()}: ${issue.message}${issue.detail ? ` ${issue.detail}` : ""}`, {
        size: 8.2,
        color: issue.severity === "fail" ? COLORS.red : COLORS.amber,
      });
    }
  } else {
    builder.text("No image quality issues were detected by the automated audit.", { size: 8.5, color: COLORS.slate });
  }

  // Clinician notes
  builder.sectionTitle("Clinician notes & attestation");
  builder.text(caseRow.clinician_notes?.trim() ? caseRow.clinician_notes.trim() : "No additional clinician notes recorded.", {
    size: 8.8,
    color: COLORS.ink,
  });
  builder.y -= 2;
  builder.text(
    verifier
      ? `Attested by ${verifier.full_name} (${roleLabel(verifier.role)}, ${verifier.facility_code}) at ${formatUtc(verifier.verified_at ?? caseRow.signed_off_at)}: values above were reviewed against the source ECG.`
      : "Clinician attestation recorded at sign-off.",
    { size: 8, color: COLORS.muted },
  );

  // Disclaimer
  builder.y -= 6;
  builder.ensure(48);
  const disclaimer =
    ai.disclaimer ||
    "Clinical decision support only. This report does not replace clinician judgement, standard 12-lead interpretation, or emergency care pathways.";
  const disclaimerTop = builder.y;
  const disclaimerLines = builder.wrap(`DISCLAIMER: ${disclaimer}`, font, 7.5, CONTENT_WIDTH - 16);
  const boxHeight = disclaimerLines.length * 10 + 12;
  builder.page.drawRectangle({
    x: MARGIN,
    y: disclaimerTop - boxHeight,
    width: CONTENT_WIDTH,
    height: boxHeight,
    color: COLORS.panel,
    borderColor: COLORS.line,
    borderWidth: 0.5,
  });
  disclaimerLines.forEach((line, idx) => {
    builder.page.drawText(line, {
      x: MARGIN + 8,
      y: disclaimerTop - 12 - idx * 10,
      size: 7.5,
      font,
      color: COLORS.slate,
    });
  });
  builder.y = disclaimerTop - boxHeight;

  // Footers on every page
  const pages = doc.getPages();
  pages.forEach((page, index) => {
    page.drawLine({
      start: { x: MARGIN, y: 34 },
      end: { x: PAGE_WIDTH - MARGIN, y: 34 },
      thickness: 0.5,
      color: COLORS.line,
    });
    page.drawText(
      sanitize(`CardioBridge - Confidential clinical handoff - ${shortCaseId(caseRow.id)} - Page ${index + 1} of ${pages.length}`),
      { x: MARGIN, y: 22, size: 7, font, color: COLORS.muted },
    );
  });

  const bytes = await doc.save();
  return Buffer.from(bytes);
}
