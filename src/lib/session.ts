/**
 * Browser-session helpers: the cookie, and protection against cross-site requests.
 * Pure functions (no database), so every rule is unit-tested.
 *
 * The session token lives in an HttpOnly cookie: page JavaScript can never read it, so a
 * script-injection bug cannot steal it. SameSite=Lax plus the origin check below stop other
 * websites from making the browser act on the user's behalf (CSRF).
 */
export const SESSION_COOKIE = "tw_session";
export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

/** Reads one cookie from a Cookie header. Returns null if absent or malformed. */
export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim();
    if (raw.length === 0 || raw.length > 400) return null;
    try { return decodeURIComponent(raw); } catch { return null; }
  }
  return null;
}

export function sessionCookieHeader(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure ? "; Secure" : ""}`;
}

export function clearedSessionCookieHeader(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

/** True when the request arrived over HTTPS (directly, or behind a proxy such as Vercel). */
export function isSecureRequest(req: Request): boolean {
  if (req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() === "https") return true;
  try { return new URL(req.url).protocol === "https:"; } catch { return false; }
}

/**
 * CSRF defence for state-changing requests. Browsers always attach an Origin header to a
 * cross-site POST, and Sec-Fetch-Site says whether the request came from another site.
 * Requests with neither header (curl, scripts, server-to-server) are not browser-driven, so
 * they cannot be a CSRF attack and are allowed; they still need valid credentials.
 */
export function isSameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site === "cross-site") return false;

  const origin = req.headers.get("origin");
  if (origin === null) return true;
  if (origin === "null") return false;
  try {
    const o = new URL(origin);
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? new URL(req.url).host;
    return o.host === host;
  } catch {
    return false;
  }
}

/** The caller's IP as reported by the proxy, used only as a throttling key (never trusted for access). */
export function clientIp(req: Request): string {
  const first = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  return /^[0-9a-fA-F:.]{3,45}$/.test(first) ? first : "unknown";
}

/** Throttle keys for a login attempt: one per email, one per IP. */
export function loginKeys(email: string, ip: string): { byEmail: string; byIp: string } {
  return { byEmail: `login:email:${email.trim().toLowerCase().slice(0, 254)}`, byIp: `login:ip:${ip}` };
}

export const LOGIN_LIMIT_PER_EMAIL = 8;
export const LOGIN_LIMIT_PER_IP = 40;
export const THROTTLE_WINDOW_SECONDS = 15 * 60;
export const SIGNUP_LIMIT_PER_IP = 20;
export const SIGNUP_WINDOW_SECONDS = 60 * 60;
