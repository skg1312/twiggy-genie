/**
 * What the signed-in home page says and does, as plain functions: greeting, ideas that suit the meal,
 * the profile in words, "order again", and the rules for personal assistant connections.
 * No React and no database here, so all of it is unit-tested.
 */
import { ALLERGEN_OPTIONS, DIET_OPTIONS } from "./options";
import { rupees } from "./format";

export interface DashboardStats {
  orders: number;
  spent: number;                       // rupees, cancelled orders not counted
  cancelled: number;
  favouriteRestaurant: string | null;
  favouriteDish: string | null;
}

export function firstName(name: string | null | undefined): string | null {
  const first = (name ?? "").trim().split(/\s+/)[0];
  return first ? first.slice(0, 30) : null;
}

/** "Good evening, Sai". The hour is the person's own local hour. */
export function greeting(hour: number, name: string | null): string {
  const part = hour >= 5 && hour < 12 ? "Good morning" : hour >= 12 && hour < 17 ? "Good afternoon" : hour >= 17 && hour < 22 ? "Good evening" : "Hello";
  const first = firstName(name);
  return first ? `${part}, ${first}` : part;
}

const IDEAS: Record<string, string[]> = {
  "breakfast time": ["A South Indian breakfast", "Something light under \u20B9150", "A filling breakfast under \u20B9250", "Two masala dosas"],
  "lunch time": ["A light lunch", "Something spicy under \u20B9300 that arrives in 30 minutes", "A full meal under \u20B9400", "Two masala dosas"],
  "evening snack time": ["A quick snack under \u20B9150", "A dessert under \u20B9150", "Something spicy that arrives in 20 minutes", "Two masala dosas"],
  "dinner time": ["Something spicy under \u20B9300 that arrives in 30 minutes", "A comforting dinner under \u20B9400", "Dinner for two under \u20B9600", "A dessert under \u20B9150"],
  "late night": ["Something quick that arrives in 20 minutes", "A dessert under \u20B9150", "A light bite under \u20B9200", "Comfort food under \u20B9300"],
};

/** Four things to try, suited to the meal. They name no diet or allergy: Genie applies the profile itself. */
export function moodIdeas(meal: string): string[] {
  return IDEAS[meal] ?? IDEAS["dinner time"]!;
}

export function profileSummary(u: { diet: string; allergens: string[]; city: string; default_budget: number | null }) {
  return {
    diet: DIET_OPTIONS.find((d) => d.value === u.diet)?.label ?? u.diet,
    avoids: u.allergens.length === 0 ? "Nothing" : u.allergens.map((a) => ALLERGEN_OPTIONS.find((o) => o.value === a)?.label ?? a).join(", "),
    city: u.city,
    budget: u.default_budget === null ? "Not set" : rupees(u.default_budget),
  };
}

/** The message sent to Genie by "Order again". It names the dishes and the restaurant. */
export function reorderMessage(o: { restaurant: { name: string }; items: { name: string; quantity: number }[] }): string {
  return `Order again: ${o.items.map((i) => `${i.quantity} x ${i.name}`).join(", ")} from ${o.restaurant.name}`;
}

/** Text handed from the dashboard to the chat: trimmed, control characters removed, never very long. */
export function cleanAsk(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const t = text.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 500);
  return t || null;
}

// ------------------------------------------------------------------ connecting an assistant

export const PERSONAL_TOKEN_LABEL = "personal";          // the chat's own short-lived tokens use another label and are never touched
export const PERSONAL_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_PERSONAL_TOKENS = 5;

export const canCreatePersonalToken = (live: number): boolean => live < MAX_PERSONAL_TOKENS;

/** "dairy, tree nuts": allergen codes as words, for places that show other people's profiles. */
export function allergenWords(allergens: readonly string[]): string {
  return allergens.map((a) => (ALLERGEN_OPTIONS.find((o) => o.value === a)?.label ?? a.replace(/_/g, " ")).toLowerCase()).join(", ");
}
