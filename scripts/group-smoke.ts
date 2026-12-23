/**
 * Black-box check of GROUP ORDERS and PREFERENCE MEMORY on a running server, through the real chain: a real
 * token, the /mcp route folding the group into the safety profile, the database, and an order clearing the group.
 * It signs up a throwaway account and deletes it at the end (it needs DATABASE_URL, like the other database scripts).
 *
 *   npm run smoke:group                                -> http://localhost:3000
 *   npm run smoke:group -- https://your-app.vercel.app
 */
import { join } from "node:path";
import { loadDataset } from "../src/lib/dataset";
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

async function http(method: string, path: string, o: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.cookie ? { cookie: o.cookie } : {}), ...o.headers },
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}

/** Calls an MCP tool over HTTP, whether the server answers in JSON or as an event stream. */
async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await res.text();
  const data = text.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim() ?? text;
  const result = JSON.parse(data).result ?? {};
  const errorCode = result.isError ? JSON.parse(result.content?.[0]?.text ?? "{}").error?.code : null;
  return { out: result.structuredContent as any, isError: result.isError === true, errorCode };
}

async function main() {
  console.log(`Testing group orders and preference memory on ${BASE}`);
  const ds = loadDataset(join(process.cwd(), "data"));
  const restaurant = new Map(ds.restaurants.map((r) => [r.id, r]));
  const inBengaluru = (d: { restaurant_id: string }) => restaurant.get(d.restaurant_id)?.city === "Bengaluru" && restaurant.get(d.restaurant_id)?.is_open === true;
  const peanutDish = ds.dishes.find((d) => d.veg_type === "veg" && d.allergens.includes("peanut") && inBengaluru(d))!;
  const safeDish = ds.dishes.find((d) => d.veg_type === "veg" && d.jain_friendly && d.allergens.length === 0 && d.price < 500 && inBengaluru(d))!;

  const email = `group.smoke.${Date.now().toString(36)}@example.com`;
  const signup = await fetch(`${BASE}/api/auth/signup`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "veg", allergens: [], city: "Bengaluru", email, password: "correct-horse-battery-9", name: "Group Smoke" }) });
  const cookie = (signup.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("tw_session="))?.split(";")[0] ?? "";
  const userId = ((await signup.json()) as { user?: { id?: string } }).user?.id;
  if (!cookie || !userId) throw new Error(`sign-up failed (${signup.status})`);
  const token = (await http("POST", "/api/mcp-token", { cookie })).json?.token as string;
  if (!token) throw new Error("could not get a token");

  try {
    section("Ordering alone: a vegetarian with no allergies may have the peanut dish");
    expect(`the peanut dish (${peanutDish.id}) goes into the cart`, (await tool(token, "add_to_cart", { dish_id: peanutDish.id })).isError, false);
    await tool(token, "clear_cart");

    section("Setting up a group");
    const set = await tool(token, "set_group", { guests: [{ name: "Meera", diet: "vegetarian", allergens: ["peanut"] }, { name: "Ravi", diet: "Jain" }] });
    expect("the group is saved for three people", [set.isError, set.out?.ordering_for], [false, 3]);
    expect("what is enforced: the strictest diet and everyone's allergies", [set.out?.restrictions?.diet, set.out?.restrictions?.allergens], ["jain", ["peanut"]]);
    const cart = await http("GET", "/api/cart", { cookie });
    expect("the website's cart sees the group too", [cart.status, cart.json?.group?.map((g: { name: string }) => g.name)], [200, ["Meera", "Ravi"]]);
    expect("the profile still tells the truth about the person themselves", [(await tool(token, "get_profile")).out?.diet, (await tool(token, "get_profile")).out?.group?.length], ["veg", 2]);

    section("The group is protected everywhere");
    const refused = await tool(token, "add_to_cart", { dish_id: peanutDish.id });
    expect("the peanut dish is now refused (Meera is allergic)", [refused.isError, refused.errorCode], [true, "DISH_NOT_SAFE"]);
    const search = await tool(token, "search_restaurants", { limit: 25 });
    const shown: { id: string }[] = (search.out?.restaurants ?? []).flatMap((r: { matching_dishes: { id: string }[] }) => r.matching_dishes);
    const byId = new Map(ds.dishes.map((d) => [d.id, d]));
    const unsafe = shown.filter((d) => { const g = byId.get(d.id)!; return g.allergens.includes("peanut") || g.veg_type !== "veg" || !g.jain_friendly; });
    expect(`search returned dishes (${shown.length}), and not one is unsafe for the group`, [shown.length > 0, unsafe.length], [true, 0]);
    expect("a bad guest list is refused with a clear message and changes nothing", [(await tool(token, "set_group", { guests: [{ diet: "vegan" }] })).errorCode, (await http("GET", "/api/cart", { cookie })).json?.group?.length], ["INVALID_GUESTS", 2]);
    expect("an unknown allergy is refused, never guessed", (await tool(token, "set_group", { guests: [{ diet: "veg", allergens: ["kiwi"] }] })).errorCode, "INVALID_GUESTS");

    section("Ending the group");
    expect("a request from another website cannot end it (403)", (await http("DELETE", "/api/group", { cookie, headers: { origin: "https://evil.example" } })).status, 403);
    expect("signed out cannot end it (401)", (await http("DELETE", "/api/group")).status, 401);
    expect("'Just me' ends it", (await http("DELETE", "/api/group", { cookie })).json?.ok, true);
    expect("the cart shows no group", (await http("GET", "/api/cart", { cookie })).json?.group, []);
    expect("the peanut dish is allowed again", (await tool(token, "add_to_cart", { dish_id: peanutDish.id })).isError, false);
    await tool(token, "clear_cart");
    expect("clear_group works through the tool too", [(await tool(token, "set_group", { guests: [{ diet: "veg" }] })).isError, (await tool(token, "clear_group")).out?.ordering_for], [false, 1]);

    section("An order uses the group, then ends it");
    await tool(token, "set_group", { guests: [{ name: "Ravi", diet: "jain" }] });
    expect(`a dish safe for everyone (${safeDish.id}) is added`, (await tool(token, "add_to_cart", { dish_id: safeDish.id })).isError, false);
    const preview = await tool(token, "preview_order");
    const placed = await tool(token, "place_order", { confirmation_id: preview.out?.confirmation_id });
    expect("the order is placed", [placed.isError, placed.out?.status], [false, "PLACED"]);
    expect("placing the order ended the group", (await http("GET", "/api/cart", { cookie })).json?.group, []);

    section("Preference memory: the person's controls");
    const dash = await http("GET", "/api/dashboard", { cookie });
    expect("the dashboard reports memory, on by default, with what one order tells", [dash.json?.memory?.enabled, dash.json?.memory?.orders, dash.json?.memory?.lines?.length], [true, 1, 1]);
    expect("after only one order it says habits come after the second", /After your second/.test(dash.json?.memory?.lines?.[0] ?? ""), true);
    expect("signed out: refused (401)", (await http("POST", "/api/memory", { body: { action: "pause" } })).status, 401);
    expect("from another website: refused (403)", (await http("POST", "/api/memory", { cookie, body: { action: "pause" }, headers: { origin: "https://evil.example" } })).status, 403);
    expect("an unknown action is refused (400)", (await http("POST", "/api/memory", { cookie, body: { action: "delete_everything" } })).status, 400);
    expect("pause works and the dashboard says so", [(await http("POST", "/api/memory", { cookie, body: { action: "pause" } })).status, (await http("GET", "/api/dashboard", { cookie })).json?.memory?.enabled], [200, false]);
    expect("while paused, nothing is shared", (await http("GET", "/api/dashboard", { cookie })).json?.memory?.lines, []);
    expect("resume works", [(await http("POST", "/api/memory", { cookie, body: { action: "resume" } })).status, (await http("GET", "/api/dashboard", { cookie })).json?.memory?.enabled], [200, true]);
    expect("forget works, and Genie starts from nothing", [(await http("POST", "/api/memory", { cookie, body: { action: "forget" } })).status, (await http("GET", "/api/dashboard", { cookie })).json?.memory?.orders], [200, 0]);
    expect("the order itself is still there after 'forget'", (await http("GET", "/api/orders", { cookie })).json?.orders?.length, 1);
  } finally {
    await query("DELETE FROM users WHERE id = $1", [userId]).catch(() => {});
    await closePool();
  }

  console.log(failures === 0 ? "\nALL CHECKS PASSED (the test account was deleted)" : `\n${failures} CHECK(S) FAILED (the test account was deleted)`);
  if (failures > 0) process.exit(1);
}
main().catch(async (e) => { console.error("\nGroup smoke test could not run:", e instanceof Error ? e.message : e); await closePool().catch(() => {}); process.exit(1); });
