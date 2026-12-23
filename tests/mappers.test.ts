import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mapCatalogRow, mapMenuDish, mapMenuRestaurant } from "../src/lib/catalog-db";

// Postgres returns NUMERIC columns (ratings) as STRINGS. These tests pin that conversion.
describe("database row mappers", () => {
  test("catalog row: numeric strings become numbers", () => {
    const row = mapCatalogRow({
      restaurant_id: "R001", restaurant_name: "X", city: "Pune", cuisine: "Chinese",
      restaurant_rating: "4.3", price_band: 2, description_safe: "ok",
      r_lat: 18.5, r_lng: "73.8", is_open: true,
      dish_id: "D1", dish_name: "Noodles", veg_type: "veg", jain_friendly: false,
      spice_level: 3, allergens: ["soy"], price: "250", prep_minutes: 15, dish_rating: "4.0",
    });
    assert.equal(row.restaurant_rating, 4.3);
    assert.equal(row.dish_rating, 4);
    assert.equal(row.price, 250);
    assert.equal(row.r_lng, 73.8);
    assert.equal(typeof row.restaurant_rating, "number");
  });
  test("a missing allergen array becomes an empty array, not null", () => {
    const row = mapCatalogRow({ allergens: null, restaurant_rating: "4", price_band: 1, r_lat: 1, r_lng: 1,
      is_open: true, spice_level: 0, price: 1, prep_minutes: 1, dish_rating: "1" });
    assert.deepEqual(row.allergens, []);
  });
  test("is_open is only true for a real boolean true", () => {
    const base = { restaurant_rating: "4", price_band: 1, r_lat: 1, r_lng: 1, spice_level: 0, price: 1, prep_minutes: 1, dish_rating: "1" };
    assert.equal(mapCatalogRow({ ...base, is_open: true }).is_open, true);
    assert.equal(mapCatalogRow({ ...base, is_open: false }).is_open, false);
    assert.equal(mapCatalogRow({ ...base, is_open: "false" }).is_open, false);
    assert.equal(mapCatalogRow({ ...base, is_open: null }).is_open, false);
  });
  test("menu restaurant and dish rows convert numbers too", () => {
    const r = mapMenuRestaurant({ id: "R1", name: "N", city: "Pune", cuisine: "C", rating: "3.9", price_band: "2",
      description_safe: "d", open_hours: "10-22", is_open: true, lat: "18.5", lng: "73.8" });
    assert.equal(r.rating, 3.9); assert.equal(r.price_band, 2); assert.equal(r.lat, 18.5);
    const d = mapMenuDish({ id: "D1", name: "N", veg_type: "egg", jain_friendly: false, spice_level: "2",
      allergens: ["egg"], price: "99", prep_minutes: "12", rating: "4.5" });
    assert.equal(d.price, 99); assert.equal(d.rating, 4.5); assert.equal(d.prep_minutes, 12);
  });
});
