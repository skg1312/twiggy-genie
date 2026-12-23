/**
 * GET  /api/admin/orders?status=all|active|delivered|cancelled&page=   newest orders with their live status.
 * POST /api/admin/orders   {order_id, action: "cancel"}   cancels an order under the normal rules. Admins only, audited.
 */
import { json, readJsonBody, rejectCrossSite } from "../../../../src/lib/auth";
import { cancelOrderAsAdmin, listOrdersAdmin, requireAdmin } from "../../../../src/lib/admin";
import { ORDER_ACTIONS, parseAction, parseOrderFilter, parsePage } from "../../../../src/lib/admin-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const gate = await requireAdmin(req);
  if (!gate.ok) return gate.response;
  const q = new URL(req.url).searchParams;
  return json(await listOrdersAdmin(parseOrderFilter(q.get("status")), parsePage(q.get("page"))));
}

export async function POST(req: Request): Promise<Response> {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const gate = await requireAdmin(req);
  if (!gate.ok) return gate.response;
  const body = await readJsonBody(req);
  if (!body.ok) return body.response;
  const parsed = parseAction(body.data, ORDER_ACTIONS, "order_id");
  if (!parsed) return json({ error: "invalid_action" }, 400);
  const result = await cancelOrderAsAdmin(gate.admin, parsed.id);
  return result.ok ? json({ ok: true, message: result.message }) : json({ error: "action_failed", message: result.message }, result.status);
}
