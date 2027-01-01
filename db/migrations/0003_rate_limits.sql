-- Shared fixed-window rate-limit buckets (brute-force protection across replicas).
-- Keys are internal identifiers: hashed email or client IP prefixed by stage.

create table if not exists rate_limit_buckets (
  key text primary key,
  failure_count integer not null check (failure_count > 0),
  reset_at timestamptz not null,
  updated_at timestamptz not null default now()
);
create index if not exists idx_rate_limit_buckets_reset_at on rate_limit_buckets(reset_at);
