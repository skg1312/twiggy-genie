/**
 * Words for a group: "Ravi (Jain)". Kept apart from group.ts because the browser imports this file, and
 * group.ts uses Node-only code (through the safety rules).
 */
import { ALLERGEN_OPTIONS, DIET_OPTIONS } from "./options";
import type { Guest } from "./group";

const dietLabel = (d: Guest["diet"]) => DIET_OPTIONS.find((o) => o.value === d)?.label ?? d;
const allergenLabel = (a: string) => ALLERGEN_OPTIONS.find((o) => o.value === a)?.label.toLowerCase() ?? a;

/** "Ravi (Jain)" or "Meera (vegetarian, avoids peanut)". */
export function describeGuest(g: Guest): string {
  const avoids = g.allergens.length > 0 ? `, avoids ${g.allergens.map(allergenLabel).join(" and ")}` : "";
  return `${g.name} (${dietLabel(g.diet).toLowerCase() === "jain" ? "Jain" : dietLabel(g.diet).toLowerCase()}${avoids})`;
}

/** One sentence for the screen: who the order is for. */
export function describeGroup(guests: readonly Guest[]): string {
  return guests.length === 0 ? "" : `Ordering for you and ${guests.length} ${guests.length === 1 ? "other" : "others"}: ${guests.map(describeGuest).join(", ")}.`;
}
