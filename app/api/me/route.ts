/** GET /api/me : the signed-in user.   PUT /api/me : replace their profile (diet, allergens, city, address, budget). */
import { getSessionUser, json, readJsonBody, rejectCrossSite } from "../../../src/lib/auth";
import { parseProfile } from "../../../src/lib/profile";
import { isAdmin } from "../../../src/lib/admin";
import { listCities, updateProfile } from "../../../src/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const user = await getSessionUser(req);
  return user ? json({ user, is_admin: await isAdmin(user.id) }) : json({ error: "unauthenticated" }, 401);
}

export async function PUT(req: Request): Promise<Response> {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const user = await getSessionUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);

  const body = await readJsonBody(req);
  if (!body.ok) return body.response;
  const parsed = parseProfile(body.data, await listCities());
  if (!parsed.ok) return json({ error: "invalid_profile", details: parsed.errors }, 400);

  return json({ user: await updateProfile(user.id, parsed.profile) });
}
