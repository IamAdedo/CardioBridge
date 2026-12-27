import { getSessionUser } from "@/lib/auth";
import { getCaseForUser, writeAudit } from "@/lib/cases";
import { withTransaction } from "@/lib/db";
import { jsonError, jsonOk, readJsonBody } from "@/lib/http";
import { buildVerifiedPayload, validateVerification, type VerificationRequest } from "@/lib/verification";

class AlreadySignedOffError extends Error {}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  const { id } = await context.params;
  const body = await readJsonBody<VerificationRequest>(request);

  try {
    const found = await getCaseForUser(id, user);
    if (!found) return jsonError(404, "not_found", "Case not found.");
    if (found.status === "signed_off") {
      return jsonError(409, "already_signed_off", "This case has already been signed off and is locked.");
    }

    const validation = validateVerification(found.ai_result_json, body);
    if (!validation.ok) {
      return jsonError(422, "verification_invalid", "Review decisions are incomplete or invalid.", validation.errors);
    }

    const verifiedAt = new Date();
    const payload = buildVerifiedPayload(user, validation.value, verifiedAt.toISOString());
    const overrides = validation.value.decisions.filter((d) => d.action !== "confirm");

    await withTransaction(async (client) => {
      const update = await client.query(
        `update cases
            set verified_intervals_json = $1::jsonb,
                clinician_notes = $2,
                status = 'signed_off',
                signed_off_at = $3,
                signed_off_by = $4
          where id = $5 and status = 'awaiting_review' and purged_at is null
          returning id`,
        [JSON.stringify(payload), validation.value.notes || null, verifiedAt.toISOString(), user.id, id],
      );
      if (update.rowCount === 0) {
        throw new AlreadySignedOffError();
      }

      for (const decision of validation.value.decisions) {
        await client.query(
          `insert into override_events
             (case_id, clinician_id, field_name, action, ai_value, clinician_value, reason, created_at)
           values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8)`,
          [
            id,
            user.id,
            decision.fieldName,
            decision.action,
            JSON.stringify(decision.aiValue),
            JSON.stringify(decision.clinicianValue),
            decision.reason,
            verifiedAt.toISOString(),
          ],
        );
      }

      await writeAudit(client, user.id, id, "case_signed_off", {
        ai_tier: found.ai_result_json.triage.tier,
        verified_tier: payload.triage_tier.value,
        decision_count: validation.value.decisions.length,
        override_count: overrides.length,
        adjusted_fields: overrides.map((d) => d.fieldName),
        notes_present: validation.value.notes.length > 0,
      });
    });

    const updated = await getCaseForUser(id, user);
    return jsonOk({ case: updated });
  } catch (error) {
    if (error instanceof AlreadySignedOffError) {
      return jsonError(409, "already_signed_off", "This case has already been signed off and is locked.");
    }
    console.error("verify case failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to sign off the case right now. Please retry.");
  }
}
