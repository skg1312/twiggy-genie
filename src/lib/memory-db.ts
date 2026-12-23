/** Database side of preference memory: reads past orders, and the person's controls over it. */
import { query } from "./db";
import { summarizePreferences, type HabitLine, type LastOrder, type MemoryAction, type Preferences } from "./memory";

export interface MemoryState { enabled: boolean; preferences: Preferences | null }

export async function loadMemory(userId: string): Promise<MemoryState> {
  const settings = (await query<{ memory_enabled: boolean; memory_since: string | null }>("SELECT memory_enabled, memory_since FROM users WHERE id = $1", [userId]))[0];
  if (!settings || !settings.memory_enabled) return { enabled: settings?.memory_enabled ?? true, preferences: null };
  const since = settings.memory_since;                      // "forget" moves this forward: older orders are ignored

  const [totals, rows, lastRows] = await Promise.all([
    query<{ orders: number; median: number | null }>(
      `SELECT count(*)::int AS orders, percentile_cont(0.5) WITHIN GROUP (ORDER BY total) AS median
         FROM orders WHERE user_id = $1 AND cancelled_at IS NULL AND ($2::timestamptz IS NULL OR placed_at >= $2)`, [userId, since]),
    query<{ order_id: string; cuisine: string | null; dish: string; restaurant: string; spice: number | null; qty: number }>(
      `SELECT o.id AS order_id, r.cuisine, i->>'name' AS dish, r.name AS restaurant, d.spice_level AS spice, (i->>'quantity')::int AS qty
         FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
        CROSS JOIN LATERAL jsonb_array_elements(o.items) i
         LEFT JOIN dishes d ON d.id = i->>'dish_id'
        WHERE o.user_id = $1 AND o.cancelled_at IS NULL AND ($2::timestamptz IS NULL OR o.placed_at >= $2)
        ORDER BY o.placed_at DESC LIMIT 400`, [userId, since]),
    query<{ restaurant: string; items: unknown; total: number }>(
      `SELECT r.name AS restaurant, o.items, o.total FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
        WHERE o.user_id = $1 AND o.cancelled_at IS NULL AND ($2::timestamptz IS NULL OR o.placed_at >= $2)
        ORDER BY o.placed_at DESC LIMIT 1`, [userId, since]),
  ]);

  const lines: HabitLine[] = rows.map((r) => ({
    orderId: r.order_id, cuisine: r.cuisine ?? null, dish: r.dish, restaurant: r.restaurant,
    spice: r.spice === null || r.spice === undefined ? null : Number(r.spice), qty: Number(r.qty) || 0,
  }));
  const l = lastRows[0];
  const last: LastOrder | null = l && Array.isArray(l.items)
    ? { restaurant: l.restaurant, total: Number(l.total), items: (l.items as { name?: unknown; quantity?: unknown }[]).map((i) => `${Number(i.quantity) || 1} x ${String(i.name)}`).join(", ") }
    : null;

  return { enabled: true, preferences: summarizePreferences({ orders: Number(totals[0]?.orders ?? 0), medianTotal: totals[0]?.median === null || totals[0]?.median === undefined ? null : Number(totals[0].median), lines, last }) };
}

/** The person's controls. "forget" does not delete orders: it makes Genie ignore everything before now. */
export async function changeMemory(userId: string, action: MemoryAction): Promise<void> {
  if (action === "forget") await query("UPDATE users SET memory_since = now() WHERE id = $1", [userId]);
  else await query("UPDATE users SET memory_enabled = $2 WHERE id = $1", [userId, action === "resume"]);
}
