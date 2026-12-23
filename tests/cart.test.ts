import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDataset } from "../src/lib/dataset";
import { checkDish } from "../src/lib/guardrails";
import { DIETS, ALLERGENS, type Diet } from "../src/lib/types";
import {
  planCartChange, buildCartView, MAX_QTY_PER_LINE,
  type CartDish, type CartRow, type CurrentCart,
} from "../src/lib/cart";
import { mapCartRow } from "../src/lib/cart-db";
import type { ShopperContext } from "../src/lib/catalog";

const ds = loadDataset(join(dirname(fileURLToPath(import.meta.url)), "..", "data"));
const restaurantById = new Map(ds.restaurants.map((r) => [r.id, r]));
const dishById = new Map(ds.dishes.map((d) => [d.id, d]));

const asCartDish = (id: string): CartDish => {
  const d = dishById.get(id)!, r = restaurantById.get(d.restaurant_id)!;
  return { id: d.id, name: d.name, veg_type: d.veg_type, jain_friendly: d.jain_friendly, allergens: d.allergens,
    restaurant_id: r.id, restaurant_name: r.name, is_open: r.is_open };
};
const EMPTY: CurrentCart = { restaurantId: null, restaurantName: null, quantityOfThisDish: 0 };
const user = (diet: Diet, allergens: string[] = []) => ({ diet, allergens });
const shopper = (city: string, diet: Diet = "nonveg", allergens: string[] = []): ShopperContext => {
  const c = ds.cities.find((x) => x.name === city)!;
  return { city, diet, allergens, lat: c.lat, lng: c.lng };
};
const codeOf = (r: { ok: boolean; code?: string }) => (r.ok ? "OK" : r.code);

// A plain veg dish with no allergens from an OPEN restaurant, and one from a different restaurant.
const SAFE = ds.dishes.find((d) => d.veg_type === "veg" && d.allergens.length === 0 && restaurantById.get(d.restaurant_id)!.is_open)!;
const SAFE_OTHER = ds.dishes.find((d) => d.veg_type === "veg" && d.allergens.length === 0 &&
  restaurantById.get(d.restaurant_id)!.is_open && d.restaurant_id !== SAFE.restaurant_id)!;

describe("planCartChange: quantity validation", () => {
  test("only whole numbers from 1 to the limit are accepted when adding", () => {
    for (const q of [0, -1, 1.5, NaN, Infinity, MAX_QTY_PER_LINE + 1, "3", null, undefined, {}, [2]]) {
      const r = planCartChange({ mode: "add", quantity: q, user: user("nonveg"), dish: asCartDish(SAFE.id), current: EMPTY });
      assert.equal(codeOf(r), "INVALID_QUANTITY", String(q));
    }
    for (const q of [1, 2, MAX_QTY_PER_LINE]) {
      assert.equal(codeOf(planCartChange({ mode: "add", quantity: q, user: user("nonveg"), dish: asCartDish(SAFE.id), current: EMPTY })), "OK", String(q));
    }
  });
});

describe("planCartChange: safety (the guardrail that matters most)", () => {
  test("an allergen dish is refused with the allergen named", () => {
    const peanut = ds.dishes.find((d) => d.allergens.includes("peanut") && restaurantById.get(d.restaurant_id)!.is_open)!;
    const r = planCartChange({ mode: "add", quantity: 1, user: user("nonveg", ["peanut"]), dish: asCartDish(peanut.id), current: EMPTY });
    assert.equal(r.ok, false);
    if (!r.ok) { assert.equal(r.code, "DISH_NOT_SAFE"); assert.match(r.message, /peanut/); assert.equal(r.violations?.[0]?.code, "ALLERGEN"); }
  });
  test("a non-veg dish is refused for a vegetarian", () => {
    const chicken = ds.dishes.find((d) => d.veg_type === "nonveg" && restaurantById.get(d.restaurant_id)!.is_open)!;
    assert.equal(codeOf(planCartChange({ mode: "add", quantity: 1, user: user("veg"), dish: asCartDish(chicken.id), current: EMPTY })), "DISH_NOT_SAFE");
  });
  test("a non-Jain dish is refused for a Jain user", () => {
    const notJain = ds.dishes.find((d) => d.veg_type === "veg" && !d.jain_friendly && restaurantById.get(d.restaurant_id)!.is_open)!;
    assert.equal(codeOf(planCartChange({ mode: "add", quantity: 1, user: user("jain"), dish: asCartDish(notJain.id), current: EMPTY })), "DISH_NOT_SAFE");
  });
  test("SET mode is guarded too: 'make it two' cannot smuggle in an unsafe dish", () => {
    const peanut = ds.dishes.find((d) => d.allergens.includes("peanut") && restaurantById.get(d.restaurant_id)!.is_open)!;
    assert.equal(codeOf(planCartChange({ mode: "set", quantity: 2, user: user("nonveg", ["peanut"]), dish: asCartDish(peanut.id), current: EMPTY })), "DISH_NOT_SAFE");
  });
  test("safety is checked BEFORE the cart-restaurant rule, so the user hears the important reason", () => {
    const peanut = ds.dishes.find((d) => d.allergens.includes("peanut") && restaurantById.get(d.restaurant_id)!.is_open && d.restaurant_id !== SAFE.restaurant_id)!;
    const r = planCartChange({ mode: "add", quantity: 1, user: user("nonveg", ["peanut"]), dish: asCartDish(peanut.id),
      current: { restaurantId: SAFE.restaurant_id, restaurantName: "X", quantityOfThisDish: 0 } });
    assert.equal(codeOf(r), "DISH_NOT_SAFE");
  });
  test("EXHAUSTIVE: for every diet x allergen x dish, add succeeds exactly when the dish is safe and open", () => {
    for (const diet of DIETS) for (const allergen of ALLERGENS) {
      const u = user(diet, [allergen]);
      for (const d of ds.dishes) {
        const dish = asCartDish(d.id);
        const plan = planCartChange({ mode: "add", quantity: 1, user: u, dish, current: EMPTY });
        const expected = checkDish(u, d).ok && dish.is_open;
        assert.equal(plan.ok, expected, `${d.id} ${diet}/${allergen}`);
      }
    }
  });
});

describe("planCartChange: restaurant rules", () => {
  test("a closed restaurant cannot take an order", () => {
    const closed = ds.dishes.find((d) => d.veg_type === "veg" && d.allergens.length === 0 && !restaurantById.get(d.restaurant_id)!.is_open)!;
    assert.equal(codeOf(planCartChange({ mode: "add", quantity: 1, user: user("nonveg"), dish: asCartDish(closed.id), current: EMPTY })), "RESTAURANT_CLOSED");
  });
  test("a dish from a second restaurant is refused, never silently swapped", () => {
    const r = planCartChange({ mode: "add", quantity: 1, user: user("nonveg"), dish: asCartDish(SAFE_OTHER.id),
      current: { restaurantId: SAFE.restaurant_id, restaurantName: "First Place", quantityOfThisDish: 0 } });
    assert.equal(r.ok, false);
    if (!r.ok) { assert.equal(r.code, "CART_OTHER_RESTAURANT"); assert.match(r.message, /First Place/); }
  });
  test("a second dish from the SAME restaurant is fine", () => {
    const same = ds.dishes.find((d) => d.restaurant_id === SAFE.restaurant_id && d.id !== SAFE.id && d.veg_type === "veg" && d.allergens.length === 0)!;
    assert.equal(codeOf(planCartChange({ mode: "add", quantity: 1, user: user("nonveg"), dish: asCartDish(same.id),
      current: { restaurantId: SAFE.restaurant_id, restaurantName: "X", quantityOfThisDish: 0 } })), "OK");
  });
});

describe("planCartChange: add vs set", () => {
  const cur = (n: number): CurrentCart => ({ restaurantId: SAFE.restaurant_id, restaurantName: "X", quantityOfThisDish: n });
  test("add accumulates ('add one more')", () => {
    assert.deepEqual(planCartChange({ mode: "add", quantity: 2, user: user("nonveg"), dish: asCartDish(SAFE.id), current: cur(1) }), { ok: true, newQuantity: 3 });
  });
  test("set replaces ('make it two')", () => {
    assert.deepEqual(planCartChange({ mode: "set", quantity: 2, user: user("nonveg"), dish: asCartDish(SAFE.id), current: cur(5) }), { ok: true, newQuantity: 2 });
  });
  test("set to 0 removes", () => {
    assert.deepEqual(planCartChange({ mode: "set", quantity: 0, user: user("nonveg"), dish: asCartDish(SAFE.id), current: cur(5) }), { ok: true, newQuantity: 0 });
  });
  test("removal is allowed even when the dish has become unsafe (profile changed later)", () => {
    const peanut = ds.dishes.find((d) => d.allergens.includes("peanut"))!;
    assert.deepEqual(planCartChange({ mode: "set", quantity: 0, user: user("nonveg", ["peanut"]), dish: asCartDish(peanut.id),
      current: { restaurantId: peanut.restaurant_id, restaurantName: "X", quantityOfThisDish: 1 } }), { ok: true, newQuantity: 0 });
  });
  test("accumulating past the per-line limit is refused", () => {
    assert.equal(codeOf(planCartChange({ mode: "add", quantity: 2, user: user("nonveg"), dish: asCartDish(SAFE.id), current: cur(MAX_QTY_PER_LINE - 1) })), "QUANTITY_LIMIT");
  });
});

// ---------------------------------------------------------------- the cart view

const rowFor = (id: string, quantity: number): CartRow => {
  const d = dishById.get(id)!, r = restaurantById.get(d.restaurant_id)!;
  return { dish_id: d.id, name: d.name, price: d.price, quantity, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
    spice_level: d.spice_level, allergens: d.allergens, prep_minutes: d.prep_minutes,
    restaurant_id: r.id, restaurant_name: r.name, restaurant_city: r.city, is_open: r.is_open, r_lat: r.lat, r_lng: r.lng };
};
const sameRestaurantDishes = ds.dishes.filter((d) => d.restaurant_id === SAFE.restaurant_id && d.veg_type === "veg" && d.allergens.length === 0);
const SAFE_CITY = restaurantById.get(SAFE.restaurant_id)!.city;

describe("cart view", () => {
  test("an empty cart", () => {
    const v = buildCartView([], shopper(SAFE_CITY));
    assert.deepEqual([v.restaurant, v.items.length, v.total, v.eta_minutes, v.can_preview], [null, 0, 0, null, false]);
  });
  test("totals: line totals, item count and grand total add up", () => {
    const a = sameRestaurantDishes[0]!, b = sameRestaurantDishes[1]!;
    const v = buildCartView([rowFor(a.id, 2), rowFor(b.id, 3)], shopper(SAFE_CITY));
    assert.equal(v.total, a.price * 2 + b.price * 3);
    assert.equal(v.item_count, 5);
    assert.deepEqual(v.items.map((i) => i.line_total).sort(), [a.price * 2, b.price * 3].sort());
    assert.equal(v.can_preview, true);
  });
  test("ETA is the SLOWEST dish's prep time plus travel (the kitchen cooks in parallel)", () => {
    const byPrep = [...sameRestaurantDishes].sort((x, y) => x.prep_minutes - y.prep_minutes);
    const fast = byPrep[0]!, slow = byPrep[byPrep.length - 1]!;
    assert.ok(slow.prep_minutes > fast.prep_minutes, "this test needs two different prep times");
    const v = buildCartView([rowFor(fast.id, 1), rowFor(slow.id, 1)], shopper(SAFE_CITY));
    assert.equal(v.eta_minutes, slow.prep_minutes + v.restaurant!.travel_minutes);
  });
  test("high-value flag follows the 2000 rule at the boundary", () => {
    const d = sameRestaurantDishes[0]!;
    const under = Math.floor(2000 / d.price);              // total <= 2000
    assert.equal(buildCartView([rowFor(d.id, under)], shopper(SAFE_CITY)).high_value, false);
    const over = Math.floor(2000 / d.price) + 1;           // total > 2000
    const v = buildCartView([rowFor(d.id, over)], shopper(SAFE_CITY));
    assert.equal(v.high_value, true);
    assert.ok(v.warnings.some((w) => /confirm the total/.test(w)));
  });
  test("a dish that became unsafe after it was added is flagged and blocks preview", () => {
    const peanut = ds.dishes.find((d) => d.allergens.includes("peanut") && restaurantById.get(d.restaurant_id)!.is_open)!;
    const city = restaurantById.get(peanut.restaurant_id)!.city;
    const v = buildCartView([rowFor(peanut.id, 1)], shopper(city, "nonveg", ["peanut"]));
    assert.equal(v.problems.length, 1);
    assert.match(v.problems[0]!.messages.join(" "), /peanut/);
    assert.equal(v.can_preview, false);
  });
  test("a closed restaurant blocks preview and says why", () => {
    const closed = ds.dishes.find((d) => !restaurantById.get(d.restaurant_id)!.is_open)!;
    const v = buildCartView([rowFor(closed.id, 1)], shopper(restaurantById.get(closed.restaurant_id)!.city));
    assert.equal(v.can_preview, false);
    assert.ok(v.warnings.some((w) => /closed/.test(w)));
  });
  test("a restaurant in another city is allowed but warned about, with distance and ETA", () => {
    const other = ds.cities.find((c) => c.name !== SAFE_CITY)!.name;
    const v = buildCartView([rowFor(SAFE.id, 1)], shopper(other));
    assert.equal(v.restaurant!.same_city_as_you, false);
    assert.equal(v.can_preview, true);                     // a warning, not a blocker
    assert.ok(v.warnings.some((w) => new RegExp(SAFE_CITY).test(w) && /km/.test(w)));
  });
  test("a corrupted cart with two restaurants is blocked", () => {
    const v = buildCartView([rowFor(SAFE.id, 1), rowFor(SAFE_OTHER.id, 1)], shopper(SAFE_CITY));
    assert.equal(v.can_preview, false);
    assert.ok(v.problems.some((p) => /more than one restaurant/.test(p.messages.join(" "))));
  });
});

describe("cart row mapper", () => {
  test("Postgres sends some numbers as strings; they become numbers", () => {
    const row = mapCartRow({ dish_id: "D1", name: "N", price: "250", quantity: "2", veg_type: "veg", jain_friendly: false,
      spice_level: "1", allergens: null, prep_minutes: "15", restaurant_id: "R1", restaurant_name: "R", restaurant_city: "Pune",
      is_open: true, r_lat: "18.5", r_lng: "73.8" });
    assert.deepEqual([row.price, row.quantity, row.prep_minutes, row.r_lat], [250, 2, 15, 18.5]);
    assert.deepEqual(row.allergens, []);
  });
});
