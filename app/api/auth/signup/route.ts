/** POST /api/auth/signup  body: {email, password, diet, allergens, city, budget?, name?, address_text?} */
import { json, readJsonBody, rejectCrossSite } from "../../../../src/lib/auth";
import { parseProfile } from "../../../../src/lib/profile";
import { registerUser, listCities } from "../../../../src/lib/users";
import { recordAttempt, tooManyAttempts } from "../../../../src/lib/auth-throttle";
import { clientIp, isSecureRequest, sessionCookieHeader, SIGNUP_LIMIT_PER_IP, SIGNUP_WINDOW_SECONDS } from "../../../../src/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;

  const key = `signup:ip:${clientIp(req)}`;
  if (await tooManyAttempts(key, SIGNUP_LIMIT_PER_IP, SIGNUP_WINDOW_SECONDS)) return json({ error: "too_many_attempts" }, 429);

  const body = await readJsonBody(req);
  if (!body.ok) return body.response;
  const b = (body.data ?? {}) as Record<string, unknown>;

  const profile = parseProfile(body.data, await listCities());
  if (!profile.ok) return json({ error: "invalid_profile", details: profile.errors }, 400);

  await recordAttempt(key);
  const result = await registerUser(
    typeof b.email === "string" ? b.email : "", typeof b.password === "string" ? b.password : "", profile.profile);
  if (!result.ok) return json({ error: "signup_failed", message: result.error }, /already registered/i.test(result.error) ? 409 : 400);

  return json({ user: result.user }, 201, { "Set-Cookie": sessionCookieHeader(result.token, isSecureRequest(req)) });
}
