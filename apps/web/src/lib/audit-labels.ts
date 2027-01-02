/**
 * Human-readable labels for immutable audit event types.
 * Kept separate from the server query module so client components can import it.
 */
export const AUDIT_EVENT_LABELS: Record<string, string> = {
  case_created: "Case captured",
  case_signed_off: "Case signed off",
  case_purged: "Case purged by retention",
  capture_rejected: "Capture rejected",
  handoff_created: "Handoff link created",
  handoff_revoked: "Handoff link revoked",
  handoff_viewed: "Handoff link viewed",
  handoff_image_accessed: "Handoff image accessed",
  pdf_exported: "Consult PDF exported",
  clinician_login: "Clinician signed in",
  clinician_logout: "Clinician signed out",
  login_failed: "Sign-in failed",
  login_rate_limited: "Sign-in rate limited",
  mfa_challenge_issued: "MFA challenge issued",
  mfa_failed: "MFA verification failed",
  mfa_verified: "MFA verified",
  mfa_setup_started: "MFA setup started",
  mfa_setup_failed: "MFA setup failed",
  mfa_enabled: "MFA enabled",
  mfa_enable_failed: "MFA enable failed",
  mfa_disabled: "MFA disabled",
  mfa_disable_failed: "MFA disable failed",
  mfa_backup_codes_regenerated: "Recovery codes regenerated",
  mfa_backup_codes_failed: "Recovery code change failed",
  mfa_rate_limited: "MFA rate limited",
  password_changed: "Password changed",
  password_change_failed: "Password change failed",
  password_change_rate_limited: "Password change rate limited",
  session_revoked: "Session signed out",
  sessions_revoked: "Other sessions signed out",
  audit_exported: "Audit trail exported",
  clinician_created: "Clinician account created",
  clinician_disabled: "Clinician disabled",
  clinician_password_reset: "Clinician password reset",
  clinician_mfa_reset: "Clinician MFA reset",
};

export interface AuditEventOption {
  value: string;
  label: string;
}

export const AUDIT_EVENT_OPTIONS: AuditEventOption[] = Object.entries(AUDIT_EVENT_LABELS)
  .map(([value, label]) => ({ value, label }))
  .sort((a, b) => a.label.localeCompare(b.label));

export function auditEventLabel(eventType: string): string {
  return AUDIT_EVENT_LABELS[eventType] ?? eventType.replace(/_/g, " ");
}
