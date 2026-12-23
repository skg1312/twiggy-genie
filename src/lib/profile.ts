/**
 * Validates a user profile coming from OUTSIDE (HTTP body, MCP tool input, sign-up form).
 * Pure function: no database. The caller supplies the list of valid cities.
 *
 * SAFETY RULE: an allergen we do not recognise is REJECTED, never silently dropped.
 * Dropping it would mean a user believes they are protected when they are not.
 */
import { z } from "zod/v4";
import { ALLERGENS, DIETS, type Allergen, type Diet } from "./types";
import { normalizeAllergens, normalizeDiet } from "./guardrails";

export const MAX_ALLERGENS = 20;

// Every array and string has a hard maximum: unbounded input is a memory-exhaustion risk.
const RawProfile = z.object({
  diet: z.string().max(40),
  allergens: z.array(z.string().max(40)).max(MAX_ALLERGENS).default([]),
  city: z.string().max(60),
  budget: z.coerce.number().int().positive().max(100_000).optional(),
  name: z.string().max(80).optional(),
  address_text: z.string().max(200).optional(),
  address_lat: z.number().min(-90).max(90).optional(),
  address_lng: z.number().min(-180).max(180).optional(),
});

export interface Profile {
  diet: Diet;
  allergens: Allergen[];
  city: string;
  defaultBudget: number | null;
  name: string | null;
  addressText: string | null;
  addressLat: number | null;
  addressLng: number | null;
}

export type ProfileResult = { ok: true; profile: Profile } | { ok: false; errors: string[] };

export function parseProfile(input: unknown, validCities: string[]): ProfileResult {
  const parsed = RawProfile.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`) };
  }
  const raw = parsed.data;
  const errors: string[] = [];

  const diet = normalizeDiet(raw.diet);
  if (!diet) errors.push(`diet: must be one of ${DIETS.join(", ")}`);

  const { allergens, unknown } = normalizeAllergens(raw.allergens);
  if (unknown.length > 0) {
    errors.push(`allergens: unknown value(s) ${unknown.map((u) => JSON.stringify(u)).join(", ")}. Allowed: ${ALLERGENS.join(", ")}`);
  }

  const city = validCities.find((c) => c.toLowerCase() === raw.city.trim().toLowerCase());
  if (!city) errors.push(`city: must be one of ${validCities.join(", ")}`);

  if ((raw.address_lat === undefined) !== (raw.address_lng === undefined)) {
    errors.push("address_lat and address_lng must be given together");
  }

  if (errors.length > 0 || !diet || !city) return { ok: false, errors };

  return {
    ok: true,
    profile: {
      diet, allergens, city,
      defaultBudget: raw.budget ?? null,
      name: raw.name?.trim() || null,
      addressText: raw.address_text?.trim() || null,
      addressLat: raw.address_lat ?? null,
      addressLng: raw.address_lng ?? null,
    },
  };
}
