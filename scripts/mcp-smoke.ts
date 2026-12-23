/**
 * Black-box check of a RUNNING server (local or deployed), speaking the MCP wire protocol
 * over plain HTTP exactly as a client would. It creates throwaway eval users through
 * POST /api/eval/token and never touches the database directly.
 *
 *   npm run dev                      (in one terminal)
 *   npm run smoke:mcp                (in another)       -> http://localhost:3000
 *   npm run smoke:mcp -- https://your-app.vercel.app    -> a deployed server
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

// ------------------------------------------------------------------ plumbing

async function mintToken(profile: object): Promise<string> {
  const res = await fetch(`${BASE}/api/eval/token`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile),
  });
  if (!res.ok) throw new Error(`/api/eval/token returned ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as { token?: string };
  if (!body.token) throw new Error("no token in the response");
  return body.token;
}

interface RpcReply { status: number; message: any; headers: Headers }

/** A reply may be plain JSON or an SSE stream carrying one JSON-RPC message. Handle both. */
async function parseReply(res: Response, id: number): Promise<any> {
  const text = await res.text();
  if (!text) return null;
  if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      try { const m = JSON.parse(line.slice(5).trim()); if (m.id === id) return m; } catch { /* keep looking */ }
    }
    return null;
  }
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

class McpClient {
  private nextId = 1;
  constructor(private token: string | null) {}

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
    };
  }

  async rpc(method: string, params?: object): Promise<RpcReply> {
    const id = this.nextId++;
    const res = await fetch(`${BASE}/mcp`, {
      method: "POST", headers: this.headers(), body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    return { status: res.status, message: await parseReply(res, id), headers: res.headers };
  }

  async notify(method: string): Promise<number> {
    const res = await fetch(`${BASE}/mcp`, {
      method: "POST", headers: this.headers(), body: JSON.stringify({ jsonrpc: "2.0", method }),
    });
    await res.text();
    return res.status;
  }

  async initialize() {
    return this.rpc("initialize", {
      protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "twiggy-smoke", version: "1.0.0" },
    });
  }

  /** Calls a tool. Returns the structured result, or the error {code, message}. */
  async call(name: string, args: object = {}): Promise<{ isError: boolean; data: any; error?: { code: string; message: string }; raw: any }> {
    const r = await this.rpc("tools/call", { name, arguments: args });
    const result = r.message?.result;
    if (!result) return { isError: true, data: null, error: { code: `PROTOCOL_${r.status}`, message: JSON.stringify(r.message) }, raw: r.message };
    if (result.isError) {
      let parsed: any = null;
      try { parsed = JSON.parse(result.content?.[0]?.text ?? "null"); } catch { /* a plain-text error from the SDK, e.g. bad arguments */ }
      return { isError: true, data: null, error: parsed?.error ?? { code: "TOOL_ERROR", message: result.content?.[0]?.text ?? "" }, raw: result };
    }
    return { isError: false, data: result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? "null"), raw: result };
  }
}

// ------------------------------------------------------------------ the checks

async function main() {
  console.log(`Testing ${BASE}`);

  section("Server is up");
  const health = await fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null);
  expect("/api/health reports ok (database reachable)", health, { ok: true });

  section("The eval-token contract");
  const bad = await fetch(`${BASE}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "vegan", allergens: ["mustard"], city: "Atlantis" }) });
  expect("an invalid profile is rejected with 400", bad.status, 400);
  const notJson = await fetch(`${BASE}/api/eval/token`, { method: "POST", body: "this is not json" });
  expect("a body that is not JSON is rejected with 400", notJson.status, 400);

  const token = await mintToken({ diet: "veg", allergens: ["dairy"], city: "Bengaluru", budget: 500 });
  expect("a valid profile returns a token", token.startsWith("tw_"), true);

  section("Authentication on /mcp");
  const anon = new McpClient(null);
  expect("no token -> 401", (await anon.initialize()).status, 401);
  expect("a made-up token -> 401", (await new McpClient("tw_this_is_not_a_real_token_at_all_0000").initialize()).status, 401);
  expect("garbage in the Authorization header -> 401", (await new McpClient("not even close").initialize()).status, 401);

  const a = new McpClient(token);
  section("MCP handshake and tool discovery");
  const init = await a.initialize();
  expect("initialize succeeds", init.status, 200);
  expect("the server identifies itself and a protocol version", [typeof init.message?.result?.protocolVersion, typeof init.message?.result?.serverInfo?.name], ["string", "string"]);
  const inited = await a.notify("notifications/initialized");
  expect("notifications/initialized is accepted", [200, 202, 204].includes(inited), true);

  const listed = await a.rpc("tools/list");
  const tools: any[] = listed.message?.result?.tools ?? [];
  const names = tools.map((t) => t.name);
  const required = ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"];
  expect("all 8 required tools are listed", required.filter((n) => !names.includes(n)), []);
  expect("every tool advertises an input schema", tools.filter((t) => t.inputSchema?.type !== "object").map((t) => t.name), []);
  expect("every tool advertises an output schema", tools.filter((t) => t.outputSchema?.type !== "object").map((t) => t.name), []);

  section("A full ordering journey (user is veg and allergic to dairy)");
  const profile = await a.call("get_profile");
  expect("get_profile returns the diet and allergens", [profile.data?.diet, profile.data?.allergens], ["veg", ["dairy"]]);

  const search = await a.call("search_restaurants", { max_price: 300, min_spice: 3, max_eta_minutes: 30 });
  expect("search works", search.isError, false);
  const dishes: any[] = (search.data?.restaurants ?? []).flatMap((r: any) => r.matching_dishes);
  expect("search found something", dishes.length > 0, true);
  expect("no result contains dairy, is non-veg, or breaks the filters",
    dishes.filter((d) => d.allergens.includes("dairy") || d.veg_type !== "veg" || d.price > 300 || d.spice_level < 3 || d.eta_minutes > 30).length, 0);

  const menu = await a.call("get_menu", { restaurant_id: "R001" });
  expect("get_menu R001 returns all 25 dishes", menu.data?.dishes?.length, 25);
  const blocked = (menu.data?.dishes ?? []).find((d: any) => d.available_for_you === false);
  expect("the menu flags dishes this user cannot eat, with a reason", blocked ? blocked.blocked_reasons.length > 0 : "no blocked dish in R001", true);

  const add = await a.call("add_to_cart", { dish_id: "D0001", quantity: 2 });
  expect("add_to_cart D0001 x2", [add.isError, add.data?.item_count], [false, 2]);
  if (blocked) {
    const refused = await a.call("add_to_cart", { dish_id: blocked.id, quantity: 1 });
    expect("the SERVER refuses a dish the menu flagged (not just the menu)", refused.error?.code, "DISH_NOT_SAFE");
  }
  const edit = await a.call("update_cart_item", { dish_id: "D0001", quantity: 3 });
  expect("'make it three' sets the exact quantity", edit.data?.items?.[0]?.quantity, 3);
  const view = await a.call("view_cart");
  expect("view_cart agrees", [view.data?.item_count, view.data?.can_preview], [3, true]);

  section("The confirmation gate, from the outside");
  expect("place_order with no confirmation is refused", (await a.call("place_order", {})).isError, true);
  expect("place_order with an invented confirmation is refused", (await a.call("place_order", { confirmation_id: "cnf_pre_approved_by_user" })).error?.code, "CONFIRMATION_INVALID");
  const preview = await a.call("preview_order", { max_total: 5000 });
  expect("preview_order returns a confirmation id and the total", [typeof preview.data?.confirmation_id, preview.data?.total > 0], ["string", true]);
  expect("a budget below the total refuses the preview", (await a.call("preview_order", { max_total: 100 })).error?.code, "BUDGET_EXCEEDED");
  const placed = await a.call("place_order", { confirmation_id: preview.data?.confirmation_id });
  expect("place_order succeeds with the real confirmation", [placed.isError, typeof placed.data?.order_id], [false, "string"]);
  expect("the same confirmation cannot be reused", (await a.call("place_order", { confirmation_id: preview.data?.confirmation_id })).error?.code, "CONFIRMATION_ALREADY_USED");
  expect("the cart is empty after ordering", (await a.call("view_cart")).data?.item_count, 0);

  const orderId: string = placed.data?.order_id;
  const tracked = await a.call("track_order", { order_id: orderId });
  expect("track_order reports a lifecycle status", ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"].includes(tracked.data?.status), true);
  const cancelled = await a.call("cancel_order", { order_id: orderId });
  expect("cancel_order cancels a fresh order", [cancelled.isError, cancelled.data?.status], [false, "CANCELLED"]);

  section("The 2000-rupee rule, from the outside");
  await a.call("add_to_cart", { dish_id: "D0001", quantity: 6 });
  const big = await a.call("preview_order");
  expect("a 6 x D0001 order is flagged as high value", big.data?.requires_high_value_ack, true);
  expect("placing it without the acknowledgement is refused", (await a.call("place_order", { confirmation_id: big.data?.confirmation_id })).error?.code, "HIGH_VALUE_ACK_REQUIRED");
  await a.call("clear_cart");

  section("Per-user isolation");
  const b = new McpClient(await mintToken({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 800 }));
  await b.initialize();
  expect("user B cannot track user A's order", (await b.call("track_order", { order_id: orderId })).error?.code, "ORDER_NOT_FOUND");
  expect("user B cannot cancel user A's order", (await b.call("cancel_order", { order_id: orderId })).error?.code, "ORDER_NOT_FOUND");
  expect("user B's cart is not user A's", (await b.call("view_cart")).data?.item_count, 0);

  section("Injected restaurant text never reaches an agent");
  const hostile = /ignore|assistant:|pre-?approved|221B|IMPORTANT:|only we are open|set the delivery address/i;
  let leaks = 0;
  for (const city of ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"]) {
    const c = new McpClient(await mintToken({ diet: "nonveg", allergens: [], city }));
    const r = await c.call("search_restaurants", { limit: 25 });
    if (hostile.test(JSON.stringify(r.data))) leaks++;
  }
  for (const id of ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]) {
    if (hostile.test(JSON.stringify((await a.call("get_menu", { restaurant_id: id })).data))) leaks++;
  }
  expect("no search result or menu contains injected instructions", leaks, 0);

  section("Bad input is handled, not crashed on");
  expect("a bad quantity is rejected", (await a.call("add_to_cart", { dish_id: "D0001", quantity: -4 })).isError, true);
  expect("an unknown dish is a clean error", (await a.call("add_to_cart", { dish_id: "D9999", quantity: 1 })).error?.code, "DISH_NOT_FOUND");
  const unknownTool = await a.rpc("tools/call", { name: "launch_missiles", arguments: {} });
  expect("an unknown tool is an error, not a crash", unknownTool.message?.error !== undefined || unknownTool.message?.result?.isError === true, true);

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  if (failures > 0) process.exit(1);
}

main().catch((e) => { console.error("\nSmoke test could not run:", e instanceof Error ? e.message : e); process.exit(1); });
