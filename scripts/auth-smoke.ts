/**
 * Black-box check of the ACCOUNT system on a running server, from the outside, like an attacker
 * or a browser would see it.
 *
 *   npm run dev                                   (one terminal)
 *   npm run smoke:auth                            (another)       -> http://localhost:3000
 *   npm run smoke:auth -- https://your-app.vercel.app             -> a deployed server
 *
 * It creates a few throwaway accounts (and one gets locked on purpose to test throttling).
 */
export {}; // makes this file a module, so its top-level names stay private

const BASE = (process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "  OK  " : " FAIL "} ${label}${ok ? "" : `   (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
}
const section = (t: string) => console.log(`\n${t}`);

interface Reply { status: number; body: any; setCookie: string[] }

async function call(method: string, path: string, opts: { body?: unknown; cookie?: string | null; headers?: Record<string, string> } = {}): Promise<Reply> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...opts.headers,
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let body: any = null; try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body, setCookie: res.headers.getSetCookie?.() ?? [] };
}

/** "tw_session=VALUE; Path=..." -> "tw_session=VALUE" (what a browser sends back). */
const cookieOf = (r: Reply) => r.setCookie.find((c) => c.startsWith("tw_session="))?.split(";")[0] ?? null;

const stamp = Date.now().toString(36);
const profile = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500, name: "Smoke Test" };
const goodPassword = "correct-horse-battery-9";

import { deleteTestAccounts } from "./smoke-cleanup";

async function main() {
  console.log(`Testing accounts on ${BASE}`);

  section("Signed-out visitors");
  expect("/api/me needs a session", (await call("GET", "/api/me")).status, 401);
  expect("/api/cart needs a session", (await call("GET", "/api/cart")).status, 401);
  expect("/api/orders needs a session", (await call("GET", "/api/orders")).status, 401);
  expect("a made-up cookie is not a session", (await call("GET", "/api/me", { cookie: "tw_session=tw_notarealtokennotarealtokennotarealtoken" })).status, 401);

  section("Sign-up validation");
  const email = `smoke.${stamp}@example.com`;
  expect("a bad email is refused", (await call("POST", "/api/auth/signup", { body: { ...profile, email: "not-an-email", password: goodPassword } })).status, 400);
  expect("a short password is refused", (await call("POST", "/api/auth/signup", { body: { ...profile, email, password: "short" } })).status, 400);
  expect("an unknown allergen is refused (never silently dropped)", (await call("POST", "/api/auth/signup", { body: { ...profile, allergens: ["mustard"], email, password: goodPassword } })).status, 400);
  expect("an unsupported diet is refused", (await call("POST", "/api/auth/signup", { body: { ...profile, diet: "vegan", email, password: goodPassword } })).status, 400);
  expect("a body that is not JSON is refused", (await fetch(`${BASE}/api/auth/signup`, { method: "POST", body: "nope" })).status, 400);

  section("Sign-up and the session cookie");
  const signup = await call("POST", "/api/auth/signup", { body: { ...profile, email, password: goodPassword } });
  expect("sign-up succeeds", [201, 200].includes(signup.status), true);
  const cookie = cookieOf(signup);
  const flags = signup.setCookie.find((c) => c.startsWith("tw_session=")) ?? "";
  expect("a session cookie is set", cookie !== null, true);
  expect("the cookie is HttpOnly (page scripts cannot read it)", /HttpOnly/i.test(flags), true);
  expect("the cookie is SameSite=Lax", /SameSite=Lax/i.test(flags), true);
  expect("the cookie is Secure when served over https", BASE.startsWith("https") ? /; Secure/i.test(flags) : "(local http: skipped)", BASE.startsWith("https") ? true : "(local http: skipped)");
  expect("the response never contains a password or hash", JSON.stringify(signup.body).toLowerCase().includes("password"), false);
  expect("the same email cannot register twice", (await call("POST", "/api/auth/signup", { body: { ...profile, email: email.toUpperCase(), password: goodPassword } })).status, 409);

  section("Using the session");
  const me = await call("GET", "/api/me", { cookie });
  expect("/api/me returns the profile", [me.status, me.body?.user?.diet, me.body?.user?.allergens, me.body?.user?.city], [200, "veg", ["peanut"], "Bengaluru"]);
  expect("the profile has no password material", /password|hash/i.test(JSON.stringify(me.body)), false);
  expect("/api/cart works for the user (empty)", [(await call("GET", "/api/cart", { cookie })).body?.cart?.item_count], [0]);
  expect("/api/orders works for the user", Array.isArray((await call("GET", "/api/orders", { cookie })).body?.orders), true);

  section("Editing the profile");
  const edited = await call("PUT", "/api/me", { cookie, body: { diet: "jain", allergens: ["dairy", "Tree Nuts"], city: "Mumbai", budget: 750, name: "Smoke Test", address_text: "12 Marine Drive" } });
  expect("a valid edit succeeds and normalises allergens", [edited.status, edited.body?.user?.diet, edited.body?.user?.allergens, edited.body?.user?.city, edited.body?.user?.default_budget],
    [200, "jain", ["dairy", "tree_nut"], "Mumbai", 750]);
  expect("an edit with an unknown allergen is refused", (await call("PUT", "/api/me", { cookie, body: { ...profile, allergens: ["mustard"] } })).status, 400);
  expect("an edit without a session is refused", (await call("PUT", "/api/me", { body: profile })).status, 401);
  expect("the refused edit changed nothing", (await call("GET", "/api/me", { cookie })).body?.user?.diet, "jain");

  section("Cross-site request forgery");
  expect("a login from another website's origin is refused", (await call("POST", "/api/auth/login", { body: { email, password: goodPassword }, headers: { origin: "https://evil.example" } })).status, 403);
  expect("a profile change from another website is refused, even with a valid cookie",
    (await call("PUT", "/api/me", { cookie, body: profile, headers: { origin: "https://evil.example" } })).status, 403);
  expect("a logout from another website is refused", (await call("POST", "/api/auth/logout", { cookie, headers: { "sec-fetch-site": "cross-site" } })).status, 403);
  expect("the account was not changed by those attempts", (await call("GET", "/api/me", { cookie })).body?.user?.diet, "jain");

  section("Session tokens and MCP tokens are not interchangeable");
  const sessionToken = decodeURIComponent((cookie ?? "").split("=")[1] ?? "");
  const mcpAttempt = await fetch(`${BASE}/mcp`, { method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${sessionToken}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  expect("a web-session token is rejected by /mcp", mcpAttempt.status, 401);
  const evalToken = ((await call("POST", "/api/eval/token", { body: { diet: "veg", allergens: [], city: "Pune" } })).body?.token) as string;
  expect("an MCP token is rejected as a web session", (await call("GET", "/api/me", { cookie: `tw_session=${evalToken}` })).status, 401);

  section("Login");
  const other = `smoke.other.${stamp}@example.com`;
  await call("POST", "/api/auth/signup", { body: { ...profile, email: other, password: goodPassword } });
  const login = await call("POST", "/api/auth/login", { body: { email: other.toUpperCase(), password: goodPassword } });
  expect("login works (email is case-insensitive)", [login.status, cookieOf(login) !== null], [200, true]);
  const unknown = await call("POST", "/api/auth/login", { body: { email: `nobody.${stamp}@example.com`, password: "whatever-password" } });
  const wrong = await call("POST", "/api/auth/login", { body: { email: other, password: "wrong-password-123" } });
  expect("a wrong password is refused", wrong.status, 401);
  expect("an unknown email gets the SAME answer (no account enumeration)", [unknown.status, unknown.body?.message], [wrong.status, wrong.body?.message]);

  section("Throttling password guessing");
  let last = wrong;
  for (let i = 0; i < 9; i++) last = await call("POST", "/api/auth/login", { body: { email: other, password: `guess-number-${i}-xxxx` } });
  expect("after repeated failures the account is temporarily locked (429)", last.status, 429);
  expect("even the CORRECT password is refused while locked", (await call("POST", "/api/auth/login", { body: { email: other, password: goodPassword } })).status, 429);
  expect("a different account is unaffected", (await call("POST", "/api/auth/login", { body: { email, password: goodPassword } })).status, 200);

  section("Logout");
  const out = await call("POST", "/api/auth/logout", { cookie });
  expect("logout succeeds and clears the cookie", [out.status, /Max-Age=0/i.test(out.setCookie.find((c) => c.startsWith("tw_session=")) ?? "")], [200, true]);
  expect("the old cookie is dead on the SERVER too (not merely forgotten by the browser)", (await call("GET", "/api/me", { cookie })).status, 401);

  console.log(`\n${await deleteTestAccounts([`smoke.${stamp}@example.com`, `smoke.other.${stamp}@example.com`])}`);
  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  if (failures > 0) process.exit(1);
}
main().catch((e) => { console.error("\nSmoke test could not run:", e instanceof Error ? e.message : e); process.exit(1); });
