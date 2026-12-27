export type HandoffState = "active" | "not_found" | "revoked" | "expired";

export interface HandoffRecord {
  id: string;
  caseId: string;
  expiresAt: Date | string;
  revokedAt: Date | string | null;
  caseStatus?: string;
  imagePath?: string;
  imageMimeType?: string;
}

export interface HandoffDenial {
  status: 404 | 410;
  reason: Exclude<HandoffState, "active">;
}

export function classifyHandoff(record: HandoffRecord | null, now: Date): HandoffState {
  if (!record) return "not_found";
  if (record.revokedAt) return "revoked";
  if (record.caseStatus && record.caseStatus !== "signed_off") return "not_found";
  const expiresAt = record.expiresAt instanceof Date ? record.expiresAt : new Date(record.expiresAt);
  if (Number.isNaN(expiresAt.getTime())) return "not_found";
  if (expiresAt.getTime() <= now.getTime()) return "expired";
  return "active";
}

export function handoffDenialStatus(state: HandoffState): 404 | 410 {
  return state === "not_found" ? 404 : 410;
}

export interface HandoffResolverDeps<T> {
  findByTokenHash: (tokenHash: string) => Promise<HandoffRecord | null>;
  now?: Date;
  onActive: (record: HandoffRecord) => Promise<T>;
}

export type HandoffResolution<T> =
  | { status: 200; data: T }
  | HandoffDenial;

/**
 * Invariant 3 guard: lookup + expiry/revocation classification always happens
 * BEFORE onActive is invoked, so expired/revoked links never touch storage.
 */
export async function resolveHandoffAccess<T>(
  tokenHash: string,
  deps: HandoffResolverDeps<T>,
): Promise<HandoffResolution<T>> {
  const record = await deps.findByTokenHash(tokenHash);
  const state = classifyHandoff(record, deps.now ?? new Date());
  if (state !== "active" || !record) {
    return { status: handoffDenialStatus(state), reason: state === "active" ? "not_found" : state };
  }
  const data = await deps.onActive(record);
  return { status: 200, data };
}

export interface HandoffImageDeps {
  findByTokenHash: (tokenHash: string) => Promise<HandoffRecord | null>;
  readImage: (relativePath: string) => Promise<Buffer>;
  now?: Date;
}

export type HandoffImageResolution =
  | { status: 200; bytes: Buffer; mimeType: string; record: HandoffRecord }
  | HandoffDenial;

export async function resolveHandoffImage(
  tokenHash: string,
  deps: HandoffImageDeps,
): Promise<HandoffImageResolution> {
  const resolution = await resolveHandoffAccess(tokenHash, {
    findByTokenHash: deps.findByTokenHash,
    now: deps.now,
    onActive: async (record) => {
      if (!record.imagePath || !record.imageMimeType) {
        throw new Error("Handoff record is missing image reference.");
      }
      const bytes = await deps.readImage(record.imagePath);
      return { bytes, mimeType: record.imageMimeType, record };
    },
  });
  if (resolution.status !== 200) return resolution;
  return { status: 200, ...resolution.data };
}
