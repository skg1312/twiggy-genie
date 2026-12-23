/** POST /api/auth/login  body: {email, password} */
import { json, readJsonBody, rejectCrossSite } from "../../../../src/lib/auth";
import { loginUser } from "../../../../src/lib/users";
import { clearAttempts, recordAttempt, tooManyAttempts } from "../../../../src/lib/auth-throttle";
import {
  clientIp, isSecureRequest, loginKeys, sessionCookieHeader,
  LOGIN_LIMIT_PER_EMAIL, LOGIN_LIMIT_PER_IP, THROTTLE_WINDOW_SECONDS,
} from "../../../../src/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;

  const body = await readJsonBody(req);
  if (!body.ok) return body.response;
  const b = (body.data ?? {}) as Record<string, unknown>;
  const email = typeof b.email === "string" ? b.email : "";
  const password = typeof b.password === "string" ? b.password : "";

  const keys = loginKeys(email, clientIp(req));
  if (await tooManyAttempts(keys.byEmail, LOGIN_LIMIT_PER_EMAIL, THROTTLE_WINDOW_SECONDS) ||
      await tooManyAttempts(keys.byIp, LOGIN_LIMIT_PER_IP, THROTTLE_WINDOW_SECONDS)) {
    return json({ error: "too_many_attempts", message: "Too many attempts. Please wait a few minutes and try again." }, 429);
  }

  const result = await loginUser(email, password);
  if (!result.ok) {
    await Promise.all([recordAttempt(keys.byEmail), recordAttempt(keys.byIp)]);
    return json({ error: "invalid_credentials", message: result.error }, 401);   // same message for unknown email and wrong password
  }

  await clearAttempts(keys.byEmail);
  return json({ user: result.user }, 200, { "Set-Cookie": sessionCookieHeader(result.token, isSecureRequest(req)) });
}
