/** POST /api/auth/logout : revokes the session token on the server and clears the cookie. */
import { json, rejectCrossSite, sessionTokenFrom } from "../../../../src/lib/auth";
import { revokeToken } from "../../../../src/lib/users";
import { clearedSessionCookieHeader, isSecureRequest } from "../../../../src/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const token = sessionTokenFrom(req);
  if (token) await revokeToken(token);   // dead on the server, not merely forgotten by the browser
  return json({ ok: true }, 200, { "Set-Cookie": clearedSessionCookieHeader(isSecureRequest(req)) });
}
