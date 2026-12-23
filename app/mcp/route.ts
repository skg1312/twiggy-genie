/**
 * The Twiggy MCP endpoint:  /mcp   (Streamable HTTP, stateless, bearer token per user).
 *
 * mcp-handler serves both the current MCP spec and older Streamable HTTP clients from this
 * one route. Every request must carry   Authorization: Bearer <token>
 * (get one from POST /api/eval/token for testing, or sign in on the website).
 */
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { registerTwiggyTools, type ServerLike } from "../../src/lib/mcp-server";
import { withGroupSafety } from "../../src/lib/group-db";
import { findUserByToken } from "../../src/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const handler = createMcpHandler((server) => {
  registerTwiggyTools(server as unknown as ServerLike);
});

/** Called on EVERY request. Unknown, expired or wrong-kind tokens get a 401 before any tool runs. */
async function verifyToken(_req: Request, bearerToken?: string): Promise<AuthInfo | undefined> {
  if (!bearerToken) return undefined;
  const user = await findUserByToken(bearerToken, "mcp");
  if (!user) return undefined;
  // If this person is ordering for a group, every tool sees ONE profile that is safe for everyone.
  const { user: effective, guests } = await withGroupSafety(user);
  return {
    token: bearerToken,
    clientId: user.id,
    scopes: ["twiggy:order"],
    expiresAt: Math.floor(Date.now() / 1000) + 3600, // we re-check the database on every request
    extra: { user: effective, group: guests.length > 0 ? { host: { diet: user.diet, allergens: user.allergens }, guests } : null },
  };
}

const authHandler = withMcpAuth(handler, verifyToken, { required: true });

export { authHandler as GET, authHandler as POST };
