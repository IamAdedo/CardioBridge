import { randomBytes, scryptSync } from "node:crypto";
import pg from "pg";
import "./load-env.mjs";

const connectionString = process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL_DIRECT or DATABASE_URL must be configured (see .env.example).");
  process.exit(1);
}

function sslConfig(url) {
  if (process.env.DATABASE_SSL === "false") return false;
  if (process.env.DATABASE_SSL === "true") return { rejectUnauthorized: false };
  if (/[?&]sslmode=require/.test(url) || url.includes("neon.tech")) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

const ALLOWED_ROLES = [
  "junior_doctor",
  "ecg_technologist",
  "nurse",
  "consultant_cardiologist",
  "admin",
];
const MIN_PASSWORD_LENGTH = 12;

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

function usage() {
  console.log(`Usage:
  node scripts/manage-clinician.mjs list
  node scripts/manage-clinician.mjs create --email <email> --name <name> --role <role> --facility <code> [--password-env NAME]
  node scripts/manage-clinician.mjs set-password --email <email> [--password-env NAME]
  node scripts/manage-clinician.mjs disable --email <email>
  node scripts/manage-clinician.mjs reset-mfa --email <email>

Passwords are never accepted as command-line arguments. Provide them via the
CLINICIAN_PASSWORD environment variable or piped stdin:
  printf '%s' "$NEW_PASSWORD" | node scripts/manage-clinician.mjs set-password --email clinician@example.org
  CLINICIAN_PASSWORD=... node scripts/manage-clinician.mjs create --email ... --name ... --role ... --facility ...
Minimum password length: ${MIN_PASSWORD_LENGTH} characters.`);
}

function parseArgs(argv) {
  const command = argv[0];
  const flags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`);
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for --${key}`);
    flags[key] = value;
    i += 1;
  }
  return { command, flags };
}

function requiredFlag(flags, name) {
  const value = (flags[name] ?? "").trim();
  if (!value) throw new Error(`--${name} is required.`);
  return value;
}

function validateEmail(email) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("--email must be a valid email address.");
  }
}

async function readPassword(flags) {
  const envName = (flags["password-env"] ?? "CLINICIAN_PASSWORD").trim();
  if (process.env[envName] !== undefined && process.env[envName] !== "") {
    return process.env[envName];
  }
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const value = Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
    if (value) return value;
  }
  throw new Error(
    `No password provided. Set ${envName} or pipe the password on stdin. Passwords are not accepted as CLI arguments.`,
  );
}

function validatePassword(password) {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
}

const { command, flags } = parseArgs(process.argv.slice(2));
if (!command || command === "--help" || command === "-h" || command === "help") {
  usage();
  process.exit(command ? 0 : 1);
}

const client = new pg.Client({ connectionString, ssl: sslConfig(connectionString) });
await client.connect();
try {
  if (command === "list") {
    const result = await client.query(
      `select u.email, u.full_name, u.role, u.facility_code, u.created_at,
              exists (select 1 from user_mfa m where m.user_id = u.id and m.confirmed_at is not null) as mfa_enabled,
              u.password_hash like 'disabled$%' as disabled
         from users u
        order by u.created_at asc`,
    );
    if (result.rows.length === 0) {
      console.log("No clinicians found.");
    } else {
      for (const row of result.rows) {
        console.log(
          `${row.email} | ${row.full_name} | role=${row.role} | facility=${row.facility_code} | ` +
            `mfa=${row.mfa_enabled ? "enabled" : "off"}${row.disabled ? " | DISABLED" : ""}`,
        );
      }
    }
  } else if (command === "create") {
    const email = requiredFlag(flags, "email").toLowerCase();
    validateEmail(email);
    const name = requiredFlag(flags, "name");
    const role = requiredFlag(flags, "role");
    const facility = requiredFlag(flags, "facility");
    if (!ALLOWED_ROLES.includes(role)) {
      throw new Error(`--role must be one of: ${ALLOWED_ROLES.join(", ")}`);
    }
    const password = await readPassword(flags);
    validatePassword(password);
    let result;
    try {
      result = await client.query(
        `insert into users (email, password_hash, full_name, role, facility_code, verified_at)
         values ($1, $2, $3, $4, $5, now())
         returning id, email, role, facility_code`,
        [email, hashPassword(password), name, role, facility],
      );
    } catch (error) {
      if (error?.code === "23505") {
        throw new Error(`A clinician with email ${email} already exists. Use set-password instead.`);
      }
      throw error;
    }
    const row = result.rows[0];
    console.log(
      `Created clinician ${row.email} (${row.role}, ${row.facility_code}) id=${row.id}.`,
    );
  } else if (command === "set-password") {
    const email = requiredFlag(flags, "email").toLowerCase();
    validateEmail(email);
    const password = await readPassword(flags);
    validatePassword(password);
    const result = await client.query(
      `update users set password_hash = $2 where email = $1 returning id, email`,
      [email, hashPassword(password)],
    );
    if (result.rowCount === 0) throw new Error(`No clinician found with email ${email}.`);
    const sessions = await client.query("delete from sessions where user_id = $1", [
      result.rows[0].id,
    ]);
    const challenges = await client.query("delete from mfa_challenges where user_id = $1", [
      result.rows[0].id,
    ]);
    console.log(
      `Updated password for ${result.rows[0].email}; revoked ${sessions.rowCount ?? 0} session(s) ` +
        `and ${challenges.rowCount ?? 0} MFA challenge(s).`,
    );
  } else if (command === "disable") {
    const email = requiredFlag(flags, "email").toLowerCase();
    validateEmail(email);
    const result = await client.query(
      `update users
          set password_hash = $2
        where email = $1
        returning id, email`,
      [email, `disabled$${randomBytes(16).toString("hex")}`],
    );
    if (result.rowCount === 0) throw new Error(`No clinician found with email ${email}.`);
    const sessions = await client.query("delete from sessions where user_id = $1", [
      result.rows[0].id,
    ]);
    const challenges = await client.query("delete from mfa_challenges where user_id = $1", [
      result.rows[0].id,
    ]);
    console.log(
      `Disabled ${result.rows[0].email}; revoked ${sessions.rowCount ?? 0} session(s) ` +
        `and ${challenges.rowCount ?? 0} MFA challenge(s).`,
    );
  } else if (command === "reset-mfa") {
    const email = requiredFlag(flags, "email").toLowerCase();
    validateEmail(email);
    const user = await client.query("select id, email from users where email = $1", [email]);
    if (user.rowCount === 0) throw new Error(`No clinician found with email ${email}.`);
    const userId = user.rows[0].id;
    await client.query("begin");
    try {
      await client.query("delete from mfa_backup_codes where user_id = $1", [userId]);
      await client.query("delete from mfa_challenges where user_id = $1", [userId]);
      await client.query("delete from user_mfa where user_id = $1", [userId]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
    console.log(`Removed MFA enrollment and challenges for ${user.rows[0].email}.`);
  } else {
    throw new Error(`Unknown command: ${command}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Unknown error.");
  process.exitCode = 1;
} finally {
  await client.end();
}
