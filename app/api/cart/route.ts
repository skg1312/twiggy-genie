/** GET /api/cart : the signed-in user's cart (for the live cart panel). */
import { getSessionUser, json } from "../../../src/lib/auth";
import { getCart } from "../../../src/lib/cart-db";
import { withGroupSafety } from "../../../src/lib/group-db";
import { shopperContext } from "../../../src/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const user = await getSessionUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);
  const { user: safe, guests } = await withGroupSafety(user);
  return json({ cart: await getCart(safe, await shopperContext(safe)), group: guests });
}
