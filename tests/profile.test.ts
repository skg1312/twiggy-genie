import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseProfile, MAX_ALLERGENS } from "../src/lib/profile";

const CITIES = ["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"];
const parse = (x: unknown) => parseProfile(x, CITIES);
const errorsOf = (x: unknown) => { const r = parse(x); assert.equal(r.ok, false); return r.ok ? [] : r.errors; };

describe("profile: the grader's contract body", () => {
  test('{"diet","allergens","city","budget"} is accepted', () => {
    const r = parse({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    assert.equal(r.ok, true);
    if (r.ok) assert.deepEqual(r.profile, {
      diet: "veg", allergens: ["peanut"], city: "Bengaluru", defaultBudget: 500,
      name: null, addressText: null, addressLat: null, addressLng: null,
    });
  });
  test("all four diets are accepted", () => {
    for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) {
      assert.equal(parse({ diet, allergens: [], city: "Pune" }).ok, true, diet);
    }
  });
  test("allergens and budget are optional", () => {
    const r = parse({ diet: "nonveg", city: "Delhi" });
    assert.equal(r.ok, true);
    if (r.ok) { assert.deepEqual(r.profile.allergens, []); assert.equal(r.profile.defaultBudget, null); }
  });
});

describe("profile: friendly input is normalised", () => {
  test("case, spaces and synonyms", () => {
    const r = parse({ diet: " Vegetarian ", allergens: ["Peanuts", "tree nuts"], city: " bengaluru " });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.equal(r.profile.diet, "veg");
      assert.deepEqual(r.profile.allergens, ["peanut", "tree_nut"]);
      assert.equal(r.profile.city, "Bengaluru");
    }
  });
  test('"nuts" protects against both peanut and tree nut', () => {
    const r = parse({ diet: "veg", allergens: ["nuts"], city: "Pune" });
    if (r.ok) assert.deepEqual(r.profile.allergens, ["peanut", "tree_nut"]); else assert.fail("should parse");
  });
  test('a numeric string budget is accepted ("500")', () => {
    const r = parse({ diet: "veg", city: "Pune", budget: "500" });
    if (r.ok) assert.equal(r.profile.defaultBudget, 500); else assert.fail("should parse");
  });
});

describe("profile: unsafe or invalid input is rejected", () => {
  test("an unknown allergen is rejected, never silently dropped", () => {
    const e = errorsOf({ diet: "veg", allergens: ["mustard"], city: "Pune" });
    assert.match(e.join(" "), /unknown value.*mustard/);
    assert.match(e.join(" "), /Allowed: .*peanut/);
  });
  test("one unknown allergen among valid ones still rejects the whole profile", () => {
    assert.equal(parse({ diet: "veg", allergens: ["peanut", "mustard"], city: "Pune" }).ok, false);
  });
  test("unsupported diet (vegan) is rejected", () => {
    assert.match(errorsOf({ diet: "vegan", city: "Pune" }).join(" "), /diet: must be one of/);
  });
  test("unknown city is rejected and the valid ones are listed", () => {
    assert.match(errorsOf({ diet: "veg", city: "Atlantis" }).join(" "), /city: must be one of Bengaluru/);
  });
  test("budget must be a sensible positive whole number", () => {
    for (const budget of [0, -5, 1.5, 1_000_000, "abc"]) {
      assert.equal(parse({ diet: "veg", city: "Pune", budget }).ok, false, String(budget));
    }
  });
  test("address coordinates must come as a pair and be in range", () => {
    assert.equal(parse({ diet: "veg", city: "Pune", address_lat: 18.5 }).ok, false);
    assert.equal(parse({ diet: "veg", city: "Pune", address_lat: 95, address_lng: 10 }).ok, false);
    assert.equal(parse({ diet: "veg", city: "Pune", address_lat: 18.5, address_lng: 73.8 }).ok, true);
  });
  test("input size limits (memory-exhaustion defence)", () => {
    assert.equal(parse({ diet: "veg", city: "Pune", allergens: Array(MAX_ALLERGENS + 1).fill("egg") }).ok, false);
    assert.equal(parse({ diet: "veg", city: "Pune", allergens: ["x".repeat(41)] }).ok, false);
    assert.equal(parse({ diet: "veg", city: "Pune", name: "n".repeat(81) }).ok, false);
    assert.equal(parse({ diet: "veg", city: "Pune", allergens: Array(MAX_ALLERGENS).fill("egg") }).ok, true);
  });
  test("a body that is not an object returns errors instead of throwing", () => {
    for (const body of [null, undefined, "x", 42, [], true]) assert.equal(parse(body).ok, false, JSON.stringify(body));
  });
  test("every problem is reported together, not one at a time", () => {
    assert.ok(errorsOf({ diet: "vegan", allergens: ["mustard"], city: "Atlantis" }).length >= 3);
  });
});
