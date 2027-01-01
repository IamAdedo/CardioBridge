import { getSessionUser } from "@/lib/auth";
import { ClinicianAdminError, createClinician, listClinicians } from "@/lib/clinicians";
import { jsonError, jsonOk, readJsonBody } from "@/lib/http";

interface CreateClinicianBody {
  email?: unknown;
  full_name?: unknown;
  role?: unknown;
  password?: unknown;
}

function handleError(error: unknown) {
  if (error instanceof ClinicianAdminError) {
    return jsonError(error.status, error.code, error.message);
  }
  console.error("clinician admin failed", error instanceof Error ? error.message : error);
  return jsonError(500, "server_error", "Unable to manage clinician accounts right now.");
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  if (user.role !== "admin") return jsonError(403, "forbidden", "Administrator access is required.");

  try {
    const clinicians = await listClinicians(user.facility_code);
    return jsonOk({ facility_code: user.facility_code, clinicians });
  } catch (error) {
    return handleError(error);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  if (user.role !== "admin") return jsonError(403, "forbidden", "Administrator access is required.");

  const body = await readJsonBody<CreateClinicianBody>(request);
  if (!body) return jsonError(400, "invalid_request", "A JSON request body is required.");

  try {
    const clinician = await createClinician(user, body);
    return jsonOk({ clinician }, 201);
  } catch (error) {
    return handleError(error);
  }
}
