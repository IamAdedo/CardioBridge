-- CardioBridge MVP schema (PostgreSQL 16+, Neon-compatible)
-- Zero-PII cloud boundary: only de-identified case metadata and encrypted redacted images are stored.

create extension if not exists pgcrypto;

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  full_name text not null,
  role text not null check (role in ('junior_doctor', 'ecg_technologist', 'nurse', 'consultant_cardiologist', 'admin')),
  facility_code text not null,
  verified_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_sessions_user_id on sessions(user_id);
create index if not exists idx_sessions_expires_at on sessions(expires_at);

create table if not exists cases (
  id uuid primary key default gen_random_uuid(),
  clinician_id uuid not null references users(id),
  facility_code text not null,
  redacted_image_path text not null,
  image_mime_type text not null check (image_mime_type in ('image/png', 'image/webp')),
  image_sha256 text not null,
  image_bytes integer not null check (image_bytes > 0),
  image_width integer not null check (image_width > 0),
  image_height integer not null check (image_height > 0),
  quality_status text not null check (quality_status in ('pass', 'warn', 'fail')),
  quality_report_json jsonb not null,
  triage_tier text not null check (triage_tier in ('urgent_escalation', 'prompt_review', 'routine_review', 'unclassified')),
  ai_intervals_json jsonb,
  ai_result_json jsonb not null,
  verified_intervals_json jsonb,
  clinician_notes text,
  status text not null default 'awaiting_review' check (status in ('awaiting_review', 'signed_off')),
  signed_off_at timestamptz,
  signed_off_by uuid references users(id),
  expires_at timestamptz not null default (now() + interval '30 days'),
  purged_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_cases_facility_created on cases(facility_code, created_at desc);
create index if not exists idx_cases_clinician on cases(clinician_id);
create index if not exists idx_cases_status on cases(status);
create index if not exists idx_cases_expires_at on cases(expires_at);

-- Append-only override / sign-off audit events.
-- case_id is intentionally not a foreign key so retention purges can delete case rows
-- without mutating or deleting de-identified audit history.
create table if not exists override_events (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null,
  clinician_id uuid not null references users(id),
  field_name text not null,
  action text not null check (action in ('confirm', 'adjust', 'reject')),
  ai_value jsonb,
  clinician_value jsonb,
  reason text,
  created_at timestamptz not null default now()
);
create index if not exists idx_override_events_case_id on override_events(case_id);
create index if not exists idx_override_events_created_at on override_events(created_at desc);

create table if not exists handoff_links (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references cases(id) on delete cascade,
  token_hash text not null unique,
  created_by uuid references users(id),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_accessed_at timestamptz,
  access_count integer not null default 0 check (access_count >= 0),
  created_at timestamptz not null default now(),
  check (expires_at > created_at)
);
create index if not exists idx_handoff_links_case_id on handoff_links(case_id);
create index if not exists idx_handoff_links_expires_at on handoff_links(expires_at);

-- Immutable de-identified audit trail (no FK so it survives case retention purges).
create table if not exists audit_logs (
  id bigserial primary key,
  case_id uuid,
  actor_id uuid,
  event_type text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_audit_logs_case_id on audit_logs(case_id);
create index if not exists idx_audit_logs_event_type on audit_logs(event_type);
create index if not exists idx_audit_logs_created_at on audit_logs(created_at desc);

create or replace function prevent_audit_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Audit records are immutable (% on %)', TG_OP, TG_TABLE_NAME;
end;
$$;

drop trigger if exists override_events_immutable on override_events;
create trigger override_events_immutable
  before update or delete on override_events
  for each row execute function prevent_audit_mutation();

drop trigger if exists audit_logs_immutable on audit_logs;
create trigger audit_logs_immutable
  before update or delete on audit_logs
  for each row execute function prevent_audit_mutation();
