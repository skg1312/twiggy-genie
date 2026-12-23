/**
 * Small helpers shared by the web API routes: who is the signed-in user, JSON responses,
 * request-body reading, and the same-origin check.
 */
import { findUserByToken, type User } from "./users";
import { isSameOrigin, readCookie, SESSION_COOKIE } from "./session";

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/** The user behind the session cookie, or null. Only "session" tokens count: an MCP token is useless here. */
export async function getSessionUser(req: Request): Promise<User | null> {
  const token = readCookie(req.headers.get("cookie"), SESSION_COOKIE);
  return token ? findUserByToken(token, "session") : null;
}

export function sessionTokenFrom(req: Request): string | null {
  return readCookie(req.headers.get("cookie"), SESSION_COOKIE);
}

/** For POST/PUT/DELETE: returns a 403 response when the request looks like cross-site, else null. */
export function rejectCrossSite(req: Request): Response | null {
  return isSameOrigin(req) ? null : json({ error: "forbidden_origin" }, 403);
}

const MAX_BODY_CHARS = 10_000;

export async function readJsonBody(req: Request): Promise<{ ok: true; data: unknown } | { ok: false; response: Response }> {
  const text = await req.text();
  if (text.length > MAX_BODY_CHARS) return { ok: false, response: json({ error: "payload_too_large" }, 413) };
  try { return { ok: true, data: JSON.parse(text) }; }
  catch { return { ok: false, response: json({ error: "invalid_json" }, 400) }; }
}
