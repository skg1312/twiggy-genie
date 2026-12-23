/** Database side of the signed-in home page: a person's numbers, and their personal assistant connections. */
import { generateApiToken, hashToken } from "./crypto";
import { query, withTransaction } from "./db";
import { canCreatePersonalToken, PERSONAL_TOKEN_LABEL, PERSONAL_TOKEN_TTL_MS, type DashboardStats } from "./dashboard";

export async function dashboardStats(userId: string): Promise<DashboardStats> {
  const [totals, restaurant, dish] = await Promise.all([
    query<{ orders: number; spent: number; cancelled: number }>(
      `SELECT count(*)::int AS orders,
              coalesce(sum(total) FILTER (WHERE cancelled_at IS NULL), 0)::int AS spent,
              (count(*) FILTER (WHERE cancelled_at IS NOT NULL))::int AS cancelled
         FROM orders WHERE user_id = $1`, [userId]),
    query<{ name: string }>(
      `SELECT r.name FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
        WHERE o.user_id = $1 AND o.cancelled_at IS NULL
        GROUP BY r.name ORDER BY count(*) DESC, max(o.placed_at) DESC LIMIT 1`, [userId]),
    query<{ name: string }>(
      `SELECT i->>'name' AS name FROM orders o, jsonb_array_elements(o.items) i
        WHERE o.user_id = $1 AND o.cancelled_at IS NULL
        GROUP BY i->>'name' ORDER BY sum((i->>'quantity')::int) DESC, max(o.placed_at) DESC LIMIT 1`, [userId]),
  ]);
  const t = totals[0];
  return {
    orders: Number(t?.orders ?? 0), spent: Number(t?.spent ?? 0), cancelled: Number(t?.cancelled ?? 0),
    favouriteRestaurant: restaurant[0]?.name ?? null, favouriteDish: dish[0]?.name ?? null,
  };
}

const LIVE = "revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())";

export async function countPersonalTokens(userId: string): Promise<number> {
  const rows = await query<{ n: string }>(
    `SELECT count(*) AS n FROM api_tokens WHERE user_id = $1 AND kind = 'mcp' AND label = $2 AND ${LIVE}`, [userId, PERSONAL_TOKEN_LABEL]);
  return Number(rows[0]?.n ?? 0);
}

/**
 * Makes a connection token, unless the person already has the maximum. Returns null when at the limit.
 * The person's row is locked first, so two clicks at the same moment take turns: without the lock, both
 * could count "4", and both insert, ending with six.
 */
export async function createPersonalToken(userId: string): Promise<{ token: string; expiresAt: string } | null> {
  const token = generateApiToken();
  const expires = new Date(Date.now() + PERSONAL_TOKEN_TTL_MS);
  return withTransaction(async (client) => {
    await client.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const live = Number((await client.query(
      `SELECT count(*) AS n FROM api_tokens WHERE user_id = $1 AND kind = 'mcp' AND label = $2 AND ${LIVE}`, [userId, PERSONAL_TOKEN_LABEL])).rows[0]?.n ?? 0);
    if (!canCreatePersonalToken(live)) return null;
    const inserted = await client.query(
      `INSERT INTO api_tokens (user_id, token_hash, kind, label, expires_at) VALUES ($1, $2, 'mcp', $3, $4) RETURNING expires_at`,
      [userId, hashToken(token), PERSONAL_TOKEN_LABEL, expires.toISOString()]);
    return { token, expiresAt: new Date(inserted.rows[0].expires_at).toISOString() };
  });
}

/** Ends every personal connection of this person. The chat's own short-lived tokens are not touched. */
export async function revokePersonalTokens(userId: string): Promise<number> {
  const rows = await query(
    "UPDATE api_tokens SET revoked_at = now() WHERE user_id = $1 AND kind = 'mcp' AND label = $2 AND revoked_at IS NULL RETURNING id", [userId, PERSONAL_TOKEN_LABEL]);
  return rows.length;
}
