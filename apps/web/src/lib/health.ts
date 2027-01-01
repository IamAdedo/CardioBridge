import { query } from "./db";
import { hasValidStorageEncryptionKey } from "./storage";

export interface HealthCheckResult {
  ok: boolean;
  body: {
    status: "ok" | "degraded";
    timestamp: string;
    checks: {
      database: "ok" | "error";
      storage_key: "ok" | "error";
      inference_secret: "ok" | "error";
    };
  };
}

export async function checkHealth(): Promise<HealthCheckResult> {
  let databaseOk = false;
  try {
    await query("select 1");
    databaseOk = true;
  } catch {
    databaseOk = false;
  }

  const storageKeyOk = hasValidStorageEncryptionKey();
  const inferenceSecretOk = (process.env.INFERENCE_SHARED_SECRET ?? "").trim().length > 0;
  const ok = databaseOk && storageKeyOk && inferenceSecretOk;

  return {
    ok,
    body: {
      status: ok ? "ok" : "degraded",
      timestamp: new Date().toISOString(),
      checks: {
        database: databaseOk ? "ok" : "error",
        storage_key: storageKeyOk ? "ok" : "error",
        inference_secret: inferenceSecretOk ? "ok" : "error",
      },
    },
  };
}
