/**
 * Everything the signed-in home page shows, loaded in one place. Used by the server when it renders the page
 * (so the dashboard arrives already filled in) and by GET /api/dashboard (which refreshes it while an order is on its way).
 */
import { getCart } from "./cart-db";
import { describeForPerson } from "./memory";
import { loadMemory } from "./memory-db";
import { countPersonalTokens, dashboardStats } from "./dashboard-db";
import { withGroupSafety } from "./group-db";
import { listOrders } from "./orders-db";
import { shopperContext, type User } from "./users";

export async function loadDashboard(user: User) {
  const { user: safe } = await withGroupSafety(user);          // the cart is shown with the group's safety applied
  const [cart, orders, stats, liveTokens, memory] = await Promise.all([
    shopperContext(safe).then((s) => getCart(safe, s)),
    listOrders(user, 6),
    dashboardStats(user.id),
    countPersonalTokens(user.id),
    loadMemory(user.id),
  ]);
  return {
    user, cart, orders, stats, live_tokens: liveTokens,
    memory: { enabled: memory.enabled, orders: memory.preferences?.orders ?? 0, lines: memory.preferences ? describeForPerson(memory.preferences) : [] },
  };
}

export type DashboardPayload = Awaited<ReturnType<typeof loadDashboard>>;
