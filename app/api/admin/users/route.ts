/** GET /api/admin/users?q=&page=&test=1 : searchable list of users. Admins only. Never returns secrets. */
import { json } from "../../../../src/lib/auth";
import { listUsers, requireAdmin } from "../../../../src/lib/admin";
import { likePattern, parsePage } from "../../../../src/lib/admin-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const gate = await requireAdmin(req);
  if (!gate.ok) return gate.response;
  const q = new URL(req.url).searchParams;
  return json(await listUsers(likePattern(q.get("q")), parsePage(q.get("page")), q.get("test") === "1"));
}
