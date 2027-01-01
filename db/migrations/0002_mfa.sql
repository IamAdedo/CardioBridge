-- TOTP multi-factor authentication + short-lived sign-in challenges.
-- Secrets are encrypted at rest with STORAGE_ENCRYPTION_KEY; backup codes are stored as SHA-256 hashes.

create table if not exists user_mfa (
  user_id uuid primary key references users(id) on delete cascade,
  secret_ciphertext text not null,
  confirmed_at timestamptz,
  last_used_step bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists mfa_backup_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, code_hash)
);
create index if not exists idx_mfa_backup_codes_user on mfa_backup_codes(user_id);

create table if not exists mfa_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts >= 0),
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_mfa_challenges_user on mfa_challenges(user_id);
create index if not exists idx_mfa_challenges_expires on mfa_challenges(expires_at);
