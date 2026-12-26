import "server-only";
import { createPool, type Pool, type RowDataPacket, type ResultSetHeader } from "./pg-compat";
import { env } from "./env";

export type { Pool, PoolConnection, RowDataPacket, ResultSetHeader, FieldPacket } from "./pg-compat";

declare global {
  var __vpappPool: Pool | undefined;
}

/** Shared PostgreSQL connection pool (reused across hot reloads in dev). See lib/pg-compat.ts. */
export function pool(): Pool {
  if (!globalThis.__vpappPool) {
    const e = env();
    globalThis.__vpappPool = createPool(e.DATABASE_URL, {
      connectionLimit: e.DB_POOL_MAX,
      ssl: e.DATABASE_SSL === "require" ? { rejectUnauthorized: false } : e.DATABASE_SSL === "verify" ? true : undefined,
      onError:
        e.NODE_ENV === "production"
          ? undefined
          : (err, text) => console.error(`[db] ${err.code}: ${err.message}\n  SQL: ${text.slice(0, 500)}`),
    });
  }
  return globalThis.__vpappPool;
}

/** Parameterised SELECT. Always pass user input via `params`, never string-concatenate. */
export async function query<T = RowDataPacket>(sql: string, params: unknown[] = []): Promise<T[]> {
  const [rows] = await pool().query<RowDataPacket[]>(sql, params);
  return rows as T[];
}

export async function execute(sql: string, params: unknown[] = []): Promise<ResultSetHeader> {
  const [res] = await pool().execute<ResultSetHeader>(sql, params);
  return res;
}
