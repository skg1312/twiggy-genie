/**
 * POST /api/memory   {action: "forget" | "pause" | "resume"}   the person's controls over what Genie learns.
 * "forget" does not delete orders: Genie just ignores everything before now. Signed in, same-site only.
 */
import { getSessionUser, json, readJsonBody, rejectCrossSite } from "../../../src/lib/auth";
import { parseMemoryAction } from "../../../src/lib/memory";
import { changeMemory } from "../../../src/lib/memory-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const user = await getSessionUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);
  const body = await readJsonBody(req);
  if (!body.ok) return body.response;
  const action = parseMemoryAction(body.data);
  if (!action) return json({ error: "invalid_action" }, 400);
  await changeMemory(user.id, action);
  return json({ ok: true });
}
