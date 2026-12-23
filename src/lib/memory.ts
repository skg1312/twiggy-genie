/**
 * Preference memory: what Genie has learned from a person's past orders. Worked out by plain code from the
 * orders table (never by asking a model to remember), so it is exact, explainable and can be shown to the
 * person, paused or forgotten.
 *
 * Habits need at least two orders: one order is not a pattern. A cuisine, dish or restaurant only counts as a
 * favourite when it appears in at least two DIFFERENT orders, so one big order cannot fake a habit.
 *
 * Pure functions: the database side is in memory-db.ts.
 */
import { rupees } from "./format";

export const MIN_ORDERS_FOR_HABITS = 2;

export interface HabitLine { orderId: string; cuisine: string | null; dish: string; restaurant: string; spice: number | null; qty: number }
export interface LastOrder { restaurant: string; items: string; total: number }
export interface MemoryInput { orders: number; medianTotal: number | null; lines: HabitLine[]; last: LastOrder | null }

export interface Preferences {
  orders: number;
  habitsKnown: boolean;
  cuisines: string[];
  spice: "mild" | "medium" | "hot" | null;
  typicalSpend: number | null;
  favouriteDishes: { dish: string; restaurant: string }[];
  favouriteRestaurant: string | null;
  last: LastOrder | null;
}

/** The keys that appear in at least `min` DIFFERENT orders, most frequent first (ties by name, so it is stable). */
function repeated(lines: HabitLine[], keyOf: (l: HabitLine) => string | null, min = 2): string[] {
  const orders = new Map<string, Set<string>>();
  for (const l of lines) {
    const k = keyOf(l);
    if (k) (orders.get(k) ?? orders.set(k, new Set()).get(k)!).add(l.orderId);
  }
  return [...orders.entries()].filter(([, set]) => set.size >= min).sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0])).map(([k]) => k);
}

export function summarizePreferences(input: MemoryInput): Preferences | null {
  if (input.orders <= 0) return null;
  const habits = input.orders >= MIN_ORDERS_FOR_HABITS;
  const empty: Preferences = { orders: input.orders, habitsKnown: false, cuisines: [], spice: null, typicalSpend: null, favouriteDishes: [], favouriteRestaurant: null, last: input.last };
  if (!habits) return empty;

  let spiceSum = 0, spiceQty = 0;
  for (const l of input.lines) if (l.spice !== null && l.qty > 0) { spiceSum += l.spice * l.qty; spiceQty += l.qty; }
  const avg = spiceQty > 0 ? spiceSum / spiceQty : null;

  return {
    ...empty,
    habitsKnown: true,
    cuisines: repeated(input.lines, (l) => l.cuisine).slice(0, 2),
    spice: avg === null ? null : avg <= 1.5 ? "mild" : avg <= 3 ? "medium" : "hot",
    typicalSpend: input.medianTotal === null ? null : Math.round(input.medianTotal / 10) * 10,
    favouriteDishes: repeated(input.lines, (l) => `${l.dish}\u0000${l.restaurant}`).slice(0, 3).map((k) => { const [dish, restaurant] = k.split("\u0000"); return { dish: dish!, restaurant: restaurant! }; }),
    favouriteRestaurant: repeated(input.lines, (l) => l.restaurant)[0] ?? null,
  };
}

/** Lines for the model. Soft defaults only; the agent's rules say never to let them override the request or the profile. */
export function preferenceLines(p: Preferences): string[] {
  const out = [`Orders so far: ${p.orders}.`];
  if (p.last) out.push(`Last order: ${p.last.items} from ${p.last.restaurant}, ${rupees(p.last.total)}.`);
  if (p.cuisines.length) out.push(`Usually orders: ${p.cuisines.join(" and ")}.`);
  if (p.spice) out.push(`Usual spice: ${p.spice}.`);
  if (p.typicalSpend !== null) out.push(`Typical spend per order: about ${rupees(p.typicalSpend)}.`);
  if (p.favouriteDishes.length) out.push(`Favourites (their "usual"): ${p.favouriteDishes.map((f) => `${f.dish} from ${f.restaurant}`).join("; ")}.`);
  return out;
}

/** What the person sees on their dashboard: the same facts, in friendly words. */
export function describeForPerson(p: Preferences): string[] {
  if (!p.habitsKnown) return [p.orders === 1 ? "You have placed one order so far. After your second, Genie starts to notice what you like." : ""].filter(Boolean);
  const out: string[] = [];
  if (p.cuisines.length) out.push(`You usually order ${p.cuisines.join(" and ")} food.`);
  if (p.spice) out.push(`You like it ${p.spice}.`);
  if (p.typicalSpend !== null) out.push(`A typical order is about ${rupees(p.typicalSpend)}.`);
  if (p.favouriteDishes.length) out.push(`Your usual: ${p.favouriteDishes.map((f) => `${f.dish} from ${f.restaurant}`).join("; ")}.`);
  if (out.length === 0) out.push("Genie has not noticed a pattern yet. It needs the same kind of dish or place in more than one order.");
  return out;
}

export const MEMORY_ACTIONS = ["forget", "pause", "resume"] as const;
export type MemoryAction = (typeof MEMORY_ACTIONS)[number];

export function parseMemoryAction(body: unknown): MemoryAction | null {
  const a = (body as { action?: unknown } | null)?.action;
  return typeof a === "string" && (MEMORY_ACTIONS as readonly string[]).includes(a) ? (a as MemoryAction) : null;
}
