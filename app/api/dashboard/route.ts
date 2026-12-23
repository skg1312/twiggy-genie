/** GET /api/dashboard : everything the signed-in home page shows, in one request. */
import { getSessionUser, json } from "../../../src/lib/auth";
import { getCart } from "../../../src/lib/cart-db";
import { appOrigin } from "../../../src/lib/chat-errors";
import { countPersonalTokens, dashboardStats } from "../../../src/lib/dashboard-db";
import { describeForPerson } from "../../../src/lib/memory";
import { loadMemory } from "../../../src/lib/memory-db";
import { listOrders } from "../../../src/lib/orders-db";
import { shopperContext } from "../../../src/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const user = await getSessionUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);
  const [cart, orders, stats, liveTokens, memory] = await Promise.all([
    shopperContext(user).then((s) => getCart(user, s)),
    listOrders(user, 6),
    dashboardStats(user.id),
    countPersonalTokens(user.id),
    loadMemory(user.id),
  ]);
  return json({ user, cart, orders, stats, live_tokens: liveTokens, memory: { enabled: memory.enabled, orders: memory.preferences?.orders ?? 0, lines: memory.preferences ? describeForPerson(memory.preferences) : [] }, mcp_url: `${appOrigin(req.url, process.env.APP_URL)}/mcp` });
}
