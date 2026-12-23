/**
 * Connect your own AI assistant.
 *   POST   /api/mcp-token   makes a token for /mcp (30 days, at most 5 at a time). The token is shown ONCE.
 *   DELETE /api/mcp-token   ends all of this person's personal tokens.
 * Needs a signed-in browser session and a same-site request. The token can do exactly what the person can do
 * in the chat, under the same safety rules, and nothing else.
 */
import { getSessionUser, json, rejectCrossSite } from "../../../src/lib/auth";
import { appOrigin } from "../../../src/lib/chat-errors";
import { MAX_PERSONAL_TOKENS } from "../../../src/lib/dashboard";
import { createPersonalToken, revokePersonalTokens } from "../../../src/lib/dashboard-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const user = await getSessionUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);
  const made = await createPersonalToken(user.id);
  if (!made) {
    return json({ error: "limit_reached", message: `You already have ${MAX_PERSONAL_TOKENS} active connections. Remove them first, then make a new one.` }, 409);
  }
  return json({ token: made.token, expires_at: made.expiresAt, mcp_url: `${appOrigin(req.url, process.env.APP_URL)}/mcp` }, 201);
}

export async function DELETE(req: Request): Promise<Response> {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const user = await getSessionUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);
  return json({ revoked: await revokePersonalTokens(user.id) });
}
