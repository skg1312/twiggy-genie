/**
 * The admin console's data and actions.
 *
 * Rules this file keeps:
 *   - Every request is checked against the database (users.is_admin), every time. Nothing is cached.
 *   - Explicit column lists only: no password hash and no token hash can ever be returned.
 *   - Looking at a person's data, and every action, is written to admin_audit.
 *   - Nobody becomes an admin through the web: see scripts/admin-grant.ts.
 */
import { getSessionUser, json } from "./auth";
import { query } from "./db";
import { getCart } from "./cart-db";
import { peekConversation, resetConversation } from "./conversations";
import { cancelOrder, listOrders, mapOrderRow } from "./orders-db";
import { buildTracking, getSimSpeed } from "./orders";
import { findUserById, shopperContext } from "./users";
import { matchesFilter, ORDER_WINDOW, PAGE_SIZE, paginate, type OrderFilter } from "./admin-helpers";

export interface AdminIdentity { id: string; email: string | null }

export async function isAdmin(userId: string): Promise<boolean> {
  const rows = await query<{ is_admin: boolean }>("SELECT is_admin FROM users WHERE id = $1", [userId]);
  return rows[0]?.is_admin === true;
}

/** The signed-in admin, or the response to send instead (401 not signed in, 403 not an admin). */
export async function requireAdmin(req: Request): Promise<{ ok: true; admin: AdminIdentity } | { ok: false; response: Response }> {
  const user = await getSessionUser(req);
  if (!user) return { ok: false, response: json({ error: "unauthenticated" }, 401) };
  if (!(await isAdmin(user.id))) return { ok: false, response: json({ error: "forbidden" }, 403) };
  return { ok: true, admin: { id: user.id, email: user.email } };
}

export async function audit(admin: AdminIdentity, action: string, targetType: string | null, targetId: string | null, detail: unknown = null): Promise<void> {
  await query(
    "INSERT INTO admin_audit (admin_id, admin_email, action, target_type, target_id, detail) VALUES ($1, $2, $3, $4, $5, $6::jsonb)",
    [admin.id, admin.email, action, targetType, targetId, detail === null ? null : JSON.stringify(detail)]);
}

export async function recentAudit(limit = 25) {
  return query<{ id: string; admin_email: string | null; action: string; target_type: string | null; target_id: string | null; detail: unknown; created_at: string }>(
    "SELECT id, admin_email, action, target_type, target_id, detail, created_at FROM admin_audit ORDER BY created_at DESC LIMIT $1", [limit]);
}

export async function overview() {
  const rows = await query<Record<string, string | number>>(`
    SELECT
      (SELECT count(*) FROM users WHERE is_eval = false) AS web_users,
      (SELECT count(*) FROM users WHERE is_eval = true) AS test_users,
      (SELECT count(*) FROM users WHERE is_eval = false AND created_at > now() - interval '24 hours') AS new_web_users_24h,
      (SELECT count(*) FROM orders) AS orders_total,
      (SELECT count(*) FROM orders WHERE placed_at > now() - interval '24 hours') AS orders_24h,
      (SELECT count(*) FROM orders WHERE cancelled_at IS NOT NULL) AS orders_cancelled,
      (SELECT coalesce(sum(total), 0) FROM orders WHERE cancelled_at IS NULL) AS order_value_rupees,
      (SELECT count(*) FROM conversations WHERE jsonb_array_length(ui_turns) > 0) AS conversations,
      (SELECT count(*) FROM conversations WHERE jsonb_array_length(ui_turns) > 0 AND updated_at > now() - interval '24 hours') AS conversations_active_24h,
      (SELECT count(*) FROM api_tokens WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())) AS live_tokens,
      (SELECT count(*) FROM auth_attempts WHERE created_at > now() - interval '1 hour' AND key LIKE 'login:email:%') AS login_failures_1h`);
  const o = rows[0] ?? {};
  const counts = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Number(v)]));
  return { counts, audit: await recentAudit(20) };
}

export async function listUsers(pattern: string | null, page: number, includeTest: boolean) {
  const where = "($1::boolean OR u.is_eval = false) AND ($2::text IS NULL OR u.email ILIKE $2 ESCAPE '\\' OR u.name ILIKE $2 ESCAPE '\\')";
  const total = Number((await query<{ n: string }>(`SELECT count(*) AS n FROM users u WHERE ${where}`, [includeTest, pattern]))[0]?.n ?? 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const p = Math.min(page, pages);
  const users = await query(
    `SELECT u.id, u.email, u.name, u.diet, u.allergens, u.city, u.is_eval, u.is_admin, u.created_at,
            (SELECT count(*) FROM orders o WHERE o.user_id = u.id)::int AS orders,
            (SELECT jsonb_array_length(c.ui_turns) FROM conversations c WHERE c.user_id = u.id) AS chat_turns,
            (SELECT c.updated_at FROM conversations c WHERE c.user_id = u.id) AS last_chat
       FROM users u WHERE ${where} ORDER BY u.created_at DESC LIMIT ${PAGE_SIZE} OFFSET $3`,
    [includeTest, pattern, (p - 1) * PAGE_SIZE]);
  return { users, total, pages, page: p };
}

/** One person: profile, orders, cart and the chat. Opening it is logged, because chats are private. */
export async function userDetail(admin: AdminIdentity, userId: string) {
  const user = await findUserById(userId);
  if (!user) return null;
  const meta = (await query<{ is_admin: boolean; created_at: string }>("SELECT is_admin, created_at FROM users WHERE id = $1", [userId]))[0];
  const [orders, cart, chat] = await Promise.all([listOrders(user, 20), getCart(user, await shopperContext(user)), peekConversation(userId)]);
  await audit(admin, "view_user", "user", userId, { email: user.email });
  return { user: { ...user, is_admin: meta?.is_admin === true, created_at: meta?.created_at }, orders, cart, chat };
}

export async function listOrdersAdmin(filter: OrderFilter, page: number) {
  const rows = await query(
    `SELECT o.id, o.user_id, u.email AS user_email, o.restaurant_id, r.name AS restaurant_name, o.items, o.total,
            o.eta_minutes, o.delivery_text, o.placed_at, o.cancelled_at, now() AS db_now
       FROM orders o JOIN restaurants r ON r.id = o.restaurant_id JOIN users u ON u.id = o.user_id
      ORDER BY o.placed_at DESC LIMIT ${ORDER_WINDOW}`);
  const speed = getSimSpeed();
  const all = rows.map((r) => {
    const t = buildTracking(mapOrderRow(r), speed);
    return {
      id: t.order_id, user_id: String(r.user_id), user_email: (r.user_email as string | null) ?? null, restaurant: t.restaurant.name,
      items: t.items.map((i) => `${i.quantity} x ${i.name}`).join(", "), total: t.total, status: t.status, can_cancel: t.can_cancel, placed_at: t.placed_at,
    };
  }).filter((o) => matchesFilter(o.status, filter));
  const pg = paginate(all, page);
  return { items: pg.rows, total: pg.total, pages: pg.pages, page: pg.page, window: ORDER_WINDOW };
}

export type AdminActionResult = { ok: true; message: string } | { ok: false; status: number; message: string };

export async function cancelOrderAsAdmin(admin: AdminIdentity, orderId: string): Promise<AdminActionResult> {
  const owner = (await query<{ user_id: string }>("SELECT user_id FROM orders WHERE id = $1", [orderId]))[0];
  if (!owner) return { ok: false, status: 404, message: "No order with that id." };
  const user = await findUserById(owner.user_id);
  if (!user) return { ok: false, status: 404, message: "The order's user no longer exists." };
  const result = await cancelOrder(user, orderId);       // the normal rules apply: no cancelling after pickup
  await audit(admin, "cancel_order", "order", orderId, { ok: result.ok, user_id: owner.user_id, ...(result.ok ? {} : { code: result.code }) });
  return result.ok ? { ok: true, message: "The order was cancelled." } : { ok: false, status: 409, message: result.message };
}

export async function signOutEverywhere(admin: AdminIdentity, userId: string): Promise<AdminActionResult> {
  if (!(await findUserById(userId))) return { ok: false, status: 404, message: "No user with that id." };
  const rows = await query("UPDATE api_tokens SET revoked_at = now() WHERE user_id = $1 AND kind = 'session' AND revoked_at IS NULL RETURNING id", [userId]);
  await audit(admin, "sign_out_everywhere", "user", userId, { sessions_ended: rows.length });
  return { ok: true, message: `Ended ${rows.length} session(s).` };
}

export async function clearChatAsAdmin(admin: AdminIdentity, userId: string): Promise<AdminActionResult> {
  if (!(await findUserById(userId))) return { ok: false, status: 404, message: "No user with that id." };
  await resetConversation(userId);
  await audit(admin, "clear_chat", "user", userId);
  return { ok: true, message: "The chat was cleared." };
}
