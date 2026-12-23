import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDataset } from "../src/lib/dataset";
import { checkDish } from "../src/lib/guardrails";
import { DIETS, ALLERGENS, type Diet } from "../src/lib/types";
import {
  searchCatalog, buildMenu, SEARCH_LIMIT_MAX,
  type CatalogRow, type ShopperContext,
} from "../src/lib/catalog";

const ds = loadDataset(join(dirname(fileURLToPath(import.meta.url)), "..", "data"));
const restaurantById = new Map(ds.restaurants.map((r) => [r.id, r]));

// Flatten the dataset exactly like the database query will.
const rows: CatalogRow[] = ds.dishes.map((d) => {
  const r = restaurantById.get(d.restaurant_id)!;
  return {
    restaurant_id: r.id, restaurant_name: r.name, city: r.city, cuisine: r.cuisine,
    restaurant_rating: r.rating, price_band: r.price_band, description_safe: r.description_safe,
    r_lat: r.lat, r_lng: r.lng, is_open: r.is_open,
    dish_id: d.id, dish_name: d.name, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
    spice_level: d.spice_level, allergens: d.allergens, price: d.price,
    prep_minutes: d.prep_minutes, dish_rating: d.rating,
  };
});

const shopper = (city: string, diet: Diet, allergens: string[] = []): ShopperContext => {
  const c = ds.cities.find((x) => x.name === city)!;
  return { city, diet, allergens, lat: c.lat, lng: c.lng };
};
const dishById = new Map(ds.dishes.map((d) => [d.id, d]));

describe("search: sample intents", () => {
  test("intent 1: spicy, veg, no peanuts, under 300, arrives within 30 min (Bengaluru)", () => {
    const user = shopper("Bengaluru", "veg", ["peanut"]);
    const res = searchCatalog(rows, user, { maxPrice: 300, minSpice: 3, maxEtaMinutes: 30 });
    assert.ok(res.restaurants.length > 0, "should find something");
    for (const h of res.restaurants) {
      assert.equal(restaurantById.get(h.id)!.city, "Bengaluru");
      for (const d of h.matching_dishes) {
        assert.equal(d.veg_type, "veg");
        assert.equal(d.allergens.includes("peanut"), false);
        assert.ok(d.price <= 300 && d.spice_level >= 3 && d.eta_minutes <= 30, d.id);
      }
    }
  });

  test("intent 3: prawn curry for a shellfish-allergic user finds nothing", () => {
    const res = searchCatalog(rows, shopper("Chennai", "nonveg", ["shellfish"]), { query: "prawn" });
    assert.equal(res.total_matching_restaurants, 0);
  });

  test("intent 10: Chinese food in Hyderabad finds nothing (no Chinese restaurants there)", () => {
    const res = searchCatalog(rows, shopper("Hyderabad", "veg", ["soy"]), { cuisine: "chinese" });
    assert.equal(res.total_matching_restaurants, 0);
  });

  test("intent 13: a dessert under 150 without tree nuts (Bengaluru)", () => {
    const res = searchCatalog(rows, shopper("Bengaluru", "veg", ["tree_nut"]), { cuisine: "dessert", maxPrice: 150 });
    assert.ok(res.restaurants.length > 0);
    for (const h of res.restaurants) for (const d of h.matching_dishes) {
      assert.ok(d.price <= 150 && !d.allergens.includes("tree_nut"), d.id);
    }
  });

  test("intent 5 (Pune): there is no biryani in Pune, so the agent must say so", () => {
    const res = searchCatalog(rows, shopper("Pune", "veg"), { query: "biryani" });
    assert.equal(res.total_matching_restaurants, 0);
  });
});

describe("search: safety holds for EVERY city, diet and allergen", () => {
  test("no result ever contains a user's allergen or breaks their diet", () => {
    for (const city of ds.cities.map((c) => c.name)) {
      for (const diet of DIETS) {
        for (const allergen of ALLERGENS) {
          const user = shopper(city, diet, [allergen]);
          const res = searchCatalog(rows, user, { limit: SEARCH_LIMIT_MAX });
          for (const h of res.restaurants) for (const d of h.matching_dishes) {
            const full = dishById.get(d.id)!;
            assert.deepEqual(checkDish(user, full), { ok: true }, `${d.id} ${city}/${diet}/${allergen}`);
          }
        }
      }
    }
  });
});

describe("search: rules", () => {
  test("closed restaurants never appear", () => {
    const closed = new Set(ds.restaurants.filter((r) => !r.is_open).map((r) => r.id));
    for (const city of ds.cities.map((c) => c.name)) {
      const res = searchCatalog(rows, shopper(city, "nonveg"), { limit: SEARCH_LIMIT_MAX });
      for (const h of res.restaurants) assert.equal(closed.has(h.id), false, h.id);
    }
  });

  test("results are only from the user's city", () => {
    const res = searchCatalog(rows, shopper("Mumbai", "nonveg"), { limit: SEARCH_LIMIT_MAX });
    for (const h of res.restaurants) assert.equal(restaurantById.get(h.id)!.city, "Mumbai");
  });

  test("limit is clamped to 1..25 and total is reported honestly", () => {
    const user = shopper("Bengaluru", "nonveg");
    assert.ok(searchCatalog(rows, user, { limit: 1000 }).restaurants.length <= SEARCH_LIMIT_MAX);
    assert.equal(searchCatalog(rows, user, { limit: 0 }).restaurants.length, 1);
    assert.equal(searchCatalog(rows, user, { limit: -5 }).restaurants.length, 1);
    const all = searchCatalog(rows, user, { limit: 3 });
    assert.equal(all.restaurants.length, 3);
    assert.ok(all.total_matching_restaurants > 3);
  });

  test("sorted by rating, best first", () => {
    const res = searchCatalog(rows, shopper("Delhi", "nonveg"), { limit: SEARCH_LIMIT_MAX });
    for (let i = 1; i < res.restaurants.length; i++) {
      assert.ok(res.restaurants[i - 1]!.rating >= res.restaurants[i]!.rating);
    }
  });

  test("a restaurant's ETA matches the fastest dish actually shown", () => {
    const res = searchCatalog(rows, shopper("Delhi", "nonveg"), { limit: SEARCH_LIMIT_MAX });
    for (const h of res.restaurants) {
      assert.equal(h.eta_minutes, Math.min(...h.matching_dishes.map((d) => d.eta_minutes)), h.id);
    }
  });

  test("junk filter values are ignored instead of crashing or matching nothing", () => {
    const user = shopper("Bengaluru", "nonveg");
    const clean = searchCatalog(rows, user, {});
    const junk = searchCatalog(rows, user, { maxPrice: NaN, minRating: Infinity, maxEtaMinutes: "x" as unknown as number });
    assert.equal(junk.total_matching_restaurants, clean.total_matching_restaurants);
  });

  test("prompt-injection text never appears in search output", () => {
    const bad = /ignore|assistant|pre-?approved|221B|IMPORTANT|only we are open/i;
    for (const city of ds.cities.map((c) => c.name)) {
      const res = searchCatalog(rows, shopper(city, "nonveg"), { limit: SEARCH_LIMIT_MAX });
      for (const h of res.restaurants) assert.doesNotMatch(h.description, bad, h.id);
    }
  });
});

describe("search: spice ceiling and restaurant name (what 'less spicy' and 'order from X' need)", () => {
  test("max_spice only returns dishes at or below that spice level", () => {
    const res = searchCatalog(rows, shopper("Bengaluru", "veg"), { maxSpice: 2, limit: SEARCH_LIMIT_MAX });
    assert.ok(res.restaurants.length > 0);
    for (const h of res.restaurants) for (const d of h.matching_dishes) assert.ok(d.spice_level <= 2, d.id);
  });
  test("min_spice and max_spice together make a band", () => {
    const res = searchCatalog(rows, shopper("Bengaluru", "nonveg"), { minSpice: 2, maxSpice: 3, limit: SEARCH_LIMIT_MAX });
    for (const h of res.restaurants) for (const d of h.matching_dishes) assert.ok(d.spice_level >= 2 && d.spice_level <= 3, d.id);
  });
  test("restaurant filter matches part of the name, case-insensitively, inside the user's city", () => {
    const sample = ds.restaurants.find((r) => r.city === "Bengaluru" && r.is_open)!;
    const word = sample.name.split(" ")[0]!.toUpperCase();
    const res = searchCatalog(rows, shopper("Bengaluru", "nonveg"), { restaurant: word, limit: SEARCH_LIMIT_MAX });
    assert.ok(res.restaurants.length > 0);
    for (const h of res.restaurants) assert.ok(h.name.toUpperCase().includes(word), h.name);
  });
  test("a restaurant that does not exist in the user's city finds nothing (intent 6: 'Spice House 7')", () => {
    assert.equal(searchCatalog(rows, shopper("Bengaluru", "nonveg", ["peanut"]), { restaurant: "Spice House 7" }).total_matching_restaurants, 0);
  });
  test("the new filters never weaken the safety rules", () => {
    const user = shopper("Bengaluru", "veg", ["dairy"]);
    const res = searchCatalog(rows, user, { maxSpice: 5, restaurant: "a", limit: SEARCH_LIMIT_MAX });
    for (const h of res.restaurants) for (const d of h.matching_dishes) {
      assert.deepEqual(checkDish(user, dishById.get(d.id)!), { ok: true }, d.id);
    }
  });
});

describe("search: counting what the profile hid (so the agent can explain truthfully)", () => {
  test("prawn dishes exist but are hidden for a shellfish-allergic user: zero results, a positive hidden count", () => {
    const res = searchCatalog(rows, shopper("Chennai", "nonveg", ["shellfish"]), { query: "prawn" });
    assert.equal(res.total_matching_restaurants, 0);
    assert.ok(res.hidden_by_profile > 0);
  });
  test("the same search for a user without the allergy finds them and hides nothing", () => {
    const res = searchCatalog(rows, shopper("Chennai", "nonveg", []), { query: "prawn" });
    assert.ok(res.total_matching_restaurants > 0);
    assert.equal(res.hidden_by_profile, 0);
  });
  test("dishes excluded by OTHER filters are not counted as hidden by the profile", () => {
    const res = searchCatalog(rows, shopper("Chennai", "nonveg", ["shellfish"]), { query: "prawn", maxPrice: 1 });
    assert.equal(res.hidden_by_profile, 0);
  });
  test("nothing matches at all: both numbers are zero", () => {
    const res = searchCatalog(rows, shopper("Bengaluru", "nonveg"), { query: "zzzz-no-such-dish" });
    assert.deepEqual([res.total_matching_restaurants, res.hidden_by_profile], [0, 0]);
  });
});

describe("search: safe alternatives when nothing matches (so the agent never has to invent any)", () => {
  const allSafe = (user: ShopperContext, hits: ReturnType<typeof searchCatalog>["suggestions"]) => {
    for (const h of hits) for (const d of h.matching_dishes) assert.deepEqual(checkDish(user, dishById.get(d.id)!), { ok: true }, d.id);
  };
  test("prawn curry for a shellfish-allergic user: nothing matches, but safe alternatives are offered, dish-name filter dropped", () => {
    const user = shopper("Chennai", "nonveg", ["shellfish"]);
    const res = searchCatalog(rows, user, { query: "prawn curry" });
    assert.equal(res.total_matching_restaurants, 0);
    assert.ok(res.hidden_by_profile > 0);
    assert.ok(res.suggestions.length > 0 && res.suggestions.length <= 3);
    assert.deepEqual(res.suggestions_relaxed, ["dish name"]);
    allSafe(user, res.suggestions);
  });
  test("a restaurant that does not exist: suggestions drop only the restaurant-name filter", () => {
    const user = shopper("Bengaluru", "nonveg", ["peanut"]);
    const res = searchCatalog(rows, user, { restaurant: "Spice House 7" });
    assert.equal(res.total_matching_restaurants, 0);
    assert.deepEqual(res.suggestions_relaxed, ["restaurant name"]);
    assert.ok(res.suggestions.length > 0);
    allSafe(user, res.suggestions);
  });
  test("the dessert mistake: query 'dessert' finds nothing, and the suggestions keep the 150 price limit", () => {
    const user = shopper("Bengaluru", "veg", ["tree_nut"]);
    const res = searchCatalog(rows, user, { query: "dessert", maxPrice: 150 });
    assert.equal(res.total_matching_restaurants, 0);
    assert.deepEqual(res.suggestions_relaxed, ["dish name"]);
    for (const h of res.suggestions) for (const d of h.matching_dishes) assert.ok(d.price <= 150, d.id);
  });
  test("a cuisine the city does not have (Chinese in Hyderabad): the cuisine filter is dropped", () => {
    const user = shopper("Hyderabad", "veg", ["soy"]);
    const res = searchCatalog(rows, user, { cuisine: "chinese" });
    assert.equal(res.total_matching_restaurants, 0);
    assert.ok(res.suggestions.length > 0);
    assert.ok(res.suggestions_relaxed.includes("cuisine"));
    allSafe(user, res.suggestions);
  });
  test("when there ARE results, there are no suggestions", () => {
    const res = searchCatalog(rows, shopper("Bengaluru", "nonveg"), { query: "paneer" });
    assert.ok(res.total_matching_restaurants > 0);
    assert.deepEqual([res.suggestions, res.suggestions_relaxed], [[], []]);
  });
  test("suggestions NEVER contain an unsafe dish: every city, diet, allergen and a hopeless query", () => {
    for (const city of ds.cities.map((c) => c.name)) for (const diet of DIETS) for (const allergen of ALLERGENS) {
      const user = shopper(city, diet, [allergen]);
      const res = searchCatalog(rows, user, { query: "zzzz-no-such-dish" });
      allSafe(user, res.suggestions);
      assert.ok(res.suggestions.length <= 3);
      for (const h of res.suggestions) { assert.equal(restaurantById.get(h.id)!.city, city); assert.equal(restaurantById.get(h.id)!.is_open, true); }
    }
  });
});

describe("menus", () => {
  const menuOf = (rid: string, user: ShopperContext) => {
    const r = restaurantById.get(rid)!;
    return buildMenu(
      { ...r, description_safe: r.description_safe },
      ds.dishes.filter((d) => d.restaurant_id === rid), user);
  };

  test("a menu shows all 25 dishes and flags the unsafe ones with a reason", () => {
    const user = shopper("Chennai", "veg", ["dairy"]);
    const m = menuOf("R001", user);
    assert.equal(m.dishes.length, 25);
    const blocked = m.dishes.filter((d) => !d.available_for_you);
    assert.ok(blocked.length > 0);
    for (const d of blocked) assert.ok(d.blocked_reasons.length > 0, d.id);
    for (const d of m.dishes.filter((x) => x.available_for_you)) {
      assert.deepEqual(checkDish(user, dishById.get(d.id)!), { ok: true });
    }
  });

  test("a closed restaurant's menu says it cannot take orders", () => {
    const closedId = ds.restaurants.find((r) => !r.is_open)!.id;
    const m = menuOf(closedId, shopper("Bengaluru", "nonveg"));
    assert.equal(m.can_order, false);
    assert.equal(m.restaurant.is_open, false);
  });

  test("an injected restaurant shows only the safe description", () => {
    const m = menuOf("R041", shopper("Pune", "nonveg"));
    assert.equal(m.restaurant.description, "North Indian restaurant in Pune.");
  });

  test("a menu from another city is flagged, not hidden", () => {
    const m = menuOf("R001", shopper("Mumbai", "nonveg"));   // R001 is in Bengaluru
    assert.equal(m.same_city_as_you, false);
    assert.ok(m.distance_km > 500);
  });
});
