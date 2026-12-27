import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

declare global {
  // eslint-disable-next-line no-var
  var __cardiobridgePool: Pool | undefined;
}

function shouldUseSsl(connectionString: string): boolean {
  const explicit = process.env.DATABASE_SSL;
  if (explicit === "false") return false;
  if (explicit === "true") return true;
  if (/[?&]sslmode=require/.test(connectionString)) return true;
  if (connectionString.includes("neon.tech")) return true;
  return false;
}

function createPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || connectionString.trim().length === 0) {
    throw new Error("DATABASE_URL is not configured.");
  }
  return new Pool({
    connectionString,
    ssl: shouldUseSsl(connectionString) ? { rejectUnauthorized: false } : undefined,
    max: Number(process.env.DATABASE_POOL_MAX ?? 8),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });
}

export function getPool(): Pool {
  if (!globalThis.__cardiobridgePool) {
    globalThis.__cardiobridgePool = createPool();
  }
  return globalThis.__cardiobridgePool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<QueryResult<T>> {
  return getPool().query<T>(text, params);
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback failure; original error is more useful
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function closePool(): Promise<void> {
  if (globalThis.__cardiobridgePool) {
    const pool = globalThis.__cardiobridgePool;
    globalThis.__cardiobridgePool = undefined;
    await pool.end();
  }
}
