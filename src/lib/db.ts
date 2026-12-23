/**
 * One shared Postgres connection pool.
 *
 * Stored on globalThis so that dev-server reloads and serverless warm starts reuse it
 * instead of opening a new pool each time (which would exhaust the database's connections).
 */
import pg from "pg";
import type { Pool as PgPool, PoolClient } from "pg";

const holder = globalThis as unknown as { __twiggyPool?: PgPool };

export function getPool(): PgPool {
  if (!holder.__twiggyPool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const pool = new pg.Pool({ connectionString: url, max: 5 });
    // Neon closes idle connections; without a handler an idle-client error would crash the process.
    pool.on("error", (err: Error) => console.error("Postgres pool error:", err.message));
    holder.__twiggyPool = pool;
  }
  return holder.__twiggyPool;
}

/** Run a query and return its rows. ALWAYS pass user input as params, never inside `text`. */
export async function query<T = Record<string, any>>(text: string, params: unknown[] = []): Promise<T[]> {
  const res = await getPool().query(text, params);
  return res.rows as T[];
}

/** Run several statements atomically: all succeed, or none are kept. */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

export async function closePool(): Promise<void> {
  if (holder.__twiggyPool) {
    await holder.__twiggyPool.end();
    holder.__twiggyPool = undefined;
  }
}
