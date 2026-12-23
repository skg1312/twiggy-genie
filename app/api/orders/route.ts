/** GET /api/orders : the signed-in user's recent orders with live status (the page polls this for tracking). */
import { getSessionUser, json } from "../../../src/lib/auth";
import { listOrders } from "../../../src/lib/orders-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const user = await getSessionUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);
  return json({ orders: await listOrders(user, 10) });
}
