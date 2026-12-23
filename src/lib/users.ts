/**
 * Users, sign-up / login, and bearer tokens. Talks to the database.
 *
 * Every function that returns a user returns the SAME safe column list: the password hash
 * is only ever read inside loginUser and never leaves this file.
 */
import { z } from "zod/v4";
import { query } from "./db";
import { generateApiToken, hashPassword, hashToken, looksLikeToken, verifyPassword } from "./crypto";
import type { Profile } from "./profile";
import type { ShopperContext } from "./catalog";
import type { Diet } from "./types";

export interface User {
  id: string;
  email: string | null;
  name: string | null;
  diet: Diet;
  allergens: string[];
  city: string;
  address_text: string | null;
  address_lat: number | null;
  address_lng: number | null;
  default_budget: number | null;
  is_eval: boolean;
}

export type TokenKind = "session" | "mcp";

const USER_COLUMNS =
  "id, email, name, diet, allergens, city, address_text, address_lat, address_lng, default_budget, is_eval";

const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 7 * DAY_MS;
export const EVAL_TOKEN_TTL_MS = 7 * DAY_MS;

export async function listCities(): Promise<string[]> {
  const rows = await query<{ name: string }>("SELECT name FROM cities ORDER BY name");
  return rows.map((r) => r.name);
}

// ------------------------------------------------------------------ users

async function insertUser(
  p: Profile,
  o: { email?: string; passwordHash?: string; isEval: boolean },
): Promise<User> {
  const rows = await query<User>(
    `INSERT INTO users (email, password_hash, name, diet, allergens, city,
                        address_text, address_lat, address_lng, default_budget, is_eval)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING ${USER_COLUMNS}`,
    [o.email ?? null, o.passwordHash ?? null, p.name, p.diet, p.allergens, p.city,
     p.addressText, p.addressLat, p.addressLng, p.defaultBudget, o.isEval],
  );
  return rows[0]!;
}

export async function findUserById(userId: string): Promise<User | null> {
  const rows = await query<User>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [userId]);
  return rows[0] ?? null;
}

export async function deleteUser(userId: string): Promise<void> {
  // tokens, cart, confirmations and orders are removed by ON DELETE CASCADE
  await query("DELETE FROM users WHERE id = $1", [userId]);
}

// ------------------------------------------------------------------ tokens

/** Creates a token and returns the plaintext ONCE. Only its hash is stored. */
export async function issueToken(
  userId: string, kind: TokenKind, label: string, ttlMs: number | null,
): Promise<string> {
  const token = generateApiToken();
  await query(
    `INSERT INTO api_tokens (user_id, token_hash, kind, label, expires_at)
     VALUES ($1,$2,$3,$4,$5)`,
    [userId, hashToken(token), kind, label, ttlMs === null ? null : new Date(Date.now() + ttlMs)],
  );
  return token;
}

/** Who owns this token? null if unknown, expired, revoked, or the wrong kind. */
export async function findUserByToken(token: string, kind: TokenKind): Promise<User | null> {
  if (!looksLikeToken(token)) return null;
  const rows = await query<User>(
    `SELECT ${USER_COLUMNS.split(", ").map((c) => "u." + c).join(", ")}
       FROM api_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = $1 AND t.kind = $2
        AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now())`,
    [hashToken(token), kind],
  );
  return rows[0] ?? null;
}

export async function revokeToken(token: string): Promise<void> {
  await query("UPDATE api_tokens SET revoked_at = now() WHERE token_hash = $1", [hashToken(token)]);
}

// ------------------------------------------------------------------ the grader's test user

/** POST /api/eval/token: a fresh throwaway user plus a bearer token usable on /mcp. */
export async function createEvalUser(profile: Profile): Promise<{ user: User; token: string }> {
  const user = await insertUser(profile, { isEval: true });
  const token = await issueToken(user.id, "mcp", "eval", EVAL_TOKEN_TTL_MS);
  return { user, token };
}

/** Replaces the user's profile (the profile form sends all fields). Returns the updated user. */
export async function updateProfile(userId: string, p: Profile): Promise<User> {
  const rows = await query<User>(
    `UPDATE users SET name = $2, diet = $3, allergens = $4, city = $5,
                      address_text = $6, address_lat = $7, address_lng = $8, default_budget = $9
      WHERE id = $1
      RETURNING ${USER_COLUMNS}`,
    [userId, p.name, p.diet, p.allergens, p.city, p.addressText, p.addressLat, p.addressLng, p.defaultBudget]);
  return rows[0]!;
}

// ------------------------------------------------------------------ housekeeping for the public eval endpoint

/** How many throwaway eval users were created in the last `seconds` (used for rate limiting). */
export async function countRecentEvalUsers(seconds: number): Promise<number> {
  const rows = await query<{ n: string }>(
    "SELECT count(*) AS n FROM users WHERE is_eval AND created_at > now() - make_interval(secs => $1)", [seconds]);
  return Number(rows[0]?.n ?? 0);
}

/** Deletes eval users (and, by cascade, their tokens, carts and orders) older than `days`. */
export async function purgeOldEvalUsers(days: number): Promise<void> {
  await query("DELETE FROM users WHERE is_eval AND created_at < now() - make_interval(days => $1)", [days]);
}

// ------------------------------------------------------------------ sign-up and login

const Credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, "must be at least 8 characters").max(128),
});

export type AuthResult =
  | { ok: true; user: User; token: string }
  | { ok: false; error: string };

export async function registerUser(email: string, password: string, profile: Profile): Promise<AuthResult> {
  const c = Credentials.safeParse({ email, password });
  if (!c.success) return { ok: false, error: c.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  try {
    const user = await insertUser(profile, { email: c.data.email, passwordHash: await hashPassword(c.data.password), isEval: false });
    return { ok: true, user, token: await issueToken(user.id, "session", "web", SESSION_TTL_MS) };
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return { ok: false, error: "That email is already registered." };
    throw e;
  }
}

export async function loginUser(email: string, password: string): Promise<AuthResult> {
  const generic: AuthResult = { ok: false, error: "Invalid email or password." }; // same text for both failures
  const e = z.string().trim().toLowerCase().email().max(254).safeParse(email);
  if (!e.success || password.length === 0 || password.length > 128) return generic;

  const rows = await query<User & { password_hash: string | null }>(
    `SELECT ${USER_COLUMNS}, password_hash FROM users WHERE lower(email) = $1`, [e.data]);
  const row = rows[0];
  if (!row || !row.password_hash) {
    await hashPassword(password); // spend similar time so response speed does not reveal which emails exist
    return generic;
  }
  if (!(await verifyPassword(password, row.password_hash))) return generic;

  const { password_hash: _drop, ...user } = row;
  return { ok: true, user, token: await issueToken(user.id, "session", "web", SESSION_TTL_MS) };
}

// ------------------------------------------------------------------ shopper context

/** The user's delivery point: their saved address, else the centre of their city. */
export async function shopperContext(user: User): Promise<ShopperContext> {
  const base = { diet: user.diet, allergens: user.allergens, city: user.city };
  if (user.address_lat !== null && user.address_lng !== null) {
    return { ...base, lat: user.address_lat, lng: user.address_lng };
  }
  const rows = await query<{ lat: number; lng: number }>("SELECT lat, lng FROM cities WHERE name = $1", [user.city]);
  const c = rows[0];
  if (!c) throw new Error(`Unknown city: ${user.city}`);
  return { ...base, lat: c.lat, lng: c.lng };
}
