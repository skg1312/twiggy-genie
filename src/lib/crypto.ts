/**
 * Passwords and tokens. Uses only Node's built-in crypto (no extra packages to audit).
 *
 *  - Passwords are hashed with scrypt (slow on purpose, salted per user).
 *  - API tokens are long random strings. The database stores only their SHA-256 hash,
 *    so a leaked database does not hand out working tokens.
 */
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";

const SCRYPT = { N: 16384, r: 8, p: 1, keyLen: 64 } as const;

function scryptAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, SCRYPT.keyLen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }, (err, key) =>
      err ? reject(err) : resolve(key));
  });
}

/** Returns "scrypt$N$r$p$salt$hash" (everything needed to verify later). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const salt = Buffer.from(parts[4]!, "base64");
  const expected = Buffer.from(parts[5]!, "base64");
  const actual = await scryptAsync(password, salt);
  return actual.length === expected.length && timingSafeEqual(actual, expected); // constant-time compare
}

/** A new random bearer token, e.g. "tw_..." (256 bits). Show it once; store only its hash. */
export function generateApiToken(): string {
  return "tw_" + randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Cheap shape check so garbage never reaches the database. */
export function looksLikeToken(token: string): boolean {
  return token.length >= 20 && token.length <= 200 && token.startsWith("tw_");
}
