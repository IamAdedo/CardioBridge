// Real-browser smoke test for the CardioBridge capture → review → handoff flow.
//
// Prerequisites: web (http://localhost:3000) and inference worker (http://localhost:8000)
// must be running and pointed at a database seeded with the demo clinician.
//
//   npm --prefix apps/web run test:browser
//
// By default uses installed Chrome via Playwright (no browser download required);
// set PLAYWRIGHT_CHANNEL=bundled to use Playwright's downloaded Chromium instead.

import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, "..");
const artifactDir = path.join(webRoot, ".data", "browser");
const BASE = process.env.BROWSER_TEST_BASE_URL || "http://localhost:3000";
const EMAIL = process.env.SEED_CLINICIAN_EMAIL || "doctor@cardiobridge.local";
const PASSWORD = process.env.SEED_CLINICIAN_PASSWORD || "demo1234";

let passed = 0;
const failures = [];
function check(name, cond, extra = "") {
  if (cond) {
    passed += 1;
    console.log(`  ok  ${name}`);
  } else {
    failures.push(`${name} ${extra}`);
    console.log(`FAIL  ${name} ${extra}`);
  }
}

function attachDiagnostics(page, label, sink) {
  page.on("pageerror", (error) => sink.push(`[${label}] pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") {
      const text = message.text();
      // Expected denial responses (404/410 on revoked/unknown handoff links) surface as
      // resource errors in the browser console; they are asserted separately.
      const expectedDenial = /Failed to load resource: the server responded with a status of (404|410)/.test(text);
      if (!expectedDenial && !/favicon/i.test(text)) sink.push(`[${label}] console.error: ${text}`);
    }
  });
}

async function imageLoaded(locator) {
  const handle = await locator.elementHandle();
  if (!handle) return false;
  return locator.page().waitForFunction(
    (el) => el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0,
    handle,
    { timeout: 15_000 },
  ).then(() => true, () => false);
}

async function loadSample(page, label) {
  await page.getByRole("button", { name: new RegExp(label) }).click();
  await page.locator('svg[aria-label="Redaction box overlay"]').waitFor({ timeout: 15_000 });
}

async function uploadSample(page, label) {
  await loadSample(page, label);
  await page.locator("#redaction-confirm").check();
  await page.getByRole("button", { name: /Run quality-gated triage/ }).click();
  await page.waitForURL(/\/cases\/[0-9a-f-]{36}$/, { timeout: 45_000 });
  const caseId = page.url().split("/").pop();
  return caseId;
}

async function confirmAllIntervals(page) {
  const groups = page.locator('[role="group"][aria-label$=" decision"]');
  const count = await groups.count();
  for (let i = 0; i < count; i += 1) {
    await groups.nth(i).getByRole("button", { name: "Confirm", exact: true }).click();
  }
  return count;
}

async function signOff(page, notes) {
  await page.locator("#clinician-notes").fill(notes);
  await page.locator("#clinician-attestation").check();
  await page.getByRole("button", { name: /Sign off & lock case/ }).click();
  await page.getByRole("button", { name: /Download consult PDF/ }).waitFor({ timeout: 15_000 });
}

// PLAYWRIGHT_CHANNEL=chrome (default) drives installed Chrome; `bundled` uses
// the Playwright-managed Chromium (CI installs it with `playwright install`).
const browserChannel = process.env.PLAYWRIGHT_CHANNEL || "chrome";
const browser = await chromium.launch({
  ...(browserChannel === "bundled" ? {} : { channel: browserChannel }),
  headless: true,
});
const diagnostics = [];
let clinicianContext;
let publicContext;

try {
  await mkdir(artifactDir, { recursive: true });

  clinicianContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
  });
  const page = await clinicianContext.newPage();
  attachDiagnostics(page, "clinician", diagnostics);
  page.setDefaultTimeout(20_000);

  console.log("\n[1] Login & dashboard");
  {
    await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
    const heading = await page.getByRole("heading", { name: "Sign in to your facility" }).isVisible();
    check("login page renders", heading);

    await page.getByRole("button", { name: "Fill" }).click();
    const email = await page.locator("#email").inputValue();
    check("demo fill populates credentials", email === EMAIL);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(`${BASE}/`, { timeout: 20_000 });
    await page.getByText("Recent cases").first().waitFor();
    check("login redirects to dashboard", page.url() === `${BASE}/`);
    await page.screenshot({ path: path.join(artifactDir, "01-dashboard.png"), fullPage: true });
  }

  console.log("\n[2] Capture workbench: load, framing, redaction drawing, attestation");
  {
    await page.goto(`${BASE}/capture`, { waitUntil: "networkidle" });
    await loadSample(page, "Normal sinus");
    const overlay = page.locator('svg[aria-label="Redaction box overlay"]');
    const initialBoxes = await overlay.locator("rect").count();
    check("sample loads into canvas with default redaction strips", initialBoxes >= 2, `rects=${initialBoxes}`);

    // Drag a new redaction box over the middle of the ECG.
    const box = await overlay.boundingBox();
    if (box) {
      const sx = box.x + box.width * 0.3;
      const sy = box.y + box.height * 0.4;
      await page.mouse.move(sx, sy);
      await page.mouse.down();
      await page.mouse.move(sx + box.width * 0.18, sy + box.height * 0.12, { steps: 6 });
      await page.mouse.up();
    }
    const drawnBoxes = await overlay.locator("rect").count();
    check("dragging on the overlay adds a redaction box", drawnBoxes === initialBoxes + 1, `${initialBoxes} -> ${drawnBoxes}`);
    check("redaction region list shows each box", (await page.getByRole("button", { name: /Remove redaction region/ }).count()) === drawnBoxes);

    // Exercise perspective/rotation framing in the browser, then reset.
    await page.getByRole("button", { name: /Deskew, rotate & crop/ }).click();
    const slider = page.locator("#rotation");
    await slider.evaluate((el) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(el, "2");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const applyBtn = page.getByRole("button", { name: "Apply framing" });
    const applyEnabled = await applyBtn.isEnabled();
    check("rotation marks framing dirty and enables Apply", applyEnabled);
    if (applyEnabled) {
      await applyBtn.click();
      await page.locator('svg[aria-label="Redaction box overlay"]').waitFor({ timeout: 15_000 });
      const resetBoxes = await page.locator('svg[aria-label="Redaction box overlay"] rect').count();
      check("applying framing resets redaction boxes to fresh strips", resetBoxes >= 2, `rects=${resetBoxes}`);
      await page.getByRole("button", { name: "Replace image" }).click();
      await page.getByRole("button", { name: /Normal sinus/ }).waitFor();
      check("Replace image returns to the empty capture state", (await overlay.count()) === 0);
    }
    await loadSample(page, "Normal sinus");
    check("attestation checkbox is unchecked before attestation", !(await page.locator("#redaction-confirm").isChecked()));
    const triageBtn = page.getByRole("button", { name: /Run quality-gated triage/ });
    const disabledBefore = await triageBtn.isDisabled();
    await page.locator("#redaction-confirm").check();
    const enabledAfter = await triageBtn.isEnabled();
    check("triage button unlocks only after attestation", disabledBefore && enabledAfter);
    await page.screenshot({ path: path.join(artifactDir, "02-capture-redacted.png"), fullPage: true });
  }

  console.log("\n[3] Quality-gated triage upload (Normal sinus) → review workspace");
  let normalCaseId = "";
  {
    await page.getByRole("button", { name: /Run quality-gated triage/ }).click();
    await page.waitForURL(/\/cases\/[0-9a-f-]{36}$/, { timeout: 45_000 });
    normalCaseId = page.url().split("/").pop();
    check("upload navigates to the new case workspace", /^[0-9a-f-]{36}$/.test(normalCaseId));

    await page.getByText("Capture quality audit").waitFor({ timeout: 15_000 });
    const qualitySection = page.getByRole("region", { name: "Capture quality audit" });
    const qualityText = await qualitySection.innerText();
    check("normal strip passes quality audit", /All image checks passed/.test(qualityText), qualityText.slice(0, 120));

    const tierVisible = await page.getByText("Routine Review", { exact: true }).first().isVisible();
    check("triage tier shows Routine Review", tierVisible);

    const ecg = page.locator('img[alt^="Redacted 12-lead ECG"]');
    check("redacted ECG image renders from encrypted storage", await imageLoaded(ecg));
    await page.screenshot({ path: path.join(artifactDir, "03-review-normal.png"), fullPage: true });

    const intervalCount = await confirmAllIntervals(page);
    check("seven interval decisions rendered and confirmed", intervalCount === 7, `groups=${intervalCount}`);
    await page.getByRole("button", { name: "Confirm AI tier" }).click();
    await signOff(page, "Browser E2E: normal sinus rhythm confirmed against source ECG.");
    check("sign-off locks the case and unlocks handoff", await page.getByRole("button", { name: /Download consult PDF/ }).isVisible());
    check("locked banner confirms edits are locked", await page.getByText("Edits are locked").first().isVisible());
  }

  console.log("\n[4] Consult PDF download");
  {
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 30_000 }),
      page.getByRole("button", { name: /Download consult PDF/ }).click(),
    ]);
    const pdfPath = path.join(artifactDir, "consult-normal.pdf");
    await download.saveAs(pdfPath);
    const bytes = await readFile(pdfPath);
    check(
      "PDF downloads with suggested filename and %PDF header",
      download.suggestedFilename().toLowerCase().endsWith(".pdf") && bytes.subarray(0, 5).toString("latin1") === "%PDF-",
      `${download.suggestedFilename()} ${bytes.length} bytes`,
    );
    check("PDF is non-trivial in size", bytes.length > 20_000, `${bytes.length} bytes`);
  }

  console.log("\n[5] Expiring handoff link — active, public view, revoke, 410");
  {
    await page.getByRole("button", { name: "Create link", exact: true }).click();
    const linkInput = page.locator('[aria-label="New handoff link"]');
    await linkInput.waitFor({ timeout: 15_000 });
    const linkUrl = await linkInput.inputValue();
    const token = new URL(linkUrl).pathname.split("/").pop();
    check("handoff link generated with token", linkUrl.startsWith(`${BASE}/handoff/`) && token.length >= 40, linkUrl);

    publicContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const publicPage = await publicContext.newPage();
    attachDiagnostics(publicPage, "public", diagnostics);
    publicPage.setDefaultTimeout(20_000);

    const response = await publicPage.goto(linkUrl, { waitUntil: "networkidle" });
    const html = await publicPage.content();
    check("public handoff page returns 200", response?.status() === 200, `status=${response?.status()}`);
    check("public page is a read-only consult view", /Read-only consult handoff/.test(html) && /Routine Review/.test(html));
    check("public page has no clinician navigation", !/Dashboard/.test(await publicPage.locator("nav").allInnerTexts().catch(() => [""])));
    const publicImg = publicPage.locator("img").first();
    const publicImgOk = await imageLoaded(publicImg);
    const dims = publicImgOk ? await publicImg.evaluate((el) => ({ w: el.naturalWidth, h: el.naturalHeight })) : null;
    check("public handoff image renders (no auth required)", publicImgOk && dims && dims.w > 0, JSON.stringify(dims));
    await publicPage.screenshot({ path: path.join(artifactDir, "04-handoff-public-mobile.png"), fullPage: true });

    const imgPath = `${linkUrl}/image`;
    const rawImage = await publicContext.request.get(imgPath);
    const rawBytes = await rawImage.body();
    check(
      "public image endpoint returns image bytes",
      rawImage.status() === 200 && /^image\/(png|webp)$/.test(rawImage.headers()["content-type"] || "") && rawBytes.length > 1000,
      `status=${rawImage.status()} len=${rawBytes.length}`,
    );

    await page.getByRole("button", { name: "Revoke link" }).click();
    await page.getByText(/Revoked \d/).first().waitFor({ timeout: 15_000 });
    check("revoking link updates the list status in UI", true);

    const revokedRes = await publicPage.goto(linkUrl, { waitUntil: "domcontentloaded" });
    const revokedText = await publicPage.locator("body").innerText();
    check(
      "revoked link page returns 410 and hides all case content",
      revokedRes?.status() === 410 && /expired or been revoked/.test(revokedText) && !/Routine Review/.test(revokedText),
      `status=${revokedRes?.status()}`,
    );
    const revokedImg = await publicContext.request.get(imgPath);
    const revokedImgText = await revokedImg.text();
    check(
      "revoked image endpoint returns 410 text/plain with zero image bytes",
      revokedImg.status() === 410 &&
        /^text\/plain/.test(revokedImg.headers()["content-type"] || "") &&
        revokedImgText.length < 100 &&
        !revokedImgText.includes("\x89PNG") &&
        !revokedImgText.includes("RIFF"),
      `status=${revokedImg.status()} type=${revokedImg.headers()["content-type"]} len=${revokedImgText.length}`,
    );

    const unknown = await publicContext.request.get(`${BASE}/handoff/${"A".repeat(43)}`);
    check("unknown token returns 404", unknown.status() === 404, `status=${unknown.status()}`);
    const unknownImg = await publicContext.request.get(`${BASE}/handoff/${"A".repeat(43)}/image`);
    const unknownBody = await unknownImg.body();
    check(
      "unknown token image returns 404 text/plain with zero image bytes",
      unknownImg.status() === 404 && /^text\/plain/.test(unknownImg.headers()["content-type"] || "") && unknownBody.length < 100,
      `status=${unknownImg.status()} len=${unknownBody.length}`,
    );
    await publicContext.close();
    publicContext = null;

    await page.goto(`${BASE}/cases/${normalCaseId}`, { waitUntil: "networkidle" });
    await page.locator('[data-testid="case-activity"]').waitFor({ timeout: 15_000 });
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="case-activity-row"]').length >= 5,
      undefined,
      { timeout: 15_000 },
    );
    const activityTypes = await page
      .locator('[data-testid="case-activity-row"]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-event-type")));
    check(
      "case activity lists capture, sign-off, and handoff events",
      ["case_created", "case_signed_off", "pdf_exported", "handoff_created", "handoff_viewed", "handoff_revoked"].every(
        (type) => activityTypes.includes(type),
      ),
      activityTypes.join(","),
    );
    const viewedRow = page.locator('[data-testid="case-activity-row"][data-event-type="handoff_viewed"]').first();
    check(
      "case activity attributes public handoff access",
      /Public handoff/.test(await viewedRow.innerText()),
    );
    await page.screenshot({ path: path.join(artifactDir, "04b-case-activity.png"), fullPage: true });
  }

  console.log("\n[6] Clinician override flow in UI (AF irregular: adjust + dismiss flag + tier override)");
  let afCaseId = "";
  {
    await page.goto(`${BASE}/capture`, { waitUntil: "networkidle" });
    afCaseId = await uploadSample(page, "AF irregular");
    await page.getByText("Capture quality audit").waitFor({ timeout: 15_000 });
    check("AF case shows Prompt Review tier", await page.getByText("Prompt Review", { exact: true }).first().isVisible());

    const intervalCount = await confirmAllIntervals(page);
    check("AF case shows interval decisions", intervalCount === 7, `groups=${intervalCount}`);

    const hrGroup = page.getByRole("group", { name: "Heart rate decision" });
    await hrGroup.getByRole("button", { name: "Adjust", exact: true }).click();
    await page.locator("#interval-hr_bpm").fill("96");
    await page.locator("#interval-reason-hr_bpm").fill("Manual count over 10 s lead II in browser review.");

    const dismissButtons = page.getByRole("button", { name: "Dismiss flag" });
    const flagCount = await dismissButtons.count();
    check("AF case raises at least one triage flag", flagCount >= 1, `flags=${flagCount}`);
    await dismissButtons.first().click();
    await page.locator('textarea[id^="flag-reason-"]').first().fill("Artifact on repeat strip; confirmed sinus beats on manual review.");

    await page.getByRole("button", { name: "Override tier" }).click();
    await page.locator("#tier-override").selectOption("urgent_escalation");
    await page.locator("#tier-reason").fill("Haemodynamic instability noted at bedside — escalate immediately.");

    // The only remaining client-side blocker should be the attestation checkbox.
    await page.locator("#clinician-attestation").check();
    const issuesVisible = await page.getByText("Before you can sign off").isVisible().catch(() => false);
    check("no blocking client validation issues after completing overrides", !issuesVisible);
    await signOff(page, "Browser E2E: AF with rate adjusted and urgent escalation.");
    const lockedText = await page.locator("body").innerText();
    check("locked case shows overridden tier and verified HR", /Overridden from Prompt Review/.test(lockedText) && /\b96\b/.test(lockedText));
    await page.screenshot({ path: path.join(artifactDir, "05-review-af-signed-off.png"), fullPage: true });
  }

  console.log("\n[7] Download PDF and handoff for the overridden case");
  {
    await page.getByRole("button", { name: "Create link", exact: true }).click();
    const linkInput = page.locator('[aria-label="New handoff link"]');
    await linkInput.waitFor({ timeout: 15_000 });
    const linkUrl = await linkInput.inputValue();

    publicContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const publicPage = await publicContext.newPage();
    attachDiagnostics(publicPage, "public-af", diagnostics);
    const res = await publicPage.goto(linkUrl, { waitUntil: "networkidle" });
    const text = await publicPage.locator("body").innerText();
    check(
      "public handoff reflects clinician-overridden tier and adjusted HR",
      res?.status() === 200 && /Urgent Escalation/.test(text) && /96\s*bpm/.test(text),
      `status=${res?.status()}`,
    );
    check("dismissed flag is not presented as confirmed on handoff", !/Confirmed by clinician/i.test(text) || /Dismissed by clinician/i.test(text));
    await publicContext.close();
    publicContext = null;
  }

  console.log("\n[8] Quality-failed strip cannot show Routine Review (browser path)");
  {
    await page.goto(`${BASE}/capture`, { waitUntil: "networkidle" });
    const failCaseId = await uploadSample(page, "Clipped artifact");
    await page.getByText("Capture quality audit").waitFor({ timeout: 15_000 });
    const bodyText = await page.locator("body").innerText();
    check("quality-failed case recommends recapture", /Recapture recommended/.test(bodyText));
    check("quality-failed case is Unclassified, never Routine Review", /Unclassified/.test(bodyText) && !/Routine Review/.test(bodyText));
    check("measurements are withheld on quality failure", /Automated measurements withheld|no automated intervals were reported/i.test(bodyText));
    await page.screenshot({ path: path.join(artifactDir, "06-quality-failed.png"), fullPage: true });
    void failCaseId;
  }

  console.log("\n[9] Signed-off case reload stays locked; dashboard lists cases");
  {
    await page.goto(`${BASE}/cases/${normalCaseId}`, { waitUntil: "networkidle" });
    const bodyText = await page.locator("body").innerText();
    check("reloaded signed-off case remains locked", /Edits are locked/.test(bodyText) && !/Sign off & lock case/.test(bodyText));
    await page.goto(`${BASE}/cases`, { waitUntil: "networkidle" });
    const casesText = await page.locator("body").innerText();
    const shortId = `CB-${normalCaseId.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
    check(
      "cases explorer lists the browser-uploaded cases",
      casesText.toUpperCase().includes(shortId) && /Routine Review/i.test(casesText),
      `looking for ${shortId}`,
    );
    await page.screenshot({ path: path.join(artifactDir, "07-cases.png"), fullPage: true });
  }

  const pageErrors = diagnostics.filter((line) => line.includes("pageerror"));
  const consoleErrors = diagnostics.filter((line) => line.includes("console.error"));
  check("no uncaught browser page errors", pageErrors.length === 0, pageErrors.join(" | "));
  check("no browser console errors", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
  if (diagnostics.length) {
    await writeFile(path.join(artifactDir, "diagnostics.log"), diagnostics.join("\n"), "utf8");
  }
} catch (error) {
  failures.push(`unexpected error: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  console.error(error);
  try {
    const pages = clinicianContext?.pages() ?? [];
    if (pages[0]) {
      await mkdir(artifactDir, { recursive: true });
      await pages[0].screenshot({ path: path.join(artifactDir, "failure.png"), fullPage: true }).catch(() => {});
      await writeFile(path.join(artifactDir, "failure.html"), await pages[0].content(), "utf8").catch(() => {});
    }
  } catch {
    // best-effort artifact capture only
  }
} finally {
  await publicContext?.close().catch(() => {});
  await clinicianContext?.close().catch(() => {});
  await browser.close().catch(() => {});
}

full: {
  console.log(`\n=== Browser smoke summary: ${passed} passed, ${failures.length} failed ===`);
  if (diagnostics.length) {
    console.log("Browser diagnostics:");
    for (const line of diagnostics) console.log(`  - ${line}`);
  }
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
  }
}
