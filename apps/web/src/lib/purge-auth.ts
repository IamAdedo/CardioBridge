import { timingSafeEqual } from "node:crypto";

export type PurgeAuthorization = "authorized" | "unauthorized" | "not_configured";

export function verifyPurgeAuthorization(
  authorizationHeader: string | null,
  configuredSecret: string | undefined,
): PurgeAuthorization {
  const secret = (configuredSecret ?? "").trim();
  if (!secret) return "not_configured";
  if (!authorizationHeader) return "unauthorized";
  const actual = Buffer.from(authorizationHeader, "utf8");
  const expected = Buffer.from(`Bearer ${secret}`, "utf8");
  if (actual.length !== expected.length) return "unauthorized";
  return timingSafeEqual(actual, expected) ? "authorized" : "unauthorized";
}
