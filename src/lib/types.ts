// Shared vocabulary. These lists mirror the CHECK constraints in db/schema.sql.

export const ALLERGENS = [
  "dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish",
] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

/** The parts of a dish that safety checks need. */
export interface DishSafetyInfo {
  id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
}

/** The parts of a user that safety checks need. */
export interface UserSafetyProfile {
  diet: Diet;
  allergens: string[];
}

export interface RawRestaurant {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string;
  is_open: boolean; price_band: number;
}

export interface RawDish {
  id: string; restaurant_id: string; name: string; veg_type: VegType;
  jain_friendly: boolean; spice_level: number; allergens: string[];
  price: number; prep_minutes: number; rating: number;
}
