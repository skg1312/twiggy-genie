/** GET /api/admin/overview : headline numbers and the latest admin actions. Admins only. */
import { json } from "../../../../src/lib/auth";
import { overview, requireAdmin } from "../../../../src/lib/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const gate = await requireAdmin(req);
  if (!gate.ok) return gate.response;
  return json(await overview());
}
