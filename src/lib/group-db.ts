/** Database side of group orders. The guests live on the person's cart row. */
import { query } from "./db";
import { effectiveSafety, parseGuests, type Guest } from "./group";
import type { User } from "./users";

/** The guests on this person's cart. Anything unreadable counts as "no group": the host's own profile always applies. */
export async function loadGuests(userId: string): Promise<Guest[]> {
  const rows = await query<{ guests: unknown }>("SELECT guests FROM carts WHERE user_id = $1", [userId]);
  const raw = rows[0]?.guests;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const parsed = parseGuests(raw);
  return parsed.ok ? parsed.guests : [];
}

export async function saveGuests(userId: string, guests: Guest[]): Promise<void> {
  await query(
    `INSERT INTO carts (user_id, guests) VALUES ($1, $2::jsonb)
     ON CONFLICT (user_id) DO UPDATE SET guests = EXCLUDED.guests, updated_at = now()`,
    [userId, JSON.stringify(guests)]);
}

export async function clearGuests(userId: string): Promise<void> {
  await query("UPDATE carts SET guests = '[]'::jsonb, updated_at = now() WHERE user_id = $1", [userId]);
}

/**
 * The user with the group folded in: the strictest diet and every allergy of everyone. Hand THIS to the
 * search, cart and order code and the group is enforced everywhere. With no group it is the same object.
 */
export async function withGroupSafety(user: User): Promise<{ user: User; guests: Guest[] }> {
  const guests = await loadGuests(user.id);
  if (guests.length === 0) return { user, guests };
  const eff = effectiveSafety(user, guests);
  return { user: { ...user, diet: eff.diet, allergens: eff.allergens }, guests };
}
