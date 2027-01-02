// Real-browser smoke test for TOTP enrollment, challenge login, replay protection,
// recovery codes, regeneration, disable, and Postgres-backed auth rate limits.
//
// Prerequisites: web + database running (same stack as browser-smoke.mjs). Creates a
// temporary clinician directly in Postgres, drives the UI, then removes the user.
// Audit events are append-only and intentionally remain (de-identified, no email).
//
//   npm --prefix apps/web run test:mfa
//
// Uses installed Chrome by default; set PLAYWRIGHT_CHANNEL=bundled in CI.

import { createHash, createHmac, randomBytes, scryptSync } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(webRoot, "..", "..");

let dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  try {
    const envText = readFileSync(path.join(repoRoot, ".env"), "utf8");
    dbUrl = envText.match(/^DATABASE_URL=(.+)$/m)?.[1]?.trim();
  } catch {
    // fall through to the explicit error below
  }
}
if (!dbUrl) throw new Error("DATABASE_URL must be configured (env or root .env).");

const BASE = process.env.BROWSER_TEST_BASE_URL || "http://localhost:3000";
const browserChannel = process.env.PLAYWRIGHT_CHANNEL || "chrome";
const email = `mfa-e2e-${Date.now()}@cardiobridge.local`;
const adminEmail = `audit-admin-e2e-${Date.now()}@cardiobridge.local`;
const adminPassword = "mfa-live-pass-123";
let password = "mfa-live-pass-123";
const newPassword = "mfa-live-pass-456";
const salt = randomBytes(16).toString("hex");
const passwordHash = `scrypt$${salt}$${scryptSync(password, salt, 64).toString("hex")}`;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Decode(input) {
  const cleaned = input.toUpperCase().replace(/[\s=-]/g, "");
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const ch of cleaned) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error(`bad base32 ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
      value &= bits === 0 ? 0 : (1 << bits) - 1;
    }
  }
  return Buffer.from(bytes);
}
function totpForStep(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    (digest[offset + 1] << 16) |
    (digest[offset + 2] << 8) |
    digest[offset + 3];
  return String(binary % 1_000_000).padStart(6, "0");
}
const stepNow = () => Math.floor(Date.now() / 1000 / 30);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForFreshStep(lastUsedStep) {
  // Wait until we are in a new step and safely away from the boundary.
  for (;;) {
    const step = stepNow();
    const msIntoStep = Date.now() % 30_000;
    if (step > lastUsedStep && msIntoStep < 4000) return step;
    await sleep(500);
  }
}
async function waitForStableStep() {
  for (;;) {
    const msIntoStep = Date.now() % 30_000;
    if (msIntoStep > 1000 && msIntoStep < 4000) return stepNow();
    await sleep(300);
  }
}

function cookieFrom(response) {
  const values =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie")].filter(Boolean);
  return values.map((value) => value.split(";")[0]).join("; ");
}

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

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
const inserted = await client.query(
  `insert into users (email, password_hash, full_name, role, facility_code, verified_at)
   values ($1, $2, 'MFA Test Clinician', 'junior_doctor', 'PHC-LAG-001', now())
   returning id`,
  [email, passwordHash],
);
const userId = inserted.rows[0].id;
const insertedAdmin = await client.query(
  `insert into users (email, password_hash, full_name, role, facility_code, verified_at)
   values ($1, $2, 'Audit Test Admin', 'admin', 'PHC-LAG-001', now())
   returning id`,
  [adminEmail, passwordHash],
);
const adminUserId = insertedAdmin.rows[0].id;

const browser = await chromium.launch({
  ...(browserChannel === "bundled" ? {} : { channel: browserChannel }),
  headless: true,
});
const diagnostics = [];
const rateLimitKeys = [];

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => diagnostics.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (/Failed to load resource: the server responded with a status of (401|429)/.test(text)) return;
    diagnostics.push(`console.error: ${text}`);
  });

  async function loginCredentials() {
    await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
    await page.locator("#email").fill(email);
    await page.locator("#password").fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  }
  async function logout() {
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await page.waitForURL(`${BASE}/login`, { timeout: 15_000 });
  }
  async function gotoDashboardViaPassword() {
    await loginCredentials();
    await page.waitForURL(`${BASE}/`, { timeout: 15_000 });
  }
  async function submitMfaCode(code) {
    await page.locator("#mfa-code").fill(code);
    await page.getByRole("button", { name: /Verify & sign in/ }).click();
  }

  console.log("\n[1] Enroll MFA via Security page");
  await gotoDashboardViaPassword();
  await page.goto(`${BASE}/security`, { waitUntil: "networkidle" });
  await page.getByText("Not enabled on this account.").waitFor();
  check("security page shows MFA off", true);
  await page.locator("#mfa-setup-password").fill(password);
  await page.getByRole("button", { name: "Start setup", exact: true }).click();
  const secretEl = page.getByTestId("mfa-secret");
  await secretEl.waitFor();
  const secret = (await secretEl.textContent()).replace(/\s+/g, "");
  check("setup renders a base32 secret", /^[A-Z2-7]{32}$/.test(secret), `secret=${secret}`);
  const enableStep = await waitForStableStep();
  const enableCode = totpForStep(secret, enableStep);
  await page.locator("#mfa-enable-code").fill(enableCode);
  await page.getByRole("button", { name: /Verify & enable/ }).click();
  const recoveryHeading = page.getByRole("heading", { name: "Save your recovery codes now" });
  await recoveryHeading.waitFor();
  const list = page.locator('section[aria-labelledby="recovery-codes-heading"] li');
  const codesA = await list.allTextContents();
  check("enable shows 10 recovery codes", codesA.length === 10, `count=${codesA.length}`);
  await page.getByRole("button", { name: "I've saved these codes" }).click();
  await page.getByText(/10 recovery codes remaining/).waitFor();
  check("status shows MFA enabled with 10 codes", true);

  console.log("\n[2] Logout, login with TOTP, replay protection, recovery code");
  await logout();
  const loginStep = await waitForFreshStep(enableStep);
  const loginCode = totpForStep(secret, loginStep);
  await loginCredentials();
  await page.getByRole("heading", { name: "Confirm it's you" }).waitFor();
  check("password login pauses for MFA challenge", page.url().endsWith("/login"));
  await submitMfaCode("000000" === loginCode ? "111111" : "000000");
  await page.getByText("Incorrect verification code.").waitFor();
  check("wrong MFA code is rejected", true);
  await submitMfaCode(loginCode);
  await page.waitForURL(`${BASE}/`, { timeout: 15_000 });
  check("valid TOTP code completes login", true);

  await logout();
  await loginCredentials();
  await page.getByRole("heading", { name: "Confirm it's you" }).waitFor();
  await submitMfaCode(loginCode);
  await page.getByText(/already used/).waitFor();
  check("replayed TOTP code is rejected", true);
  await submitMfaCode(codesA[0]);
  await page.waitForURL(`${BASE}/`, { timeout: 15_000 });
  check("recovery code completes login", true);

  console.log("\n[3] Regenerate recovery codes, recovery login, disable");
  await page.goto(`${BASE}/security`, { waitUntil: "networkidle" });
  await page.getByText(/9 recovery codes remaining/).waitFor();
  check("recovery code count decremented", true);
  await page.getByRole("button", { name: "Regenerate recovery codes" }).click();
  await page.locator("#mfa-action-password").fill(password);
  await page.locator("#mfa-action-code").fill(codesA[1]);
  await page.getByRole("button", { name: "Regenerate codes", exact: true }).click();
  await recoveryHeading.waitFor();
  const codesB = await page.locator('section[aria-labelledby="recovery-codes-heading"] li').allTextContents();
  check("regenerated 10 new recovery codes", codesB.length === 10, `count=${codesB.length}`);
  check("new codes differ from old set", codesB.every((c) => !codesA.includes(c)));
  await page.getByRole("button", { name: "I've saved these codes" }).click();
  await page.getByText(/10 recovery codes remaining/).waitFor();

  await logout();
  await loginCredentials();
  await page.getByRole("heading", { name: "Confirm it's you" }).waitFor();
  await submitMfaCode(codesB[0]);
  await page.waitForURL(`${BASE}/`, { timeout: 15_000 });
  check("new recovery code completes login", true);

  await page.goto(`${BASE}/security`, { waitUntil: "networkidle" });
  await page.getByText(/9 recovery codes remaining/).waitFor();
  await page.getByRole("button", { name: "Disable two-factor" }).click();
  await page.locator("#mfa-action-password").fill(password);
  await page.locator("#mfa-action-code").fill(codesB[1]);
  await page.getByRole("button", { name: "Disable two-factor", exact: true }).click();
  await page.getByText(/has been disabled/).waitFor();
  await page.getByText("Not enabled on this account.").waitFor();
  check("MFA can be disabled with password + code", true);

  await logout();
  await loginCredentials();
  await page.waitForURL(`${BASE}/`, { timeout: 15_000 });
  const mfaHeadingVisible = await page.getByRole("heading", { name: "Confirm it's you" }).isVisible().catch(() => false);
  check("password-only login works after disabling MFA", !mfaHeadingVisible);

  console.log("\n[4] Self-service password change");
  const otherLogin = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const otherCookie = cookieFrom(otherLogin);
  check(
    "second session signs in before password change",
    otherLogin.status === 200 && otherCookie.includes("cb_session="),
    `status=${otherLogin.status}`,
  );
  const thirdLogin = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const thirdCookie = cookieFrom(thirdLogin);
  check(
    "third session signs in before session management",
    thirdLogin.status === 200 && thirdCookie.includes("cb_session="),
    `status=${thirdLogin.status}`,
  );

  await page.goto(`${BASE}/security`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Password", exact: true }).waitFor();
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="session-row"]').length === 3,
  );
  check(
    "Security lists active sessions",
    (await page.locator('[data-testid="session-row"]').count()) === 3,
  );
  check(
    "Security flags exactly one current session",
    (await page.locator('[data-testid="session-row"][data-current="true"]').count()) === 1,
  );

  await page
    .locator('[data-testid="session-row"][data-current="false"]')
    .first()
    .getByRole("button", { name: "Sign out", exact: true })
    .click();
  await page.getByText("Session signed out.", { exact: true }).waitFor();
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="session-row"]').length === 2,
  );
  const otherAfterSingle = await fetch(`${BASE}/api/me`, { headers: { cookie: otherCookie } });
  const thirdAfterSingle = await fetch(`${BASE}/api/me`, { headers: { cookie: thirdCookie } });
  const statusesAfterSingle = [otherAfterSingle.status, thirdAfterSingle.status].sort().join(",");
  check(
    "signing out one session revokes exactly that session",
    statusesAfterSingle === "200,401",
    `statuses=${statusesAfterSingle}`,
  );
  const remainingOtherCookie = otherAfterSingle.status === 200 ? otherCookie : thirdCookie;
  const revokedOtherCookie = otherAfterSingle.status === 401 ? otherCookie : thirdCookie;
  await page.locator("#password-current").fill(password);
  await page.locator("#password-new").fill(newPassword);
  await page.locator("#password-confirm").fill("mismatch-password-123");
  await page.getByRole("button", { name: "Update password", exact: true }).click();
  await page.getByText("New password and confirmation do not match.").waitFor();
  check("password form rejects mismatched confirmation", true);

  await page.locator("#password-confirm").fill(newPassword);
  await page.locator("#password-current").fill("wrong-current-123");
  await page.getByRole("button", { name: "Update password", exact: true }).click();
  await page.getByText("Current password is incorrect.").waitFor();
  check("wrong current password is rejected", true);

  await page.locator("#password-current").fill(password);
  await page.getByRole("button", { name: "Update password", exact: true }).click();
  await page.getByText(/Password updated\. 1 other session signed out\./).waitFor();
  check("password can be changed from Security", true);
  password = newPassword;

  const otherMe = await fetch(`${BASE}/api/me`, { headers: { cookie: remainingOtherCookie } });
  const revokedMe = await fetch(`${BASE}/api/me`, { headers: { cookie: revokedOtherCookie } });
  check(
    "other sessions are revoked after password change",
    otherMe.status === 401 && revokedMe.status === 401,
    `statuses=${otherMe.status},${revokedMe.status}`,
  );
  const sessionCount = await client.query(
    "select count(*)::int as count from sessions where user_id = $1",
    [userId],
  );
  check(
    "current session stays signed in after password change",
    Number(sessionCount.rows[0]?.count) === 1,
    JSON.stringify(sessionCount.rows[0]),
  );

  const oldPasswordLogin = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "mfa-live-pass-123" }),
  });
  check("old password no longer signs in", oldPasswordLogin.status === 401, `status=${oldPasswordLogin.status}`);

  await logout();
  await loginCredentials();
  await page.waitForURL(`${BASE}/`, { timeout: 15_000 });
  check("new password signs in through the UI", true);

  const extraLogin = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const extraCookie = cookieFrom(extraLogin);
  await page.goto(`${BASE}/security`, { waitUntil: "networkidle" });
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="session-row"]').length === 2,
  );
  await page.getByRole("button", { name: "Sign out other sessions", exact: true }).click();
  await page.getByText("Signed out 1 other session.", { exact: true }).waitFor();
  const extraMe = await fetch(`${BASE}/api/me`, { headers: { cookie: extraCookie } });
  check("sign out other sessions revokes the other session", extraMe.status === 401, `status=${extraMe.status}`);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="session-row"]').length === 1,
  );
  check(
    "current session remains signed in after signing out other sessions",
    page.url().endsWith("/security") &&
      (await page.getByRole("heading", { name: "Security", exact: true }).isVisible()),
  );

  const audit = await client.query(
    "select distinct event_type from audit_logs where actor_id = $1 order by event_type",
    [userId],
  );
  const events = new Set(audit.rows.map((r) => r.event_type));
  for (const expected of [
    "mfa_setup_started",
    "mfa_enabled",
    "mfa_challenge_issued",
    "mfa_failed",
    "mfa_verified",
    "clinician_login",
    "mfa_backup_codes_regenerated",
    "mfa_disabled",
    "password_change_failed",
    "password_changed",
    "session_revoked",
    "sessions_revoked",
  ]) {
    check(`audit event recorded: ${expected}`, events.has(expected));
  }
  const leftover = await client.query(
    `select (select count(*) from user_mfa where user_id = $1) as mfa,
            (select count(*) from mfa_backup_codes where user_id = $1) as codes,
            (select count(*) from mfa_challenges where user_id = $1) as challenges`,
    [userId],
  );
  const counts = leftover.rows[0];
  check(
    "MFA rows removed after disable",
    Number(counts.mfa) === 0 && Number(counts.codes) === 0 && Number(counts.challenges) === 0,
    JSON.stringify(counts),
  );
  check("no unexpected browser errors", diagnostics.length === 0, diagnostics.join(" | "));

  console.log("\n[5] Admin audit trail");
  {
    const nonAdminLogin = await fetch(`${BASE}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: newPassword }),
    });
    const nonAdminCookie = cookieFrom(nonAdminLogin);
    const forbidden = await fetch(`${BASE}/api/admin/audit`, {
      headers: { cookie: nonAdminCookie },
    });
    check("non-admin receives 403 from admin audit API", forbidden.status === 403, `status=${forbidden.status}`);
    const forbiddenExport = await fetch(`${BASE}/api/admin/audit/export`, {
      headers: { cookie: nonAdminCookie },
    });
    check(
      "non-admin receives 403 from admin audit export API",
      forbiddenExport.status === 403,
      `status=${forbiddenExport.status}`,
    );

    await logout();
    await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
    await page.locator("#email").fill(adminEmail);
    await page.locator("#password").fill(adminPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(`${BASE}/`, { timeout: 15_000 });
    await page.goto(`${BASE}/admin/audit`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Audit trail", exact: true }).waitFor();
    check(
      "admin sidebar exposes Audit trail",
      await page.getByRole("link", { name: "Audit trail", exact: true }).isVisible(),
    );
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="audit-row"]').length > 0,
    );
    const allRows = await page.locator('[data-testid="audit-row"]').count();
    check("audit trail lists facility events", allRows > 0, `rows=${allRows}`);

    await page.locator("#audit-event-filter").selectOption("password_changed");
    await page.waitForFunction(() => {
      const rows = Array.from(document.querySelectorAll('[data-testid="audit-row"]'));
      return (
        rows.length > 0 &&
        rows.every((row) => row.getAttribute("data-event-type") === "password_changed")
      );
    });
    const filteredRows = await page.locator('[data-testid="audit-row"]').count();
    check("audit event filter narrows the trail", filteredRows > 0, `rows=${filteredRows}`);

    const firstAudit = page.locator('[data-testid="audit-row"]').first();
    await firstAudit.locator("summary").click();
    const detailText = await firstAudit.locator("dl").innerText();
    check(
      "audit event metadata is visible in details",
      detailText.includes("sessions_revoked"),
      detailText,
    );

    const [exportDownload] = await Promise.all([
      page.waitForEvent("download", { timeout: 15_000 }),
      page.getByRole("button", { name: "Export CSV", exact: true }).click(),
    ]);
    const exportFilename = exportDownload.suggestedFilename();
    const exportPath = await exportDownload.path();
    const exportCsv = exportPath ? readFileSync(exportPath, "utf8") : "";
    check(
      "audit export button downloads filtered CSV",
      /^cardiobridge-audit-PHC-LAG-001-\d{14}\.csv$/.test(exportFilename) &&
        exportCsv.startsWith('"id","created_at","event_type"') &&
        exportCsv.includes('"password_changed"'),
      `filename=${exportFilename} len=${exportCsv.length}`,
    );
    await page.getByText(/Exported \d+ event/).waitFor({ timeout: 10_000 });
    const exportAudit = await client.query(
      "select metadata from audit_logs where actor_id = $1 and event_type = 'audit_exported' order by id desc limit 1",
      [adminUserId],
    );
    check(
      "audit export records an audit_exported event",
      exportAudit.rows.length === 1 &&
        exportAudit.rows[0].metadata.event_type === "password_changed" &&
        Number(exportAudit.rows[0].metadata.row_count) > 0 &&
        exportAudit.rows[0].metadata.truncated === false,
      JSON.stringify(exportAudit.rows[0]?.metadata ?? null),
    );
    check("no unexpected browser errors after audit view", diagnostics.length === 0, diagnostics.join(" | "));
  }

  console.log("\n[6] Shared Postgres rate-limit buckets");
  const suffix = `${Date.now()}-${randomBytes(3).toString("hex")}`;
  const rlEmail = `ratelimit-${suffix}@cardiobridge.local`;
  const rlIp = `203.0.113.${randomBytes(1)[0] || 1}`;
  const rlAccountKey = `login:account:${createHash("sha256").update(rlEmail).digest("hex")}`;
  const rlIpKey = `login:ip:${rlIp}`;
  rateLimitKeys.push(rlAccountKey, rlIpKey);
  const auditSince = new Date(Date.now() - 1_000);
  async function apiLogin(targetEmail, targetIp, targetPassword) {
    return fetch(`${BASE}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": targetIp },
      body: JSON.stringify({ email: targetEmail, password: targetPassword }),
    });
  }

  const failedStatuses = [];
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const response = await apiLogin(rlEmail, rlIp, "wrong-password");
    failedStatuses.push(response.status);
  }
  check(
    "eight wrong credentials return 401",
    failedStatuses.every((status) => status === 401),
    JSON.stringify(failedStatuses),
  );
  const blocked = await apiLogin(rlEmail, rlIp, "wrong-password");
  const retryAfter = Number(blocked.headers.get("retry-after"));
  check(
    "ninth attempt returns 429 with Retry-After",
    blocked.status === 429 && retryAfter > 0,
    `status=${blocked.status} retryAfter=${blocked.headers.get("retry-after")}`,
  );
  const stored = await client.query(
    "select key, failure_count from rate_limit_buckets where key = any($1::text[])",
    [[rlAccountKey, rlIpKey]],
  );
  const countsByKey = new Map(stored.rows.map((row) => [row.key, Number(row.failure_count)]));
  check(
    "account bucket persists 8 failures in Postgres",
    countsByKey.get(rlAccountKey) === 8,
    JSON.stringify(countsByKey),
  );
  check(
    "IP bucket persists 8 failures in Postgres",
    countsByKey.get(rlIpKey) === 8,
    JSON.stringify(countsByKey),
  );
  const limitedAudit = await client.query(
    `select count(*)::int as count
       from audit_logs
      where event_type = 'login_rate_limited'
        and metadata->>'scope' = 'account'
        and created_at >= $1`,
    [auditSince],
  );
  check(
    "login_rate_limited audit recorded",
    Number(limitedAudit.rows[0].count) > 0,
    JSON.stringify(limitedAudit.rows[0]),
  );

  const concurrentEmail = `ratelimit-concurrent-${suffix}@cardiobridge.local`;
  const concurrentIp = `198.51.100.${randomBytes(1)[0] || 1}`;
  const concurrentAccountKey = `login:account:${createHash("sha256").update(concurrentEmail).digest("hex")}`;
  const concurrentIpKey = `login:ip:${concurrentIp}`;
  rateLimitKeys.push(concurrentAccountKey, concurrentIpKey);
  const concurrentResponses = await Promise.all(
    Array.from({ length: 4 }, () => apiLogin(concurrentEmail, concurrentIp, "wrong-password")),
  );
  await Promise.all(concurrentResponses.map((response) => response.arrayBuffer()));
  const concurrentRow = await client.query(
    "select failure_count from rate_limit_buckets where key = $1",
    [concurrentAccountKey],
  );
  check(
    "concurrent failures increment atomically",
    concurrentResponses.every((response) => response.status === 401) &&
      Number(concurrentRow.rows[0]?.failure_count) === 4,
    `statuses=${JSON.stringify(concurrentResponses.map((r) => r.status))} count=${concurrentRow.rows[0]?.failure_count}`,
  );
} finally {
  await browser.close().catch(() => undefined);
  if (rateLimitKeys.length > 0) {
    await client
      .query("delete from rate_limit_buckets where key = any($1::text[])", [rateLimitKeys])
      .catch(() => undefined);
  }
  await client.query("delete from users where id = any($1::uuid[])", [[userId, adminUserId]]).catch(() => undefined);
  await client.end().catch(() => undefined);
}

console.log(`\n=== MFA smoke summary: ${passed} passed, ${failures.length} failed ===`);
if (failures.length > 0) {
  process.exitCode = 1;
}
