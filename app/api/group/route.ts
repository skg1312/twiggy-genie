/** DELETE /api/group : ends the group, so the next search and order are for the signed-in person alone again. */
import { getSessionUser, json, rejectCrossSite } from "../../../src/lib/auth";
import { clearGuests } from "../../../src/lib/group-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(req: Request): Promise<Response> {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const user = await getSessionUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);
  await clearGuests(user.id);
  return json({ ok: true });
}
