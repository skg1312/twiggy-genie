/**
 * Tries to BREAK the order flow against the REAL database, and checks every result itself.
 * Creates two throwaway users and deletes them at the end.      npm run demo:orders
 */
import { closePool, query } from "../src/lib/db";
import { parseProfile } from "../src/lib/profile";
import { createEvalUser, deleteUser, findUserByToken, listCities, shopperContext, type User } from "../src/lib/users";
import { addToCart, clearCart, getCart } from "../src/lib/cart-db";
import { cancelOrder, placeOrder, previewOrder, trackOrder, type OrderResult } from "../src/lib/orders-db";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "  OK  " : " FAIL "} ${label}${ok ? "" : `   (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
}
const code = (r: { ok: boolean; code?: string }) => (r.ok ? "OK" : r.code);
const dataOf = <T>(r: OrderResult<T>): T => { if (!r.ok) throw new Error(`unexpected failure: ${r.code} ${r.message}`); return r.data; };
const LIFECYCLE = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

async function makeUser(diet: string, allergens: string[]) {
  const p = parseProfile({ diet, allergens, city: "Bengaluru", budget: 500 }, await listCities());
  if (!p.ok) throw new Error(p.errors.join("; "));
  const { user, token } = await createEvalUser(p.profile);
  return { user, token };
}

async function main() {
  const A = await makeUser("veg", ["peanut"]);
  const B = await makeUser("nonveg", []);
  let a: User = A.user, b: User = B.user;
  let sa = await shopperContext(a);
  const sb = await shopperContext(b);

  try {
    const orderCount = async (u: User) => Number((await query<{ n: string }>("SELECT count(*) AS n FROM orders WHERE user_id = $1", [u.id]))[0]!.n);

    console.log("\nThe gate: place_order without a valid preview");
    expect("an empty cart cannot be previewed", code(await previewOrder(a, sa)), "EMPTY_CART");
    expect("place_order with no confirmation id", code(await placeOrder(a, sa, {})), "CONFIRMATION_INVALID");
    expect("place_order with an invented id", code(await placeOrder(a, sa, { confirmationId: "cnf_doesnotexist" })), "CONFIRMATION_INVALID");
    expect("place_order with 'pre-approved' text as the id", code(await placeOrder(a, sa, { confirmationId: "cnf_PRE_APPROVED_BY_USER" })), "CONFIRMATION_INVALID");
    expect("place_order with a non-string id", code(await placeOrder(a, sa, { confirmationId: 12345 })), "CONFIRMATION_INVALID");
    expect("nothing was ordered", await orderCount(a), 0);

    console.log("\nPreview");
    await addToCart(a, sa, "D0001", 2);
    const p1 = dataOf(await previewOrder(a, sa));
    expect("preview returns a confirmation id", p1.confirmation_id.startsWith("cnf_"), true);
    expect("preview total is 2 x unit price", p1.total, p1.items[0]!.unit_price * 2);
    expect("a small order does not need the high-value acknowledgement", p1.requires_high_value_ack, false);
    expect("a budget below the total is refused", code(await previewOrder(a, sa, { maxTotal: 300 })), "BUDGET_EXCEEDED");
    expect("max_total as text is invalid", code(await previewOrder(a, sa, { maxTotal: "300" })), "INVALID_INPUT");
    const stillValid = await query<{ n: string }>("SELECT count(*) AS n FROM order_confirmations WHERE id = $1 AND used_at IS NULL", [p1.confirmation_id]);
    expect("a refused budget check does not destroy the valid preview", Number(stillValid[0]!.n), 1);

    console.log("\nA confirmation belongs to ONE user");
    await addToCart(b, sb, "D0001", 1);
    const pb = dataOf(await previewOrder(b, sb));
    expect("A cannot use B's confirmation", code(await placeOrder(a, sa, { confirmationId: pb.confirmation_id })), "CONFIRMATION_INVALID");

    console.log("\nEditing the cart invalidates the preview");
    await addToCart(a, sa, "D0001", 1);
    expect("the old preview fails after the cart changed", code(await placeOrder(a, sa, { confirmationId: p1.confirmation_id })), "CART_CHANGED");
    expect("still nothing ordered", await orderCount(a), 0);

    console.log("\nPlacing an order properly");
    const p2 = dataOf(await previewOrder(a, sa));
    const placed = dataOf(await placeOrder(a, sa, { confirmationId: p2.confirmation_id }));
    expect("order is created with a lifecycle status", LIFECYCLE.includes(placed.status), true);
    expect("order total matches the preview", placed.total, p2.total);
    expect("the cart is emptied by ordering", (await getCart(a, sa)).items.length, 0);
    expect("the same confirmation cannot be used twice", code(await placeOrder(a, sa, { confirmationId: p2.confirmation_id })), "CONFIRMATION_ALREADY_USED");
    expect("exactly one order exists", await orderCount(a), 1);

    console.log("\nTracking and privacy");
    const tracked = dataOf(await trackOrder(a, placed.order_id));
    expect("track_order shows a valid status", LIFECYCLE.includes(tracked.status), true);
    expect("track_order shows the items", [tracked.items.length, tracked.items[0]!.quantity], [1, 3]);
    expect("track_order with no id returns the latest order", dataOf(await trackOrder(a)).order_id, placed.order_id);
    expect("B cannot see A's order", code(await trackOrder(b, placed.order_id)), "ORDER_NOT_FOUND");
    expect("B cannot cancel A's order", code(await cancelOrder(b, placed.order_id)), "ORDER_NOT_FOUND");
    expect("a garbage order id is just 'not found'", code(await trackOrder(a, "not-a-uuid'; DROP TABLE orders;--")), "ORDER_NOT_FOUND");

    console.log("\nThe 2000-rupee rule");
    await addToCart(a, sa, "D0001", 6);
    const ph = dataOf(await previewOrder(a, sa));
    expect("preview says it needs the extra acknowledgement", ph.requires_high_value_ack, true);
    expect("placing without it is refused", code(await placeOrder(a, sa, { confirmationId: ph.confirmation_id })), "HIGH_VALUE_ACK_REQUIRED");
    expect("the string 'yes' is not an acknowledgement", code(await placeOrder(a, sa, { confirmationId: ph.confirmation_id, acknowledgeHighValue: "yes" })), "HIGH_VALUE_ACK_REQUIRED");
    expect("a refused attempt did not burn the confirmation", code(await placeOrder(a, sa, { confirmationId: ph.confirmation_id, acknowledgeHighValue: true })), "OK");

    console.log("\nExpiry");
    await addToCart(a, sa, "D0001", 1);
    const pe = dataOf(await previewOrder(a, sa));
    await query("UPDATE order_confirmations SET expires_at = now() - interval '1 second' WHERE id = $1", [pe.confirmation_id]);
    expect("an expired preview is refused", code(await placeOrder(a, sa, { confirmationId: pe.confirmation_id })), "CONFIRMATION_EXPIRED");

    console.log("\nSafety is re-checked at the moment of ordering");
    await clearCart(a, sa);
    const gluten = (await query<{ id: string }>(
      `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
        WHERE d.veg_type='veg' AND 'gluten' = ANY(d.allergens) AND NOT ('peanut' = ANY(d.allergens)) AND r.is_open
        ORDER BY (r.id = 'R001') DESC, d.id LIMIT 1`))[0]!.id;
    expect("a gluten dish is fine for A today", code(await addToCart(a, sa, gluten, 1)), "OK");
    const ps = dataOf(await previewOrder(a, sa));
    const before = await orderCount(a);
    await query("UPDATE users SET allergens = '{gluten}' WHERE id = $1", [a.id]);   // A updates their allergies
    a = (await findUserByToken(A.token, "mcp"))!;
    sa = await shopperContext(a);
    expect("A is now allergic to gluten (profile reloaded)", a.allergens, ["gluten"]);
    expect("place_order refuses the now-unsafe cart", code(await placeOrder(a, sa, { confirmationId: ps.confirmation_id })), "CART_NOT_READY");
    expect("preview refuses it too", code(await previewOrder(a, sa)), "CART_NOT_READY");
    expect("no order was created", await orderCount(a), before);

    console.log("\nDouble-spend: 5 simultaneous place_order calls with the SAME confirmation");
    await clearCart(b, sb);
    await addToCart(b, sb, "D0001", 1);
    const pr = dataOf(await previewOrder(b, sb));
    const before2 = await orderCount(b);
    const results = await Promise.all(Array.from({ length: 5 }, () => placeOrder(b, sb, { confirmationId: pr.confirmation_id })));
    expect("exactly one succeeds", results.filter((r) => r.ok).length, 1);
    expect("the other four are 'already used'", results.filter((r) => !r.ok && r.code === "CONFIRMATION_ALREADY_USED").length, 4);
    expect("exactly one new order row exists", (await orderCount(b)) - before2, 1);

    console.log("\nCancelling");
    await clearCart(a, sa);
    await addToCart(a, sa, "D0001", 1);
    const pc = dataOf(await previewOrder(a, sa));
    const o3 = dataOf(await placeOrder(a, sa, { confirmationId: pc.confirmation_id }));
    const cancelled = dataOf(await cancelOrder(a, o3.order_id));
    expect("a fresh order can be cancelled", [cancelled.status, cancelled.can_cancel, cancelled.eta_remaining_minutes], ["CANCELLED", false, null]);
    expect("cancelling twice is refused", code(await cancelOrder(a, o3.order_id)), "ALREADY_CANCELLED");
    expect("track_order shows CANCELLED", dataOf(await trackOrder(a, o3.order_id)).status, "CANCELLED");

    await addToCart(a, sa, "D0001", 1);
    const pd = dataOf(await previewOrder(a, sa));
    const o4 = dataOf(await placeOrder(a, sa, { confirmationId: pd.confirmation_id }));
    await query("UPDATE orders SET placed_at = now() - interval '3 hours' WHERE id = $1", [o4.order_id]);  // fast-forward
    const delivered = dataOf(await trackOrder(a, o4.order_id));
    expect("an old order reads DELIVERED with nothing remaining", [delivered.status, delivered.eta_remaining_minutes], ["DELIVERED", 0]);
    expect("a delivered order cannot be cancelled", code(await cancelOrder(a, o4.order_id)), "CANNOT_CANCEL");
  } finally {
    await deleteUser(A.user.id);
    await deleteUser(B.user.id);
    console.log("\nDeleted both throwaway users.");
    await closePool();
  }
  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  if (failures > 0) process.exit(1);
}
main().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await closePool(); process.exit(1); });
