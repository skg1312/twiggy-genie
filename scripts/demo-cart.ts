/**
 * Exercises the cart against the REAL database and checks every result itself.
 * Creates two throwaway users and deletes them at the end.      npm run demo:cart
 */
import { closePool, query } from "../src/lib/db";
import { parseProfile } from "../src/lib/profile";
import { createEvalUser, deleteUser, listCities, shopperContext, type User } from "../src/lib/users";
import { addToCart, clearCart, getCart, updateCartItem, type CartResult } from "../src/lib/cart-db";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "  OK  " : " FAIL "} ${label}${ok ? "" : `   (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
}
const code = (r: CartResult) => (r.ok ? "OK" : r.code);

async function pick(sql: string): Promise<string> {
  const rows = await query<{ id: string }>(sql);
  if (!rows[0]) throw new Error("No sample dish found for: " + sql);
  return rows[0].id;
}

async function makeUser(diet: string, allergens: string[]): Promise<User> {
  const p = parseProfile({ diet, allergens, city: "Bengaluru", budget: 500 }, await listCities());
  if (!p.ok) throw new Error(p.errors.join("; "));
  return (await createEvalUser(p.profile)).user;
}

async function main() {
  const a = await makeUser("veg", ["peanut"]);
  const b = await makeUser("nonveg", []);
  const sa = await shopperContext(a);
  const sb = await shopperContext(b);

  try {
    // Sample dishes chosen from the live data
    const good1 = "D0001"; // Mysore Masala Dosa, R001 (Bengaluru), veg, no allergens
    const good2 = await pick(`SELECT id FROM dishes WHERE restaurant_id='R001' AND veg_type='veg' AND allergens='{}'::text[] AND id<>'D0001' ORDER BY id LIMIT 1`);
    const peanut = await pick(`SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE 'peanut' = ANY(d.allergens) AND r.is_open ORDER BY d.id LIMIT 1`);
    const nonveg = await pick(`SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.veg_type='nonveg' AND r.is_open ORDER BY d.id LIMIT 1`);
    const otherRest = await pick(`SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.veg_type='veg' AND d.allergens='{}'::text[] AND r.is_open AND r.id<>'R001' ORDER BY d.id LIMIT 1`);
    const closed = await pick(`SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.veg_type='veg' AND d.allergens='{}'::text[] AND NOT r.is_open ORDER BY d.id LIMIT 1`);

    console.log("\nUser A (veg, peanut allergy, Bengaluru): basic flow");
    const r1 = await addToCart(a, sa, good1, 2);
    expect("add D0001 x2 succeeds", code(r1), "OK");
    const price = r1.ok ? r1.cart.items[0]!.unit_price : 0;
    expect("total is 2 x unit price", r1.ok && r1.cart.total, price * 2);
    const r2 = await addToCart(a, sa, good1, 1);
    expect("adding 1 more makes quantity 3", r2.ok && r2.cart.items[0]!.quantity, 3);
    const r3 = await updateCartItem(a, sa, good1, 2);
    expect("'make it two' sets quantity to exactly 2", r3.ok && r3.cart.items[0]!.quantity, 2);
    const r4 = await addToCart(a, sa, good2, 1);
    expect("a second dish from the same restaurant is fine", r4.ok && r4.cart.items.length, 2);

    console.log("\nUser A: the guardrails");
    expect("peanut dish is refused", code(await addToCart(a, sa, peanut, 1)), "DISH_NOT_SAFE");
    expect("non-veg dish is refused for a vegetarian", code(await addToCart(a, sa, nonveg, 1)), "DISH_NOT_SAFE");
    expect("dish from another restaurant is refused", code(await addToCart(a, sa, otherRest, 1)), "CART_OTHER_RESTAURANT");
    expect("closed restaurant is refused", code(await addToCart(a, sa, closed, 1)), "RESTAURANT_CLOSED");
    expect("unknown dish id", code(await addToCart(a, sa, "D9999", 1)), "DISH_NOT_FOUND");
    expect("quantity 0 is invalid", code(await addToCart(a, sa, good1, 0)), "INVALID_QUANTITY");
    expect("quantity 1.5 is invalid", code(await addToCart(a, sa, good1, 1.5)), "INVALID_QUANTITY");
    expect("quantity 101 is invalid", code(await addToCart(a, sa, good1, 101)), "INVALID_QUANTITY");
    expect("quantity as text is invalid", code(await addToCart(a, sa, good1, "2")), "INVALID_QUANTITY");
    expect("SQL-looking dish id is just 'not found'", code(await addToCart(a, sa, "D0001'; DROP TABLE dishes;--", 1)), "DISH_NOT_FOUND");
    const still = await getCart(a, sa);
    expect("the refused adds changed nothing (still 2 lines, 3 items)", [still.items.length, still.item_count], [2, 3]);

    console.log("\nUser A: the 2000-rupee rule");
    const big = await updateCartItem(a, sa, good1, 6);
    expect("6 x D0001 is above 2000 and flagged high_value", big.ok && big.cart.high_value, true);

    console.log("\nIsolation between users");
    expect("user B's cart is empty while A has items", (await getCart(b, sb)).items.length, 0);

    console.log("\nConcurrency: 10 simultaneous 'add 1' requests from user B");
    await Promise.all(Array.from({ length: 10 }, () => addToCart(b, sb, good1, 1)));
    const merged = await getCart(b, sb);
    expect("no update was lost: quantity is exactly 10", merged.items[0]?.quantity, 10);

    console.log("\nSwitching restaurants");
    const cleared = await clearCart(a, sa);
    expect("clear_cart empties the cart", [cleared.items.length, cleared.restaurant], [0, null]);
    expect("after clearing, a dish from another restaurant is accepted", code(await addToCart(a, sa, otherRest, 1)), "OK");
    await updateCartItem(a, sa, otherRest, 0);
    expect("removing the last item frees the cart: back to empty", (await getCart(a, sa)).restaurant, null);
    expect("...and R001 can be started again", code(await addToCart(a, sa, good1, 1)), "OK");
  } finally {
    await deleteUser(a.id);
    await deleteUser(b.id);
    console.log("\nDeleted both throwaway users.");
    await closePool();
  }
  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  if (failures > 0) process.exit(1);
}
main().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await closePool(); process.exit(1); });
