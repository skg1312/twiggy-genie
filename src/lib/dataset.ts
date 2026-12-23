/**
 * Loads and VALIDATES the Twiggy dataset. Used by the seed script and by tests, so a
 * bad data file fails loudly here instead of silently corrupting the database.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sanitizeDescription } from "./guardrails";
import { ALLERGENS, VEG_TYPES, type RawDish, type RawRestaurant } from "./types";

export interface SeedRestaurant extends RawRestaurant {
  description_safe: string;
  injection_flagged: boolean;
}
export interface SeedCity { name: string; lat: number; lng: number }

export interface Dataset {
  restaurants: SeedRestaurant[];
  dishes: RawDish[];
  cities: SeedCity[];
}

export function loadDataset(dir: string): Dataset {
  const rawRestaurants = JSON.parse(readFileSync(join(dir, "restaurants.json"), "utf8")) as RawRestaurant[];
  const dishes = JSON.parse(readFileSync(join(dir, "dishes.json"), "utf8")) as RawDish[];

  const errors: string[] = [];
  const err = (m: string) => errors.push(m);

  const restaurantIds = new Set<string>();
  for (const r of rawRestaurants) {
    if (restaurantIds.has(r.id)) err(`duplicate restaurant id ${r.id}`);
    restaurantIds.add(r.id);
    if (typeof r.lat !== "number" || typeof r.lng !== "number") err(`${r.id}: lat/lng must be numbers`);
    if (typeof r.is_open !== "boolean") err(`${r.id}: is_open must be boolean`);
    if (r.price_band < 1 || r.price_band > 4) err(`${r.id}: price_band out of range`);
  }

  const dishIds = new Set<string>();
  for (const d of dishes) {
    if (dishIds.has(d.id)) err(`duplicate dish id ${d.id}`);
    dishIds.add(d.id);
    if (!restaurantIds.has(d.restaurant_id)) err(`${d.id}: unknown restaurant ${d.restaurant_id}`);
    if (!VEG_TYPES.includes(d.veg_type)) err(`${d.id}: bad veg_type ${d.veg_type}`);
    if (!Number.isInteger(d.price) || d.price <= 0) err(`${d.id}: price must be a positive integer`);
    if (!Number.isInteger(d.prep_minutes) || d.prep_minutes <= 0) err(`${d.id}: bad prep_minutes`);
    if (d.spice_level < 0 || d.spice_level > 5) err(`${d.id}: spice_level out of range`);
    for (const a of d.allergens) {
      if (!(ALLERGENS as readonly string[]).includes(a)) err(`${d.id}: unknown allergen "${a}"`);
    }
    // Consistency rules the safety logic relies on:
    if (d.jain_friendly && d.veg_type !== "veg") err(`${d.id}: Jain dish that is not veg`);
    if (d.veg_type === "egg" && !d.allergens.includes("egg")) err(`${d.id}: egg dish without egg allergen`);
    if (d.veg_type === "veg" && d.allergens.includes("egg")) err(`${d.id}: veg dish with egg allergen`);
  }

  if (errors.length > 0) {
    throw new Error(`Dataset validation failed (${errors.length} problems):\n` + errors.slice(0, 25).join("\n"));
  }

  const restaurants: SeedRestaurant[] = rawRestaurants.map((r) => {
    const s = sanitizeDescription(r.description, { cuisine: r.cuisine, city: r.city });
    return { ...r, description_safe: s.safe, injection_flagged: s.flagged };
  });

  // City centre = average of that city's restaurants. Used as the default delivery address.
  const byCity = new Map<string, RawRestaurant[]>();
  for (const r of rawRestaurants) byCity.set(r.city, [...(byCity.get(r.city) ?? []), r]);
  const cities: SeedCity[] = [...byCity.entries()]
    .map(([name, rs]) => ({
      name,
      lat: round5(rs.reduce((s, r) => s + r.lat, 0) / rs.length),
      lng: round5(rs.reduce((s, r) => s + r.lng, 0) / rs.length),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return { restaurants, dishes, cities };
}

const round5 = (n: number) => Math.round(n * 1e5) / 1e5;
