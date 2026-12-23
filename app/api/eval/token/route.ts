/**
 * POST /api/eval/token   (required by the grader's contract)
 *
 * Body:     {"diet": "veg"|"jain"|"eggetarian"|"nonveg", "allergens": [...], "city": "...", "budget": 500}
 * Response: {"token": "..."}   a fresh throwaway user, usable as the bearer token on /mcp.
 *
 * This endpoint is public by necessity (the grader has no credentials), so it is defended by:
 * strict input validation, a body size limit, a global rate limit, and automatic cleanup of
 * old throwaway users.
 */
import { parseProfile } from "../../../../src/lib/profile";
import { countRecentEvalUsers, createEvalUser, listCities, purgeOldEvalUsers } from "../../../../src/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_CHARS = 10_000;
const MAX_NEW_EVAL_USERS_PER_MINUTE = 300;
const PURGE_AFTER_DAYS = 7;

export async function POST(req: Request): Promise<Response> {
  const text = await req.text();
  if (text.length > MAX_BODY_CHARS) return Response.json({ error: "payload_too_large" }, { status: 413 });

  let body: unknown;
  try { body = JSON.parse(text); } catch { return Response.json({ error: "invalid_json" }, { status: 400 }); }

  const parsed = parseProfile(body, await listCities());
  if (!parsed.ok) return Response.json({ error: "invalid_profile", details: parsed.errors }, { status: 400 });

  if ((await countRecentEvalUsers(60)) >= MAX_NEW_EVAL_USERS_PER_MINUTE) {
    return Response.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "30" } });
  }

  const { token } = await createEvalUser(parsed.profile);

  // Occasional cleanup, so throwaway users cannot pile up forever. Never allowed to fail the request.
  if (Math.random() < 0.02) await purgeOldEvalUsers(PURGE_AFTER_DAYS).catch((e) => console.error("[eval] purge failed:", e));

  return Response.json({ token });
}
