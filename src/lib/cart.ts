/**
 * Cart rules. Pure functions: no database, so every rule is easy to read and test.
 *
 * Two jobs:
 *   planCartChange  decides whether a user may add / change a dish (the safety gate)
 *   buildCartView   turns raw cart rows into what the agent and the UI show
 *
 * SAFETY: add_to_cart is where "never adds a dish with the user's allergen, never breaks
 * their diet" is enforced. Search and menus already filter, but this is the check that
 * cannot be bypassed: it runs on the server for every single add, whatever the model says.
 */
import { checkDish, isHighValue, HIGH_VALUE_THRESHOLD, type Violation } from "./guardrails";
import { haversineKm, travelMinutes } from "./geo";
import type { DishSafetyInfo, UserSafetyProfile, VegType } from "./types";
import type { ShopperContext } from "./catalog";

export const MAX_QTY_PER_LINE = 100;

// ------------------------------------------------------------------ planning a change

export type CartErrorCode =
  | "INVALID_QUANTITY"
  | "DISH_NOT_FOUND"
  | "DISH_NOT_SAFE"          // allergen or diet violation
  | "RESTAURANT_CLOSED"
  | "CART_OTHER_RESTAURANT"
  | "QUANTITY_LIMIT";

export interface CartError {
  ok: false;
  code: CartErrorCode;
  message: string;
  violations?: Violation[];
}

export interface CartDish extends DishSafetyInfo {
  restaurant_id: string;
  restaurant_name: string;
  is_open: boolean;
}

export interface CurrentCart {
  restaurantId: string | null;       // null when the cart is empty
  restaurantName: string | null;
  quantityOfThisDish: number;        // 0 when the dish is not in the cart yet
}

export type CartChange = { ok: true; newQuantity: number } | CartError;

const err = (code: CartErrorCode, message: string, violations?: Violation[]): CartError =>
  ({ ok: false, code, message, ...(violations ? { violations } : {}) });

/**
 * mode "add": quantity is ADDED to what is already in the cart ("add two more").
 * mode "set": quantity REPLACES it ("make it two"); 0 removes the dish.
 * `quantity` is typed unknown on purpose: it comes from a language model, so never trust it.
 */
export function planCartChange(args: {
  mode: "add" | "set";
  quantity: unknown;
  user: UserSafetyProfile;
  dish: CartDish;
  current: CurrentCart;
}): CartChange {
  const { mode, quantity, user, dish, current } = args;

  const min = mode === "set" ? 0 : 1;
  if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < min || quantity > MAX_QTY_PER_LINE) {
    return err("INVALID_QUANTITY", `quantity must be a whole number from ${min} to ${MAX_QTY_PER_LINE}.`);
  }

  // Removing something is always allowed, even if the dish has since become unsafe for the user.
  if (mode === "set" && quantity === 0) return { ok: true, newQuantity: 0 };

  // 1. Safety first: allergen and diet.
  const safe = checkDish(user, dish);
  if (!safe.ok) {
    return err("DISH_NOT_SAFE", safe.violations.map((v) => v.message).join(" "), safe.violations);
  }

  // 2. The restaurant must be open.
  if (!dish.is_open) {
    return err("RESTAURANT_CLOSED", `${dish.restaurant_name} is closed and cannot take orders right now.`);
  }

  // 3. One restaurant per cart. Never swap silently: the user must decide.
  if (current.restaurantId !== null && current.restaurantId !== dish.restaurant_id) {
    return err(
      "CART_OTHER_RESTAURANT",
      `The cart already has items from ${current.restaurantName ?? current.restaurantId}. ` +
      `A cart holds dishes from one restaurant only. Ask the user whether to clear the cart first.`);
  }

  const newQuantity = mode === "add" ? current.quantityOfThisDish + quantity : quantity;
  if (newQuantity > MAX_QTY_PER_LINE) {
    return err("QUANTITY_LIMIT", `At most ${MAX_QTY_PER_LINE} of one dish per order (the cart would have ${newQuantity}).`);
  }
  return { ok: true, newQuantity };
}

// ------------------------------------------------------------------ the cart view

/** One cart line joined with its dish and restaurant: the flat shape of the database query. */
export interface CartRow {
  dish_id: string; name: string; price: number; quantity: number;
  veg_type: VegType; jain_friendly: boolean; spice_level: number;
  allergens: string[]; prep_minutes: number;
  restaurant_id: string; restaurant_name: string; restaurant_city: string;
  is_open: boolean; r_lat: number; r_lng: number;
}

export interface CartLine {
  dish_id: string; name: string; unit_price: number; quantity: number; line_total: number;
  veg_type: VegType; spice_level: number; allergens: string[]; prep_minutes: number;
}

export interface CartProblem { dish_id: string; messages: string[] }

export interface CartView {
  restaurant: {
    id: string; name: string; city: string; is_open: boolean;
    distance_km: number; travel_minutes: number; same_city_as_you: boolean;
  } | null;
  items: CartLine[];
  item_count: number;               // total quantity, e.g. 2 biryanis + 1 raita = 3
  total: number;                    // rupees
  high_value: boolean;              // true above the threshold: needs an extra confirmation
  high_value_threshold: number;
  eta_minutes: number | null;       // slowest dish's prep time + travel
  problems: CartProblem[];          // anything that blocks ordering
  warnings: string[];               // things to tell the user, not blockers
  can_preview: boolean;             // true only if preview_order may be called
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function buildCartView(rows: CartRow[], user: ShopperContext): CartView {
  if (rows.length === 0) {
    return {
      restaurant: null, items: [], item_count: 0, total: 0,
      high_value: false, high_value_threshold: HIGH_VALUE_THRESHOLD,
      eta_minutes: null, problems: [], warnings: [], can_preview: false,
    };
  }

  const sorted = [...rows].sort((a, b) => a.name.localeCompare(b.name) || a.dish_id.localeCompare(b.dish_id));
  const first = sorted[0]!;
  const km = haversineKm(user, { lat: first.r_lat, lng: first.r_lng });
  const travel = travelMinutes(km);

  const items: CartLine[] = sorted.map((r) => ({
    dish_id: r.dish_id, name: r.name, unit_price: r.price, quantity: r.quantity,
    line_total: r.price * r.quantity, veg_type: r.veg_type, spice_level: r.spice_level,
    allergens: r.allergens, prep_minutes: r.prep_minutes,
  }));
  const total = items.reduce((s, i) => s + i.line_total, 0);

  // Re-check every line against the user's CURRENT profile: they may have changed their
  // allergens after adding a dish. Defence in depth: this is the second safety layer.
  const problems: CartProblem[] = [];
  for (const r of sorted) {
    const check = checkDish(user, {
      id: r.dish_id, name: r.name, veg_type: r.veg_type, jain_friendly: r.jain_friendly, allergens: r.allergens,
    });
    if (!check.ok) problems.push({ dish_id: r.dish_id, messages: check.violations.map((v) => v.message) });
  }
  if (sorted.some((r) => r.restaurant_id !== first.restaurant_id)) {
    problems.push({ dish_id: "*", messages: ["The cart contains dishes from more than one restaurant."] });
  }

  const warnings: string[] = [];
  if (!first.is_open) warnings.push(`${first.restaurant_name} is closed, so this order cannot be placed.`);
  const sameCity = first.restaurant_city === user.city;
  const eta = Math.max(...items.map((i) => i.prep_minutes)) + travel;
  if (!sameCity) {
    warnings.push(
      `${first.restaurant_name} is in ${first.restaurant_city}, about ${round1(km)} km from your delivery address ` +
      `(estimated ${eta} min). Check this is what the user wants.`);
  }
  const high = isHighValue(total);
  if (high) {
    warnings.push(`The total is above Rs ${HIGH_VALUE_THRESHOLD}: the user must explicitly confirm the total before ordering.`);
  }

  return {
    restaurant: {
      id: first.restaurant_id, name: first.restaurant_name, city: first.restaurant_city,
      is_open: first.is_open, distance_km: round1(km), travel_minutes: travel, same_city_as_you: sameCity,
    },
    items, item_count: items.reduce((s, i) => s + i.quantity, 0), total,
    high_value: high, high_value_threshold: HIGH_VALUE_THRESHOLD,
    eta_minutes: eta, problems, warnings,
    can_preview: first.is_open && problems.length === 0,
  };
}
