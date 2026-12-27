import { clearSessionCookie, getSessionUser, revokeCurrentSession } from "@/lib/auth";
import { writeAudit } from "@/lib/cases";
import { jsonOk } from "@/lib/http";

export async function POST() {
  const user = await getSessionUser();
  await revokeCurrentSession();
  await clearSessionCookie();
  if (user) {
    await writeAudit(null, user.id, null, "clinician_logout", {}).catch(() => undefined);
  }
  return jsonOk({ ok: true });
}
