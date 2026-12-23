/**
 * Slows down password guessing and bulk sign-ups. A small table of attempts, counted over a
 * time window. Kept in the database (not in memory) so it works across serverless instances.
 */
import { query } from "./db";

export async function tooManyAttempts(key: string, limit: number, windowSeconds: number): Promise<boolean> {
  const rows = await query<{ n: string }>(
    "SELECT count(*) AS n FROM auth_attempts WHERE key = $1 AND created_at > now() - make_interval(secs => $2)",
    [key, windowSeconds]);
  return Number(rows[0]?.n ?? 0) >= limit;
}

export async function recordAttempt(key: string): Promise<void> {
  await query("INSERT INTO auth_attempts (key) VALUES ($1)", [key]);
  if (Math.random() < 0.02) { // occasional housekeeping: nothing older than a day is ever needed
    await query("DELETE FROM auth_attempts WHERE created_at < now() - interval '1 day'").catch(() => {});
  }
}

export async function clearAttempts(key: string): Promise<void> {
  await query("DELETE FROM auth_attempts WHERE key = $1", [key]);
}
