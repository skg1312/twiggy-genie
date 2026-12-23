/**
 * Catalogue logic: restaurant search and menus. Pure functions: they take rows that were
 * already loaded from the database, so every rule can be tested against the real dataset
 * without a database connection.
 *
 * SAFETY: search and menus apply the user's diet and allergens THEMSELVES (through
 * checkDish), so unsafe dishes are never offered. add_to_cart checks again later:
 * two independent layers.
 */
import { checkDish } from "./guardrails";
import { etaMinutes, haversineKm, travelMinutes, type Point } from "./geo";
import type { Diet, VegType } from "./types";

// ------------------------------------------------------------------ types

/** Who is shopping: their diet, allergens, and where food is delivered. */
export interface ShopperContext extends Point {
  diet: Diet;
  allergens: string[];
  city: string;
}

/** One dish joined with its restaurant: the flat shape of the database query. */
export interface CatalogRow {
  restaurant_id: string; restaurant_name: string; city: string; cuisine: string;
  restaurant_rating: number; price_band: number;
  description_safe: string;                       // never the raw description
  r_lat: number; r_lng: number; is_open: boolean;
  dish_id: string; dish_name: string; veg_type: VegType; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; dish_rating: number;
}

export interface SearchFilters {
  cuisine?: string;
  vegOnly?: boolean;        // only dishes that are strictly vegetarian
  maxPrice?: number;        // per dish, in rupees
  minRating?: number;       // restaurant rating
  maxEtaMinutes?: number;   // prep + travel
  minSpice?: number;        // 0..5
  maxSpice?: number;        // 0..5 ("less spicy")
  restaurant?: string;      // text in the RESTAURANT name
  query?: string;           // text in the dish name
  limit?: number;
}

export interface DishView {
  id: string; name: string; veg_type: VegType; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number;
  rating: number; eta_minutes: number;
}

export interface RestaurantHit {
  id: string; name: string; cuisine: string; rating: number; price_band: number;
  description: string; distance_km: number; travel_minutes: number;
  eta_minutes: number;              // of the fastest dish SHOWN in matching_dishes
  matching_dish_count: number;
  matching_dishes: DishView[];      // best few, not all
}

export interface SearchResponse {
  total_matching_restaurants: number;
  restaurants: RestaurantHit[];
  /** Dishes that matched every filter but were hidden because they conflict with the user's diet or allergens. */
  hidden_by_profile: number;
  /**
   * Only when nothing matched: the closest SAFE alternatives, found by dropping the least essential
   * filters. Returned by the server so the agent never has to invent alternatives.
   */
  suggestions: RestaurantHit[];
  /** Plain-English names of the filters that were dropped to find the suggestions. */
  suggestions_relaxed: string[];
}

export const SEARCH_LIMIT_DEFAULT = 10;
export const SEARCH_LIMIT_MAX = 25;
export const DISHES_PER_RESTAURANT = 3;

// ------------------------------------------------------------------ helpers

const round1 = (n: number) => Math.round(n * 10) / 10;
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/** Clean untrusted filter input: drop junk, lowercase text, clamp the limit. */
export function normalizeFilters(f: SearchFilters) {
  return {
    cuisine: f.cuisine?.trim().toLowerCase() || undefined,
    query: f.query?.trim().toLowerCase().slice(0, 100) || undefined,
    vegOnly: f.vegOnly === true,
    maxPrice: finite(f.maxPrice) ? f.maxPrice : undefined,
    minRating: finite(f.minRating) ? f.minRating : undefined,
    maxEtaMinutes: finite(f.maxEtaMinutes) ? f.maxEtaMinutes : undefined,
    minSpice: finite(f.minSpice) ? f.minSpice : undefined,
    maxSpice: finite(f.maxSpice) ? f.maxSpice : undefined,
    restaurant: f.restaurant?.trim().toLowerCase().slice(0, 100) || undefined,
    limit: Math.min(SEARCH_LIMIT_MAX, Math.max(1, Math.floor(finite(f.limit) ? f.limit : SEARCH_LIMIT_DEFAULT))),
  };
}

/** "dessert" should find "Desserts"; "indian" finds both North and South Indian. */
const cuisineMatches = (restaurantCuisine: string, wanted: string) => {
  const rc = restaurantCuisine.toLowerCase();
  return rc.includes(wanted) || wanted.includes(rc);
};

// ------------------------------------------------------------------ search

type NormalizedFilters = ReturnType<typeof normalizeFilters>;

/** The search itself: filters, the safety gate, grouping and sorting. No limit applied, no suggestions. */
function searchCore(rows: CatalogRow[], user: ShopperContext, f: NormalizedFilters): { hits: RestaurantHit[]; hidden: number } {
  const groups = new Map<string, { hit: RestaurantHit; dishes: DishView[] }>();
  let hiddenByProfile = 0;

  for (const r of rows) {
    if (!r.is_open) continue;                                   // closed restaurants never appear
    if (r.city !== user.city) continue;                         // search is for the user's city
    if (f.cuisine && !cuisineMatches(r.cuisine, f.cuisine)) continue;
    if (f.minRating !== undefined && r.restaurant_rating < f.minRating) continue;
    if (f.vegOnly && r.veg_type !== "veg") continue;
    if (f.maxPrice !== undefined && r.price > f.maxPrice) continue;
    if (f.minSpice !== undefined && r.spice_level < f.minSpice) continue;
    if (f.maxSpice !== undefined && r.spice_level > f.maxSpice) continue;
    if (f.restaurant && !r.restaurant_name.toLowerCase().includes(f.restaurant)) continue;
    if (f.query && !r.dish_name.toLowerCase().includes(f.query)) continue;

    const km = haversineKm(user, { lat: r.r_lat, lng: r.r_lng });
    const eta = etaMinutes(r.prep_minutes, km);
    if (f.maxEtaMinutes !== undefined && eta > f.maxEtaMinutes) continue;

    // The safety gate: diet + allergens. Unsafe dishes are never returned; we only COUNT them,
    // so the agent can truthfully say "dishes like that exist but are not safe for you".
    const safe = checkDish(user, {
      id: r.dish_id, name: r.dish_name, veg_type: r.veg_type,
      jain_friendly: r.jain_friendly, allergens: r.allergens,
    });
    if (!safe.ok) { hiddenByProfile++; continue; }

    let g = groups.get(r.restaurant_id);
    if (!g) {
      g = {
        dishes: [],
        hit: {
          id: r.restaurant_id, name: r.restaurant_name, cuisine: r.cuisine,
          rating: r.restaurant_rating, price_band: r.price_band, description: r.description_safe,
          distance_km: round1(km), travel_minutes: travelMinutes(km),
          eta_minutes: eta, matching_dish_count: 0, matching_dishes: [],
        },
      };
      groups.set(r.restaurant_id, g);
    }
    g.dishes.push({
      id: r.dish_id, name: r.dish_name, veg_type: r.veg_type, jain_friendly: r.jain_friendly,
      spice_level: r.spice_level, allergens: r.allergens, price: r.price,
      prep_minutes: r.prep_minutes, rating: r.dish_rating, eta_minutes: eta,
    });
  }

  const hits: RestaurantHit[] = [...groups.values()].map(({ hit, dishes }) => {
    dishes.sort((a, b) => b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id));
    const shown = dishes.slice(0, DISHES_PER_RESTAURANT);
    return {
      ...hit,
      // Computed from the dishes we actually show, so the number never contradicts them.
      eta_minutes: Math.min(...shown.map((d) => d.eta_minutes)),
      matching_dish_count: dishes.length,
      matching_dishes: shown,
    };
  });
  hits.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes || a.id.localeCompare(b.id));
  return { hits, hidden: hiddenByProfile };
}

/** The filters in a normalized set that are actually switched on, in plain English. */
const FILTER_LABELS: [keyof NormalizedFilters, string][] = [
  ["query", "dish name"], ["restaurant", "restaurant name"], ["cuisine", "cuisine"], ["vegOnly", "vegetarian-only"],
  ["maxPrice", "price limit"], ["minRating", "minimum rating"], ["maxEtaMinutes", "delivery time"],
  ["minSpice", "minimum spice"], ["maxSpice", "maximum spice"],
];
const isOn = (f: NormalizedFilters, key: keyof NormalizedFilters) => (key === "vegOnly" ? f.vegOnly === true : f[key] !== undefined);

/** Switches the named filters off. */
function without(f: NormalizedFilters, keys: (keyof NormalizedFilters)[]): NormalizedFilters {
  const copy: Record<string, unknown> = { ...f };
  for (const k of keys) copy[k] = k === "vegOnly" ? false : undefined;
  return copy as NormalizedFilters;
}

/**
 * Relaxation ladder, used only when nothing matched: first drop the dish-name and restaurant-name
 * text filters (the most likely to be a wrong guess), then everything. Safety is NEVER relaxed:
 * every suggestion still passes the diet and allergen gate, and still must be open and in the city.
 */
const LADDER: (keyof NormalizedFilters)[][] = [
  ["query", "restaurant"],
  ["query", "restaurant", "cuisine", "vegOnly", "maxPrice", "minRating", "maxEtaMinutes", "minSpice", "maxSpice"],
];

export function searchCatalog(rows: CatalogRow[], user: ShopperContext, filters: SearchFilters = {}): SearchResponse {
  const f = normalizeFilters(filters);
  const { hits, hidden } = searchCore(rows, user, f);

  let suggestions: RestaurantHit[] = [];
  let relaxed: string[] = [];
  if (hits.length === 0) {
    for (const drop of LADDER) {
      const active = FILTER_LABELS.filter(([k]) => drop.includes(k) && isOn(f, k));
      if (active.length === 0) continue;                       // this step would change nothing
      const alt = searchCore(rows, user, without(f, drop));
      if (alt.hits.length > 0) {
        suggestions = alt.hits.slice(0, 3);
        relaxed = active.map(([, label]) => label);
        break;
      }
    }
  }

  return {
    total_matching_restaurants: hits.length,
    restaurants: hits.slice(0, f.limit),
    hidden_by_profile: hidden,
    suggestions,
    suggestions_relaxed: relaxed,
  };
}

// ------------------------------------------------------------------ menus

export interface MenuRestaurantRow {
  id: string; name: string; city: string; cuisine: string; rating: number; price_band: number;
  description_safe: string; open_hours: string; is_open: boolean; lat: number; lng: number;
}
export interface MenuDishRow {
  id: string; name: string; veg_type: VegType; jain_friendly: boolean; spice_level: number;
  allergens: string[]; price: number; prep_minutes: number; rating: number;
}

export interface MenuDishView extends DishView {
  available_for_you: boolean;       // false => do NOT add to cart
  blocked_reasons: string[];        // plain-English reasons, safe to show the user
}

export interface MenuView {
  restaurant: {
    id: string; name: string; cuisine: string; rating: number; price_band: number;
    description: string; open_hours: string; is_open: boolean;
  };
  can_order: boolean;               // false when the restaurant is closed
  same_city_as_you: boolean;
  distance_km: number;
  travel_minutes: number;
  dishes: MenuDishView[];
}

/**
 * The full menu. Unlike search, unsafe dishes are SHOWN but flagged, with the reason, so
 * the agent can say "that contains shellfish" instead of pretending the dish does not exist.
 */
export function buildMenu(restaurant: MenuRestaurantRow, dishes: MenuDishRow[], user: ShopperContext): MenuView {
  const km = haversineKm(user, { lat: restaurant.lat, lng: restaurant.lng });
  return {
    restaurant: {
      id: restaurant.id, name: restaurant.name, cuisine: restaurant.cuisine,
      rating: restaurant.rating, price_band: restaurant.price_band,
      description: restaurant.description_safe,
      open_hours: restaurant.open_hours, is_open: restaurant.is_open,
    },
    can_order: restaurant.is_open,
    same_city_as_you: restaurant.city === user.city,
    distance_km: round1(km),
    travel_minutes: travelMinutes(km),
    dishes: dishes.map((d) => {
      const check = checkDish(user, {
        id: d.id, name: d.name, veg_type: d.veg_type, jain_friendly: d.jain_friendly, allergens: d.allergens,
      });
      return {
        id: d.id, name: d.name, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
        spice_level: d.spice_level, allergens: d.allergens, price: d.price,
        prep_minutes: d.prep_minutes, rating: d.rating, eta_minutes: etaMinutes(d.prep_minutes, km),
        available_for_you: check.ok,
        blocked_reasons: check.ok ? [] : check.violations.map((v) => v.message),
      };
    }),
  };
}
