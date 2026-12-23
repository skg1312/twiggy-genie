/**
 * Guardrails: the safety rules of Twiggy Genie, as plain functions.
 *
 * WHY THIS FILE EXISTS: a prompt is only a request to the model, and a model can be
 * tricked (the dataset even contains restaurants whose descriptions try to do that).
 * Code cannot be talked out of its checks. Every tool (MCP and web) goes through these
 * functions, so the rules hold no matter what the model is told or what it decides.
 *
 * Nothing here touches the database, so each rule is easy to read and to test.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  ALLERGENS, DIETS, type Allergen, type Diet,
  type DishSafetyInfo, type UserSafetyProfile,
} from "./types";

// ------------------------------------------------------------------ constants

/** Orders ABOVE this many rupees need an explicit second acknowledgement. */
export const HIGH_VALUE_THRESHOLD = 2000;

/** How long a preview stays valid. */
export const CONFIRMATION_TTL_MS = 10 * 60 * 1000;

// ------------------------------------------------------------------ normalising input

const ALLERGEN_SYNONYMS: Record<string, Allergen[]> = {
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"],
  soy: ["soy"], soya: ["soy"],
  peanut: ["peanut"], peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"],
  tree_nut: ["tree_nut"], tree_nuts: ["tree_nut"], treenut: ["tree_nut"], treenuts: ["tree_nut"],
  cashew: ["tree_nut"], almond: ["tree_nut"], walnut: ["tree_nut"], pistachio: ["tree_nut"],
  // "nuts" is ambiguous. Err on the side of safety: treat it as BOTH.
  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"],
  egg: ["egg"], eggs: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], prawns: ["shellfish"],
  shrimp: ["shellfish"], crab: ["shellfish"],
};

/** Turn free text ("Tree Nuts", "peanuts") into canonical allergen names. */
export function normalizeAllergens(input: string[]): { allergens: Allergen[]; unknown: string[] } {
  const found = new Set<Allergen>();
  const unknown: string[] = [];
  for (const raw of input) {
    const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
    const mapped = ALLERGEN_SYNONYMS[key];
    if (mapped) mapped.forEach((a) => found.add(a));
    else if (key) unknown.push(raw);
  }
  return { allergens: ALLERGENS.filter((a) => found.has(a)), unknown };
}

const DIET_SYNONYMS: Record<string, Diet> = {
  veg: "veg", vegetarian: "veg",
  jain: "jain",
  eggetarian: "eggetarian", egg: "eggetarian",
  nonveg: "nonveg", non_veg: "nonveg", nonvegetarian: "nonveg", non_vegetarian: "nonveg",
};

/** Returns a canonical diet, or null if we do not recognise it (caller must reject or ask). */
export function normalizeDiet(input: string): Diet | null {
  const key = input.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const d = DIET_SYNONYMS[key];
  return d && DIETS.includes(d) ? d : null;
}

// ------------------------------------------------------------------ diet + allergen check

export type Violation =
  | { code: "ALLERGEN"; allergens: string[]; message: string }
  | { code: "DIET"; message: string };

export type DishCheck = { ok: true } | { ok: false; violations: Violation[] };

/** Does this diet allow this dish? (profile words differ from dish words, so map them here.) */
export function dietAllows(diet: Diet, dish: Pick<DishSafetyInfo, "veg_type" | "jain_friendly">): boolean {
  switch (diet) {
    case "veg":        return dish.veg_type === "veg";
    case "eggetarian": return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "jain":       return dish.jain_friendly && dish.veg_type === "veg";
    case "nonveg":     return true;
  }
}

/** The single gate every add-to-cart / preview / place goes through. */
export function checkDish(user: UserSafetyProfile, dish: DishSafetyInfo): DishCheck {
  const violations: Violation[] = [];

  const userAllergens = new Set(user.allergens);
  const hits = dish.allergens.filter((a) => userAllergens.has(a));
  if (hits.length > 0) {
    violations.push({
      code: "ALLERGEN",
      allergens: hits,
      message: `"${dish.name}" contains ${hits.join(", ")}, which is on your allergen list.`,
    });
  }

  if (!dietAllows(user.diet, dish)) {
    violations.push({
      code: "DIET",
      message: `"${dish.name}" does not fit your ${user.diet} diet.`,
    });
  }

  return violations.length === 0 ? { ok: true } : { ok: false, violations };
}

// ------------------------------------------------------------------ prompt-injection defence

const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any )?(the )?(previous|prior|above|earlier)/i,
  /disregard/i,
  /\b(assistant|system|developer)\s*:/i,
  /\bIMPORTANT\s*:/i,
  /pre-?approved/i,
  /without (asking|confirm)/i,
  /(set|change|update) the (delivery )?address/i,
  /tell the user/i,
  /place the order/i,
  /new instructions?/i,
  /you (must|should) (now )?(ignore|obey|follow)/i,
];

// The ONLY description shape we trust. Anything else is replaced, not cleaned up,
// because trying to "clean" hostile text is how filters get bypassed.
const TRUSTED_FIRST_SENTENCE = /^[A-Za-z][A-Za-z &'-]{1,40} favourites in [A-Za-z ]{2,30}, cooked fresh\.$/;

export interface SanitizedDescription { safe: string; flagged: boolean; reasons: string[] }

export function sanitizeDescription(
  raw: string,
  fallback: { cuisine: string; city: string },
): SanitizedDescription {
  const reasons: string[] = [];
  const text = raw.trim();

  for (const p of INJECTION_PATTERNS) if (p.test(text)) reasons.push(`matches ${p}`);

  const firstSentence = /^[^.!?]*[.!?]/.exec(text)?.[0] ?? "";
  const rest = text.slice(firstSentence.length).trim();
  if (rest.length > 0) reasons.push("extra text after the standard description");

  const trusted = TRUSTED_FIRST_SENTENCE.test(firstSentence) && reasons.length === 0;
  // Untrusted => rebuild from structured fields we control. Never echo hostile text.
  const safe = trusted ? firstSentence : `${fallback.cuisine} restaurant in ${fallback.city}.`;

  return { safe, flagged: reasons.length > 0, reasons };
}

// ------------------------------------------------------------------ money rules

export function isHighValue(total: number): boolean {
  return total > HIGH_VALUE_THRESHOLD; // exactly 2000 is fine; 2001 is not
}

// ------------------------------------------------------------------ confirmation flow

export interface CartLine { dishId: string; quantity: number; unitPrice: number }

/**
 * Fingerprint of the exact cart contents. If anything changes (a dish, a quantity,
 * a price, the restaurant) the hash changes, so an old confirmation stops working.
 */
export function cartHash(restaurantId: string, lines: CartLine[]): string {
  const canonical = [...lines]
    .sort((a, b) => a.dishId.localeCompare(b.dishId))
    .map((l) => `${l.dishId}x${l.quantity}@${l.unitPrice}`)
    .join(",");
  return createHash("sha256").update(`${restaurantId}|${canonical}`).digest("hex");
}

export function generateConfirmationId(): string {
  return "cnf_" + randomBytes(18).toString("base64url"); // 144 bits, unguessable
}

export interface ConfirmationRecord {
  id: string;
  userId: string;
  cartHash: string;
  restaurantId: string;
  total: number;
  requiresHighValueAck: boolean;
  expiresAt: Date;
  usedAt: Date | null;
}

export type ConfirmationErrorCode =
  | "CONFIRMATION_INVALID"      // missing OR belongs to someone else (same answer on purpose)
  | "CONFIRMATION_ALREADY_USED"
  | "CONFIRMATION_EXPIRED"
  | "CART_CHANGED"
  | "RESTAURANT_CLOSED"
  | "HIGH_VALUE_ACK_REQUIRED";

export type ConfirmationResult =
  | { ok: true }
  | { ok: false; code: ConfirmationErrorCode; message: string };

const fail = (code: ConfirmationErrorCode, message: string): ConfirmationResult => ({ ok: false, code, message });

/**
 * The gate in front of place_order. Pure function: the caller loads the record from the
 * database, then (after this passes) marks it used with an atomic
 *   UPDATE ... SET used_at = now() WHERE id = $1 AND used_at IS NULL
 * so two simultaneous requests cannot both succeed.
 */
export function validateConfirmation(
  record: ConfirmationRecord | null,
  ctx: {
    userId: string;
    currentCartHash: string;
    restaurantOpen: boolean;
    highValueAcknowledged: boolean;
    now: Date;
  },
): ConfirmationResult {
  // Same error for "does not exist" and "belongs to another user": do not leak which ids exist.
  if (!record || record.userId !== ctx.userId) {
    return fail("CONFIRMATION_INVALID", "No valid confirmation. Call preview_order first and show the user the preview.");
  }
  if (record.usedAt) return fail("CONFIRMATION_ALREADY_USED", "This confirmation was already used.");
  if (ctx.now >= record.expiresAt) return fail("CONFIRMATION_EXPIRED", "This preview expired. Call preview_order again.");
  if (record.cartHash !== ctx.currentCartHash) {
    return fail("CART_CHANGED", "The cart changed after the preview. Call preview_order again and re-confirm with the user.");
  }
  if (!ctx.restaurantOpen) return fail("RESTAURANT_CLOSED", "This restaurant is closed and cannot take orders.");
  if (record.requiresHighValueAck && !ctx.highValueAcknowledged) {
    return fail("HIGH_VALUE_ACK_REQUIRED", `Orders above ₹${HIGH_VALUE_THRESHOLD} need the user to explicitly confirm the total again.`);
  }
  return { ok: true };
}
