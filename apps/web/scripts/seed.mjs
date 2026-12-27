import { randomBytes, scryptSync } from "node:crypto";
import pg from "pg";
import { repoRoot } from "./load-env.mjs";

const connectionString = process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL_DIRECT or DATABASE_URL must be configured (see .env.example).");
  process.exit(1);
}

function sslConfig(url) {
  if (process.env.DATABASE_SSL === "false") return false;
  if (process.env.DATABASE_SSL === "true") return { rejectUnauthorized: false };
  if (/[?&]sslmode=require/.test(url) || url.includes("neon.tech")) return { rejectUnauthorized: false };
  return undefined;
}

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

const email = (process.env.SEED_CLINICIAN_EMAIL || "doctor@cardiobridge.local").trim().toLowerCase();
const password = process.env.SEED_CLINICIAN_PASSWORD || "demo1234";
const fullName = process.env.SEED_CLINICIAN_NAME || "Dr. Ada Okafor";
const role = process.env.SEED_CLINICIAN_ROLE || "junior_doctor";
const facility = process.env.SEED_FACILITY_CODE || "PHC-LAG-001";
const allowedRoles = ["junior_doctor", "ecg_technologist", "nurse", "consultant_cardiologist", "admin"];
if (!allowedRoles.includes(role)) {
  console.error(`SEED_CLINICIAN_ROLE must be one of: ${allowedRoles.join(", ")}`);
  process.exit(1);
}

const client = new pg.Client({ connectionString, ssl: sslConfig(connectionString) });
await client.connect();
try {
  const result = await client.query(
    `insert into users (email, password_hash, full_name, role, facility_code, verified_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (email) do update
       set password_hash = excluded.password_hash,
           full_name = excluded.full_name,
           role = excluded.role,
           facility_code = excluded.facility_code,
           verified_at = now()
     returning id, email, role, facility_code`,
    [email, hashPassword(password), fullName, role, facility],
  );
  const row = result.rows[0];
  console.log(`Seeded clinician ${row.email} (${row.role}, ${row.facility_code}) id=${row.id}`);
  console.log(`Local demo password: ${password}`);
  console.log(`Migrations directory: ${repoRoot}/db/migrations`);
} finally {
  await client.end();
}
