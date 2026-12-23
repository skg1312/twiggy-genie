/** GET /api/dashboard : everything the signed-in home page shows, in one request. */
import { getSessionUser, json } from "../../../src/lib/auth";
import { appOrigin } from "../../../src/lib/chat-errors";
import { loadDashboard } from "../../../src/lib/dashboard-load";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const user = await getSessionUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);
  return json({ ...(await loadDashboard(user)), mcp_url: `${appOrigin(req.url, process.env.APP_URL)}/mcp` });
}
