-- Encrypted redacted-image payloads for serverless/managed deployments
-- (STORAGE_BACKEND=postgres). Ciphertext is AES-256-GCM before it reaches Postgres.
-- case_id is not a foreign key so the encrypted payload can be written before the
-- case row commits; retention purge deletes both in one transaction.
create table if not exists case_images (
  case_id uuid primary key,
  ciphertext bytea not null,
  created_at timestamptz not null default now()
);
