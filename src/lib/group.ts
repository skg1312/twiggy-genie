/**
 * Ordering for a group. The host names the OTHER people (their diet and allergies); from then on the
 * cart only accepts dishes that are safe for EVERYONE.
 *
 * How it stays safe without a second set of rules: a group is folded into ONE safety profile. The strictest
 * diet wins (Jain < vegetarian < eggetarian < non-vegetarian, each allows a subset of the next) and every
 * allergy of every person is added together. Every search, cart change, preview and order already checks
 * that one profile, so the group is enforced everywhere with no new checking code to get wrong.
 *
 * Pure functions, no database: the exhaustive tests prove the folded profile allows exactly the dishes that
 * every member would allow.
 */
import { ALLERGEN_OPTIONS } from "./options";
import { normalizeAllergens, normalizeDiet } from "./guardrails";
import { ALLERGENS, type Allergen, type Diet } from "./types";

export const MAX_GUESTS = 8;
export const MAX_GUEST_NAME = 30;

export interface Guest { name: string; diet: Diet; allergens: Allergen[] }

/** Lower is stricter. Each diet allows a subset of what the next one allows. */
const STRICTNESS: Record<Diet, number> = { jain: 0, veg: 1, eggetarian: 2, nonveg: 3 };

export function effectiveSafety(
  host: { diet: Diet; allergens: readonly string[] },
  guests: readonly Guest[],
): { diet: Diet; allergens: Allergen[] } {
  let diet = host.diet;
  const allergens = new Set<string>(host.allergens);
  for (const g of guests) {
    if (STRICTNESS[g.diet] < STRICTNESS[diet]) diet = g.diet;
    g.allergens.forEach((a) => allergens.add(a));
  }
  return { diet, allergens: ALLERGENS.filter((a) => allergens.has(a)) };
}

export type GuestsResult = { ok: true; guests: Guest[] } | { ok: false; errors: string[] };

/** Validates guests by the same rules as a real profile: an unknown diet or allergen is refused, never guessed. */
export function parseGuests(input: unknown): GuestsResult {
  if (!Array.isArray(input) || input.length === 0) return { ok: false, errors: ["Name at least one guest, or clear the group."] };
  if (input.length > MAX_GUESTS) return { ok: false, errors: [`A group can have at most ${MAX_GUESTS} guests besides you.`] };
  const errors: string[] = [];
  const guests: Guest[] = [];
  input.forEach((raw, i) => {
    const n = i + 1;
    const o = raw as { name?: unknown; diet?: unknown; allergens?: unknown } | null;
    if (!o || typeof o !== "object") { errors.push(`Guest ${n}: describe them with a diet and any allergies.`); return; }
    const name = typeof o.name === "string" ? o.name.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_GUEST_NAME) : "";
    const diet = typeof o.diet === "string" ? normalizeDiet(o.diet) : null;
    if (!diet) errors.push(`Guest ${n}: the diet must be one of vegetarian, Jain, eggetarian or non-vegetarian.`);
    const rawAllergens = o.allergens === undefined || o.allergens === null ? [] : o.allergens;
    if (!Array.isArray(rawAllergens) || rawAllergens.some((a) => typeof a !== "string")) { errors.push(`Guest ${n}: allergies must be a list of words.`); return; }
    const normalized = normalizeAllergens(rawAllergens as string[]);
    if (normalized.unknown.length > 0) errors.push(`Guest ${n}: "${normalized.unknown.join('", "')}" is not an allergy we can check. Supported: ${ALLERGEN_OPTIONS.map((a) => a.label.toLowerCase()).join(", ")}.`);
    if (diet) guests.push({ name: name || `Guest ${n}`, diet, allergens: normalized.allergens });
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, guests };
}

// The wording helpers live in group-text.ts, which the browser can import (this file uses Node-only code).
export { describeGroup, describeGuest } from "./group-text";
