import { query, withTransaction } from "./db";
import { writeAudit } from "./cases";
import { disabledPasswordHash, hashPassword } from "./password";
import {
  validateClinicianAdminAction,
  validateNewClinicianInput,
  type ClinicianAdminAction,
  type ClinicianRole,
  type ClinicianSummary,
} from "./clinician-rules";
import type { SessionUser } from "./types";

export type { ClinicianSummary };

interface ClinicianRow {
  id: string;
  email: string;
  full_name: string;
  role: ClinicianRole;
  facility_code: string;
  created_at: Date;
  disabled: boolean;
  mfa_enabled: boolean;
  active_sessions: number;
}

export class ClinicianAdminError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ClinicianAdminError";
    this.status = status;
    this.code = code;
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertAdmin(actor: SessionUser): void {
  if (actor.role !== "admin") {
    throw new ClinicianAdminError(403, "forbidden", "Administrator access is required.");
  }
}

function mapSummary(row: ClinicianRow): ClinicianSummary {
  return {
    ...row,
    created_at: new Date(row.created_at).toISOString(),
    disabled: Boolean(row.disabled),
    mfa_enabled: Boolean(row.mfa_enabled),
    active_sessions: Number(row.active_sessions ?? 0),
  };
}

export async function listClinicians(facilityCode: string): Promise<ClinicianSummary[]> {
  const result = await query<ClinicianRow>(
    `select u.id, u.email, u.full_name, u.role, u.facility_code, u.created_at,
            (u.password_hash like 'disabled$%') as disabled,
            exists (
              select 1 from user_mfa m
               where m.user_id = u.id and m.confirmed_at is not null
            ) as mfa_enabled,
            (
              select count(*)::int from sessions s
               where s.user_id = u.id and s.expires_at > now()
            ) as active_sessions
       from users u
      where u.facility_code = $1
      order by u.created_at asc`,
    [facilityCode],
  );
  return result.rows.map(mapSummary);
}

export async function createClinician(
  actor: SessionUser,
  input: { email?: unknown; full_name?: unknown; role?: unknown; password?: unknown },
): Promise<ClinicianSummary> {
  assertAdmin(actor);
  const validation = validateNewClinicianInput(input);
  if (!validation.ok) {
    throw new ClinicianAdminError(400, "invalid_request", validation.message);
  }
  const value = validation.value;

  try {
    const row = await withTransaction(async (client) => {
      const inserted = await client.query<Omit<ClinicianRow, "disabled" | "mfa_enabled" | "active_sessions">>(
        `insert into users (email, password_hash, full_name, role, facility_code, verified_at)
         values ($1, $2, $3, $4, $5, now())
         returning id, email, full_name, role, facility_code, created_at`,
        [value.email, hashPassword(value.password), value.full_name, value.role, actor.facility_code],
      );
      const created = inserted.rows[0];
      await writeAudit(client, actor.id, null, "clinician_created", {
        target_user_id: created.id,
        target_role: created.role,
      });
      return created;
    });

    return {
      ...row,
      created_at: new Date(row.created_at).toISOString(),
      disabled: false,
      mfa_enabled: false,
      active_sessions: 0,
    };
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "23505") {
      throw new ClinicianAdminError(
        409,
        "email_taken",
        "A clinician with that email already exists. Use Set password instead.",
      );
    }
    throw error;
  }
}

export async function applyClinicianAdminAction(
  actor: SessionUser,
  targetId: string,
  input: { action?: unknown; password?: unknown },
): Promise<{ id: string; action: ClinicianAdminAction }> {
  assertAdmin(actor);
  if (!UUID_PATTERN.test(targetId)) {
    throw new ClinicianAdminError(400, "invalid_request", "Invalid clinician identifier.");
  }
  const validation = validateClinicianAdminAction(input);
  if (!validation.ok) {
    throw new ClinicianAdminError(400, "invalid_request", validation.message);
  }
  const { action, password } = validation.value;

  if (targetId === actor.id) {
    throw new ClinicianAdminError(
      400,
      "self_action_forbidden",
      "You cannot change your own account here. Use Security or the CLI instead.",
    );
  }

  await withTransaction(async (client) => {
    const targetResult = await client.query<{ id: string; role: ClinicianRole }>(
      `select id, role
         from users
        where id = $1 and facility_code = $2
        for update`,
      [targetId, actor.facility_code],
    );
    const target = targetResult.rows[0];
    if (!target) {
      throw new ClinicianAdminError(404, "not_found", "Clinician not found at this facility.");
    }

    if (action === "disable") {
      await client.query("update users set password_hash = $2 where id = $1", [
        target.id,
        disabledPasswordHash(),
      ]);
      await client.query("delete from sessions where user_id = $1", [target.id]);
      await client.query("delete from mfa_challenges where user_id = $1", [target.id]);
      await writeAudit(client, actor.id, null, "clinician_disabled", {
        target_user_id: target.id,
        target_role: target.role,
      });
      return;
    }

    if (action === "set_password") {
      await client.query("update users set password_hash = $2 where id = $1", [
        target.id,
        hashPassword(password as string),
      ]);
      await client.query("delete from sessions where user_id = $1", [target.id]);
      await client.query("delete from mfa_challenges where user_id = $1", [target.id]);
      await writeAudit(client, actor.id, null, "clinician_password_reset", {
        target_user_id: target.id,
        target_role: target.role,
      });
      return;
    }

    // reset_mfa
    await client.query("delete from mfa_backup_codes where user_id = $1", [target.id]);
    await client.query("delete from mfa_challenges where user_id = $1", [target.id]);
    await client.query("delete from user_mfa where user_id = $1", [target.id]);
    await client.query("delete from sessions where user_id = $1", [target.id]);
    await writeAudit(client, actor.id, null, "clinician_mfa_reset", {
      target_user_id: target.id,
      target_role: target.role,
    });
  });

  return { id: targetId, action };
}
