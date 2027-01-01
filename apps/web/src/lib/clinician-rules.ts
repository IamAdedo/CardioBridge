export const CLINICIAN_ROLES = [
  "junior_doctor",
  "ecg_technologist",
  "nurse",
  "consultant_cardiologist",
  "admin",
] as const;

export type ClinicianRole = (typeof CLINICIAN_ROLES)[number];

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 256;
export const MAX_NAME_LENGTH = 120;

export interface ClinicianSummary {
  id: string;
  email: string;
  full_name: string;
  role: ClinicianRole;
  facility_code: string;
  created_at: string;
  disabled: boolean;
  mfa_enabled: boolean;
  active_sessions: number;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidClinicianEmail(email: string): boolean {
  return email.length <= 320 && EMAIL_PATTERN.test(email);
}

export function isValidClinicianRole(role: string): role is ClinicianRole {
  return (CLINICIAN_ROLES as readonly string[]).includes(role);
}

export function validateClinicianPassword(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`;
  }
  return null;
}

export interface NewClinicianInput {
  email: string;
  full_name: string;
  role: ClinicianRole;
  password: string;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string };

export function validateNewClinicianInput(input: {
  email?: unknown;
  full_name?: unknown;
  role?: unknown;
  password?: unknown;
}): ValidationResult<NewClinicianInput> {
  if (typeof input.email !== "string" || typeof input.full_name !== "string") {
    return { ok: false, message: "Full name, email, role, and password are required." };
  }
  if (typeof input.role !== "string" || typeof input.password !== "string") {
    return { ok: false, message: "Full name, email, role, and password are required." };
  }

  const email = input.email.trim().toLowerCase();
  if (!isValidClinicianEmail(email)) {
    return { ok: false, message: "Enter a valid email address." };
  }

  const fullName = input.full_name.trim().replace(/\s+/g, " ");
  if (fullName.length < 2 || fullName.length > MAX_NAME_LENGTH) {
    return { ok: false, message: `Full name must be between 2 and ${MAX_NAME_LENGTH} characters.` };
  }

  if (!isValidClinicianRole(input.role)) {
    return { ok: false, message: "Select a valid clinician role." };
  }

  const passwordError = validateClinicianPassword(input.password);
  if (passwordError) return { ok: false, message: passwordError };

  return {
    ok: true,
    value: { email, full_name: fullName, role: input.role, password: input.password },
  };
}

export const CLINICIAN_ADMIN_ACTIONS = ["disable", "reset_mfa", "set_password"] as const;
export type ClinicianAdminAction = (typeof CLINICIAN_ADMIN_ACTIONS)[number];

export type ValidatedAdminAction =
  | { action: "disable"; password: null }
  | { action: "reset_mfa"; password: null }
  | { action: "set_password"; password: string };

export function validateClinicianAdminAction(input: {
  action?: unknown;
  password?: unknown;
}): ValidationResult<ValidatedAdminAction> {
  if (typeof input.action !== "string" || !(CLINICIAN_ADMIN_ACTIONS as readonly string[]).includes(input.action)) {
    return { ok: false, message: "Unknown account action." };
  }
  const action = input.action as ClinicianAdminAction;
  if (action === "set_password") {
    if (typeof input.password !== "string") {
      return { ok: false, message: "A new password is required." };
    }
    const passwordError = validateClinicianPassword(input.password);
    if (passwordError) return { ok: false, message: passwordError };
    return { ok: true, value: { action, password: input.password } };
  }
  return { ok: true, value: { action, password: null } };
}
