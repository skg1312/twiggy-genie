import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  SESSION_COOKIE, SESSION_MAX_AGE_SECONDS, readCookie, sessionCookieHeader, clearedSessionCookieHeader,
  isSecureRequest, isSameOrigin, clientIp, loginKeys,
} from "../src/lib/session";

const req = (headers: Record<string, string> = {}, url = "https://app.example.com/api/x") =>
  new Request(url, { method: "POST", headers });

describe("reading the session cookie", () => {
  test("finds it among other cookies, with spaces and in any position", () => {
    assert.equal(readCookie("a=1; tw_session=abc123; b=2", SESSION_COOKIE), "abc123");
    assert.equal(readCookie("tw_session=abc123", SESSION_COOKIE), "abc123");
    assert.equal(readCookie("a=1;   tw_session=abc123   ;b=2", SESSION_COOKIE), "abc123");
  });
  test("returns null when absent, empty, oversized or malformed", () => {
    assert.equal(readCookie(null, SESSION_COOKIE), null);
    assert.equal(readCookie("", SESSION_COOKIE), null);
    assert.equal(readCookie("a=1; b=2", SESSION_COOKIE), null);
    assert.equal(readCookie("tw_session=", SESSION_COOKIE), null);
    assert.equal(readCookie("tw_session=" + "x".repeat(500), SESSION_COOKIE), null);
    assert.equal(readCookie("tw_session=%E0%A4%A", SESSION_COOKIE), null);   // broken percent-encoding
    assert.equal(readCookie("garbage-without-equals", SESSION_COOKIE), null);
  });
  test("a cookie with a similar name is not mistaken for it", () => {
    assert.equal(readCookie("not_tw_session=evil; x_tw_session=evil", SESSION_COOKIE), null);
  });
});

describe("the cookie we set", () => {
  test("is HttpOnly, SameSite=Lax, site-wide, with a lifetime", () => {
    const c = sessionCookieHeader("tok", false);
    assert.match(c, /^tw_session=tok;/);
    assert.match(c, /HttpOnly/);
    assert.match(c, /SameSite=Lax/);
    assert.match(c, /Path=\//);
    assert.match(c, new RegExp(`Max-Age=${SESSION_MAX_AGE_SECONDS}`));
  });
  test("is Secure over https only", () => {
    assert.match(sessionCookieHeader("tok", true), /; Secure$/);
    assert.doesNotMatch(sessionCookieHeader("tok", false), /Secure/);
  });
  test("logging out expires it immediately, with the same flags", () => {
    const c = clearedSessionCookieHeader(true);
    assert.match(c, /^tw_session=;/);
    assert.match(c, /Max-Age=0/);
    assert.match(c, /HttpOnly/);
    assert.match(c, /Secure/);
  });
  test("the token round-trips through the cookie", () => {
    const token = "tw_AbC-_123xyz";
    const header = sessionCookieHeader(token, false).split(";")[0]!;
    assert.equal(readCookie(header, SESSION_COOKIE), token);
  });
});

describe("secure request detection", () => {
  test("https URL or an https forwarded protocol", () => {
    assert.equal(isSecureRequest(req({}, "https://a.com/x")), true);
    assert.equal(isSecureRequest(req({ "x-forwarded-proto": "https" }, "http://internal/x")), true);
    assert.equal(isSecureRequest(req({ "x-forwarded-proto": "https, http" }, "http://internal/x")), true);
  });
  test("plain http locally", () => {
    assert.equal(isSecureRequest(req({}, "http://localhost:3000/x")), false);
  });
});

describe("cross-site request defence (CSRF)", () => {
  test("a request from our own origin is allowed", () => {
    assert.equal(isSameOrigin(req({ origin: "https://app.example.com", host: "app.example.com" })), true);
  });
  test("a request from another website is refused", () => {
    assert.equal(isSameOrigin(req({ origin: "https://evil.example", host: "app.example.com" })), false);
  });
  test("the browser's own cross-site signal is refused, even without an Origin", () => {
    assert.equal(isSameOrigin(req({ "sec-fetch-site": "cross-site" })), false);
    assert.equal(isSameOrigin(req({ "sec-fetch-site": "cross-site", origin: "https://app.example.com", host: "app.example.com" })), false);
  });
  test("same-site and same-origin signals pass", () => {
    assert.equal(isSameOrigin(req({ "sec-fetch-site": "same-origin", origin: "https://app.example.com", host: "app.example.com" })), true);
  });
  test("a sandboxed page sending Origin: null is refused", () => {
    assert.equal(isSameOrigin(req({ origin: "null", host: "app.example.com" })), false);
  });
  test("a malformed Origin is refused", () => {
    assert.equal(isSameOrigin(req({ origin: "not a url", host: "app.example.com" })), false);
  });
  test("a look-alike host is refused", () => {
    assert.equal(isSameOrigin(req({ origin: "https://app.example.com.evil.io", host: "app.example.com" })), false);
    assert.equal(isSameOrigin(req({ origin: "https://xapp.example.com", host: "app.example.com" })), false);
  });
  test("behind a proxy the forwarded host is what counts", () => {
    assert.equal(isSameOrigin(req({ origin: "https://app.example.com", "x-forwarded-host": "app.example.com", host: "internal:3000" })), true);
  });
  test("non-browser clients (no Origin, no Sec-Fetch-Site) are allowed; they still need credentials", () => {
    assert.equal(isSameOrigin(req({})), true);
  });
});

describe("throttling keys", () => {
  test("client IP: first forwarded address, validated; junk becomes 'unknown'", () => {
    assert.equal(clientIp(req({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" })), "203.0.113.7");
    assert.equal(clientIp(req({ "x-forwarded-for": "2001:db8::1" })), "2001:db8::1");
    assert.equal(clientIp(req({})), "unknown");
    assert.equal(clientIp(req({ "x-forwarded-for": "'; DROP TABLE users;--" })), "unknown");
    assert.equal(clientIp(req({ "x-forwarded-for": "x".repeat(200) })), "unknown");
  });
  test("login keys ignore case and spaces in the email, so a typo-case cannot dodge the limit", () => {
    assert.deepEqual(loginKeys("  Sai@Example.COM ", "1.2.3.4"), { byEmail: "login:email:sai@example.com", byIp: "login:ip:1.2.3.4" });
  });
  test("an enormous email cannot create an enormous key", () => {
    assert.ok(loginKeys("a".repeat(5000) + "@x.com", "1.2.3.4").byEmail.length < 300);
  });
});
