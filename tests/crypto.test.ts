import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, generateApiToken, hashToken, looksLikeToken } from "../src/lib/crypto";

describe("passwords", () => {
  test("correct password verifies, wrong password does not", async () => {
    const stored = await hashPassword("correct horse battery");
    assert.equal(await verifyPassword("correct horse battery", stored), true);
    assert.equal(await verifyPassword("correct horse batterz", stored), false);
    assert.equal(await verifyPassword("", stored), false);
  });
  test("the same password hashes differently each time (random salt)", async () => {
    assert.notEqual(await hashPassword("same-password"), await hashPassword("same-password"));
  });
  test("the stored value never contains the password", async () => {
    assert.doesNotMatch(await hashPassword("hunter2hunter2"), /hunter2/);
  });
  test("a malformed stored hash is rejected, not crashed on", async () => {
    assert.equal(await verifyPassword("x", "garbage"), false);
    assert.equal(await verifyPassword("x", "scrypt$1$2"), false);
    assert.equal(await verifyPassword("x", ""), false);
  });
});

describe("tokens", () => {
  test("generated tokens are unique, prefixed and long", () => {
    const set = new Set(Array.from({ length: 300 }, generateApiToken));
    assert.equal(set.size, 300);
    for (const t of set) { assert.match(t, /^tw_[A-Za-z0-9_-]{43}$/); assert.ok(looksLikeToken(t)); }
  });
  test("hash is deterministic, 64 hex chars, and differs per token", () => {
    const a = generateApiToken(), b = generateApiToken();
    assert.equal(hashToken(a), hashToken(a));
    assert.match(hashToken(a), /^[0-9a-f]{64}$/);
    assert.notEqual(hashToken(a), hashToken(b));
  });
  test("the hash does not contain the token", () => {
    const t = generateApiToken();
    assert.equal(hashToken(t).includes(t.slice(3)), false);
  });
  test("obvious garbage is rejected before touching the database", () => {
    for (const bad of ["", "abc", "Bearer tw_x", "x".repeat(300), "tw_short", "xx_" + "a".repeat(40)]) {
      assert.equal(looksLikeToken(bad), false, JSON.stringify(bad));
    }
  });
});
