/**
 * Black-box check of the signed-in home page's endpoints on a running server: /api/dashboard and the
 * "connect your own assistant" token API (/api/mcp-token). It signs up a throwaway account and deletes it
 * at the end (it needs DATABASE_URL, like the other database scripts).
 *
 *   npm run smoke:dashboard                                -> http://localhost:3000
 *   npm run smoke:dashboard -- https://your-app.vercel.app
 */
import { closePool, query } from "../src/lib/db";

export {}; // makes this file a module, so its top-level names stay private

const BASE = (process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "  OK  " : " FAIL "} ${label}${ok ? "" : `   (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
}
const section = (t: string) => console.log(`\n${t}`);

async function call(method: string, path: string, opts: { cookie?: string; bearer?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(opts.bearer ? { authorization: `Bearer ${opts.bearer}`, accept: "application/json, text/event-stream" } : {}),
      ...opts.headers,
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}

const toolsList = (bearer: string) => call("POST", "/mcp", { bearer, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });

async function main() {
  console.log(`Testing the dashboard and assistant connections on ${BASE}`);
  const email = `dash.smoke.${Date.now().toString(36)}@example.com`;
  const signup = await fetch(`${BASE}/api/auth/signup`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", email, password: "correct-horse-battery-9", name: "Dash Smoke" }) });
  const cookie = (signup.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("tw_session="))?.split(";")[0];
  const userId = ((await signup.json()) as { user?: { id?: string } }).user?.id;
  if (!cookie || !userId) throw new Error(`sign-up failed (${signup.status})`);

  try {
    section("The dashboard");
    expect("signed out: refused (401)", (await call("GET", "/api/dashboard")).status, 401);
    const d = await call("GET", "/api/dashboard", { cookie });
    expect("signed in: it loads", d.status, 200);
    expect("it has everything the page shows", ["user", "cart", "orders", "stats", "live_tokens", "mcp_url"].every((k) => k in (d.json ?? {})), true);
    expect("a new person has zero orders and no favourites", [d.json?.stats?.orders, d.json?.stats?.spent, d.json?.stats?.favouriteRestaurant, d.json?.stats?.favouriteDish], [0, 0, null, null]);
    expect("the server address ends in /mcp", String(d.json?.mcp_url).endsWith("/mcp"), true);
    expect("it is never cached", d.headers.get("cache-control"), "no-store");
    expect("no password material in it", /password|hash|scrypt/i.test(d.text), false);

    section("The home page is decided by the server (no flash, no swap)");
    const LANDING = "Order dinner by saying what you feel like";
    const asVisitor = await fetch(`${BASE}/`);
    const visitorHtml = await asVisitor.text();
    expect("a visitor gets the landing page, with the sign-up links", [visitorHtml.includes(LANDING), visitorHtml.includes("What are you in the mood for"), visitorHtml.includes("Create account")], [true, false, true]);
    const asMe = await fetch(`${BASE}/`, { headers: { cookie } });
    const myHtml = await asMe.text();
    expect("a signed-in person's FIRST response is already their dashboard, with their name", [myHtml.includes("What are you in the mood for"), /Good (morning|afternoon|evening)|Hello/.test(myHtml), myHtml.includes(", Dash")], [true, true, true]);
    expect("...and the landing page is not in it at all (nothing to flash)", myHtml.includes(LANDING), false);
    expect("...and no 'Loading' placeholder", myHtml.includes(">Loading<"), false);
    expect("...and the signed-in navigation is there from the first byte", [myHtml.includes("Sign out"), myHtml.includes("Create account")], [true, false]);
    const bogus = await (await fetch(`${BASE}/`, { headers: { cookie: `tw_session=twg_${"0".repeat(48)}` } })).text();
    expect("a made-up or expired cookie is treated as a visitor", [bogus.includes(LANDING), bogus.includes("Sign out")], [true, false]);
    expect("the personalised page can never be cached where someone else could receive it", /public|s-maxage/i.test(asMe.headers.get("cache-control") ?? ""), false);

    section("Connecting an assistant: who may");
    expect("signed out: refused (401)", (await call("POST", "/api/mcp-token")).status, 401);
    expect("a request from another website is refused (403)", (await call("POST", "/api/mcp-token", { cookie, headers: { origin: "https://evil.example" } })).status, 403);
    expect("ending connections from another website is refused (403)", (await call("DELETE", "/api/mcp-token", { cookie, headers: { origin: "https://evil.example" } })).status, 403);
    expect("ending connections signed out: refused (401)", (await call("DELETE", "/api/mcp-token")).status, 401);

    section("Making a token");
    const made = await call("POST", "/api/mcp-token", { cookie });
    const token: string = made.json?.token ?? "";
    expect("a token is made (201)", [made.status, typeof token, token.length > 20], [201, "string", true]);
    expect("it expires in about 30 days", Math.round((Date.parse(made.json?.expires_at) - Date.now()) / 86_400_000), 30);
    expect("the response is never cached", made.headers.get("cache-control"), "no-store");
    expect("the dashboard now counts one connection", (await call("GET", "/api/dashboard", { cookie })).json?.live_tokens, 1);
    const listed = await toolsList(token);
    expect("the token really works on /mcp", [listed.status, listed.text.includes("search_restaurants"), listed.text.includes("place_order")], [200, true, true]);
    expect("the token is not accepted as a website session", (await call("GET", "/api/me", { cookie: `tw_session=${token}` })).status, 401);
    expect("the token itself is not stored: the dashboard never shows it again", (await call("GET", "/api/dashboard", { cookie })).text.includes(token), false);

    section("The limit of five");
    const more: string[] = [];
    for (let i = 0; i < 4; i++) { const r = await call("POST", "/api/mcp-token", { cookie }); if (r.status === 201) more.push(r.json.token); }
    expect("four more can be made (five in total)", more.length, 4);
    const sixth = await call("POST", "/api/mcp-token", { cookie });
    expect("a sixth is refused with a clear message (409)", [sixth.status, sixth.json?.error, typeof sixth.json?.message], [409, "limit_reached", "string"]);

    section("Ending them");
    const ended = await call("DELETE", "/api/mcp-token", { cookie });
    expect("all five are ended", [ended.status, ended.json?.revoked], [200, 5]);
    expect("the first token stops working at once", (await toolsList(token)).status, 401);
    expect("so does the last one", (await toolsList(more[3]!)).status, 401);
    expect("the dashboard counts zero again", (await call("GET", "/api/dashboard", { cookie })).json?.live_tokens, 0);
    expect("a new one can be made afterwards", (await call("POST", "/api/mcp-token", { cookie })).status, 201);
    expect("the person's own sign-in was not touched", (await call("GET", "/api/me", { cookie })).status, 200);

    section("Eight clicks at the same moment");
    await call("DELETE", "/api/mcp-token", { cookie });          // back to zero
    const burst = await Promise.all(Array.from({ length: 8 }, () => call("POST", "/api/mcp-token", { cookie })));
    expect("exactly five are made, three are refused (the limit holds under a race)", [burst.filter((r) => r.status === 201).length, burst.filter((r) => r.status === 409).length], [5, 3]);
    expect("and the dashboard agrees: five", (await call("GET", "/api/dashboard", { cookie })).json?.live_tokens, 5);
    await call("DELETE", "/api/mcp-token", { cookie });
  } finally {
    await query("DELETE FROM users WHERE id = $1", [userId]).catch(() => {});
    await closePool();
  }

  console.log(failures === 0 ? "\nALL CHECKS PASSED (the test account was deleted)" : `\n${failures} CHECK(S) FAILED (the test account was deleted)`);
  if (failures > 0) process.exit(1);
}
main().catch(async (e) => { console.error("\nDashboard smoke test could not run:", e instanceof Error ? e.message : e); await closePool().catch(() => {}); process.exit(1); });
