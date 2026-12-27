import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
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

const migrationsDir = path.join(repoRoot, "db", "migrations");
const files = readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .sort();

const client = new pg.Client({ connectionString, ssl: sslConfig(connectionString) });
await client.connect();
try {
  await client.query(`
    create table if not exists schema_migrations (
      filename text primary key,
      applied_at timestamptz not null default now()
    )
  `);
  const appliedResult = await client.query("select filename from schema_migrations");
  const applied = new Set(appliedResult.rows.map((row) => row.filename));
  let count = 0;
  for (const filename of files) {
    if (applied.has(filename)) {
      console.log(`= ${filename} (already applied)`);
      continue;
    }
    const sql = readFileSync(path.join(migrationsDir, filename), "utf8");
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query("insert into schema_migrations (filename) values ($1)", [filename]);
      await client.query("commit");
      console.log(`+ ${filename}`);
      count += 1;
    } catch (error) {
      await client.query("rollback");
      console.error(`! ${filename} failed:`, error.message);
      process.exitCode = 1;
      break;
    }
  }
  if (!process.exitCode) {
    console.log(count === 0 ? "Schema is up to date." : `Applied ${count} migration(s).`);
  }
} finally {
  await client.end();
}
