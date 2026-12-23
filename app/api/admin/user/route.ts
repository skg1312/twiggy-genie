/**
 * GET  /api/admin/user?id=...   one person: profile, orders, cart, chat. The view is written to the audit log.
 * POST /api/admin/user          {id, action: "sign_out_everywhere" | "clear_chat"}. Admins only, audited.
 */
import { json, readJsonBody, rejectCrossSite } from "../../../../src/lib/auth";
import { clearChatAsAdmin, requireAdmin, signOutEverywhere, userDetail } from "../../../../src/lib/admin";
import { isUuid, parseAction, USER_ACTIONS } from "../../../../src/lib/admin-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const gate = await requireAdmin(req);
  if (!gate.ok) return gate.response;
  const id = new URL(req.url).searchParams.get("id");
  if (!isUuid(id)) return json({ error: "invalid_id" }, 400);
  const detail = await userDetail(gate.admin, id);
  return detail ? json(detail) : json({ error: "not_found" }, 404);
}

export async function POST(req: Request): Promise<Response> {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const gate = await requireAdmin(req);
  if (!gate.ok) return gate.response;
  const body = await readJsonBody(req);
  if (!body.ok) return body.response;
  const parsed = parseAction(body.data, USER_ACTIONS, "id");
  if (!parsed) return json({ error: "invalid_action" }, 400);
  const result = parsed.action === "sign_out_everywhere"
    ? await signOutEverywhere(gate.admin, parsed.id)
    : await clearChatAsAdmin(gate.admin, parsed.id);
  return result.ok ? json({ ok: true, message: result.message }) : json({ error: "action_failed", message: result.message }, result.status);
}
