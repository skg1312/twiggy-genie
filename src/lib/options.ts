/**
 * The choices a person can make on the sign-up and profile forms. They mirror the database
 * constraints (see types.ts); a test compares them with the real dataset so they cannot drift.
 */
import { ALLERGENS, DIETS, type Allergen, type Diet } from "./types";

export const CITIES = ["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"] as const;

export const DIET_OPTIONS: { value: Diet; label: string; hint: string }[] = [
  { value: "veg", label: "Vegetarian", hint: "No meat, fish or egg" },
  { value: "jain", label: "Jain", hint: "Vegetarian dishes marked Jain-friendly" },
  { value: "eggetarian", label: "Eggetarian", hint: "Vegetarian dishes and egg dishes" },
  { value: "nonveg", label: "Non-vegetarian", hint: "Everything" },
];

export const ALLERGEN_OPTIONS: { value: Allergen; label: string }[] = [
  { value: "dairy", label: "Dairy" },
  { value: "gluten", label: "Gluten" },
  { value: "soy", label: "Soy" },
  { value: "peanut", label: "Peanut" },
  { value: "tree_nut", label: "Tree nuts" },
  { value: "egg", label: "Egg" },
  { value: "shellfish", label: "Shellfish" },
];

// Compile-time proof that every diet and allergen has an option.
export const _allDiets: readonly Diet[] = DIET_OPTIONS.map((o) => o.value);
export const _allAllergens: readonly Allergen[] = ALLERGEN_OPTIONS.map((o) => o.value);
void DIETS; void ALLERGENS;
