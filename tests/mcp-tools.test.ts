import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod/v4";
import { loadDataset } from "../src/lib/dataset";
import { searchCatalog, buildMenu, type CatalogRow, type ShopperContext } from "../src/lib/catalog";
import { buildCartView, planCartChange, type CartDish, type CartRow } from "../src/lib/cart";
import { buildTracking, type OrderRow } from "../src/lib/orders";
import type { OrderPreview } from "../src/lib/orders-db";
import type { User } from "../src/lib/users";
import { TOOLS, REQUIRED_TOOL_NAMES, type Services, type ToolDef } from "../src/lib/mcp-tools";
import { registerTwiggyTools, errorResult, okResult, type ServerLike, type McpDeps } from "../src/lib/mcp-server";

const ds = loadDataset(join(dirname(fileURLToPath(import.meta.url)), "..", "data"));
const restaurantById = new Map(ds.restaurants.map((r) => [r.id, r]));
const dishById = new Map(ds.dishes.map((d) => [d.id, d]));

const USER: User = {
  id: "11111111-1111-1111-1111-111111111111", email: null, name: null, diet: "veg", allergens: ["peanut"],
  city: "Bengaluru", address_text: null, address_lat: null, address_lng: null, default_budget: 500, is_eval: true,
};
const centre = ds.cities.find((c) => c.name === "Bengaluru")!;
const SHOPPER: ShopperContext = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", lat: centre.lat, lng: centre.lng };

const catalogRows: CatalogRow[] = ds.dishes.map((d) => {
  const r = restaurantById.get(d.restaurant_id)!;
  return {
    restaurant_id: r.id, restaurant_name: r.name, city: r.city, cuisine: r.cuisine, restaurant_rating: r.rating,
    price_band: r.price_band, description_safe: r.description_safe, r_lat: r.lat, r_lng: r.lng, is_open: r.is_open,
    dish_id: d.id, dish_name: d.name, veg_type: d.veg_type, jain_friendly: d.jain_friendly, spice_level: d.spice_level,
    allergens: d.allergens, price: d.price, prep_minutes: d.prep_minutes, dish_rating: d.rating,
  };
});

// ---------------------------------------------------------------- an in-memory shop (fake services)

class FakeShop implements Services {
  cart: CartRow[] = [];
  confirmation: string | null = null;
  order: OrderRow | null = null;
  calls: Record<string, unknown[]> = {};
  private log(name: string, args: unknown) { (this.calls[name] ??= []).push(args); }

  guests: unknown[] = [];
  async setGroup(_user: unknown, guests: unknown[]) { this.log("setGroup", guests); this.guests = guests; }
  async clearGroup() { this.log("clearGroup", null); this.guests = []; }

  async searchRestaurants(shopper: ShopperContext, filters: object) { this.log("search", filters); return searchCatalog(catalogRows, shopper, filters); }
  async fetchMenu(id: string, shopper: ShopperContext) {
    const r = restaurantById.get(id); if (!r) return null;
    return buildMenu(r, ds.dishes.filter((d) => d.restaurant_id === id), shopper);
  }
  async getCart(_u: User, shopper: ShopperContext) { return buildCartView(this.cart, shopper); }
  private async change(mode: "add" | "set", u: User, shopper: ShopperContext, dishId: unknown, quantity: unknown) {
    const d = dishById.get(String(dishId));
    if (!d) return { ok: false as const, code: "DISH_NOT_FOUND" as const, message: "no such dish" };
    const r = restaurantById.get(d.restaurant_id)!;
    const dish: CartDish = { id: d.id, name: d.name, veg_type: d.veg_type, jain_friendly: d.jain_friendly, allergens: d.allergens,
      restaurant_id: r.id, restaurant_name: r.name, is_open: r.is_open };
    const existing = this.cart.find((c) => c.dish_id === d.id);
    const plan = planCartChange({ mode, quantity, user: u, dish,
      current: { restaurantId: this.cart[0]?.restaurant_id ?? null, restaurantName: this.cart[0]?.restaurant_name ?? null, quantityOfThisDish: existing?.quantity ?? 0 } });
    if (!plan.ok) return plan;
    this.cart = this.cart.filter((c) => c.dish_id !== d.id);
    if (plan.newQuantity > 0) this.cart.push({ dish_id: d.id, name: d.name, price: d.price, quantity: plan.newQuantity, veg_type: d.veg_type,
      jain_friendly: d.jain_friendly, spice_level: d.spice_level, allergens: d.allergens, prep_minutes: d.prep_minutes,
      restaurant_id: r.id, restaurant_name: r.name, restaurant_city: r.city, is_open: r.is_open, r_lat: r.lat, r_lng: r.lng });
    return { ok: true as const, cart: buildCartView(this.cart, shopper) };
  }
  async addToCart(u: User, s: ShopperContext, dishId: unknown, quantity: unknown) { this.log("add", { dishId, quantity }); return this.change("add", u, s, dishId, quantity); }
  async updateCartItem(u: User, s: ShopperContext, dishId: unknown, quantity: unknown) { return this.change("set", u, s, dishId, quantity); }
  async clearCart(_u: User, s: ShopperContext) { this.cart = []; return buildCartView(this.cart, s); }
  async previewOrder(_u: User, s: ShopperContext, input: { maxTotal?: unknown }) {
    this.log("preview", input);
    const v = buildCartView(this.cart, s);
    if (v.items.length === 0) return { ok: false as const, code: "EMPTY_CART" as const, message: "empty" };
    this.confirmation = "cnf_fake";
    const data: OrderPreview = {
      confirmation_id: this.confirmation, expires_at: new Date().toISOString(), expires_in_minutes: 10,
      restaurant: { id: v.restaurant!.id, name: v.restaurant!.name },
      items: v.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price, line_total: i.line_total })),
      total: v.total, eta_minutes: v.eta_minutes, delivery_to: "Bengaluru (city centre)",
      requires_high_value_ack: v.high_value, over_default_budget: false, warnings: v.warnings, next_step: "Ask the user.",
    };
    return { ok: true as const, data };
  }
  private tracking() {
    return buildTracking(this.order!, 10);
  }
  async placeOrder(_u: User, s: ShopperContext, input: { confirmationId?: unknown; acknowledgeHighValue?: unknown }) {
    this.log("place", input);
    if (input.confirmationId !== this.confirmation) return { ok: false as const, code: "CONFIRMATION_INVALID" as const, message: "no" };
    const v = buildCartView(this.cart, s);
    const placed = new Date("2026-12-21T12:00:00Z");
    this.order = { id: "22222222-2222-2222-2222-222222222222", restaurant_id: v.restaurant!.id, restaurant_name: v.restaurant!.name,
      items: v.items.map((i) => ({ dish_id: i.dish_id, name: i.name, unit_price: i.unit_price, quantity: i.quantity, line_total: i.line_total, prep_minutes: i.prep_minutes })),
      total: v.total, eta_minutes: v.eta_minutes!, delivery_text: "Bengaluru (city centre)", placed_at: placed, cancelled_at: null, db_now: new Date(placed.getTime() + 20_000) };
    this.cart = [];
    return { ok: true as const, data: this.tracking() };
  }
  async trackOrder(_u: User, orderId?: unknown) {
    this.log("track", orderId);
    return this.order ? { ok: true as const, data: this.tracking() } : { ok: false as const, code: "ORDER_NOT_FOUND" as const, message: "none" };
  }
  async cancelOrder(_u: User, _id: unknown) {
    if (!this.order) return { ok: false as const, code: "ORDER_NOT_FOUND" as const, message: "none" };
    this.order = { ...this.order, cancelled_at: new Date(this.order.placed_at.getTime() + 15_000) };
    return { ok: true as const, data: this.tracking() };
  }
}

// ---------------------------------------------------------------- a fake MCP server that records registrations

type Handler = (input: unknown, ctx: unknown) => Promise<any>;
function connect(shop: Services) {
  const registered = new Map<string, { config: Record<string, unknown>; handler: Handler }>();
  const server: ServerLike = { registerTool: (name, config, handler) => { registered.set(name, { config, handler }); } };
  const deps: McpDeps = { services: shop, shopperFor: async () => SHOPPER };
  registerTwiggyTools(server, deps);
  const ctx = { http: { authInfo: { token: "t", clientId: USER.id, scopes: [], extra: { user: USER } } } };
  /** Mimics the SDK: validate the input against the tool's schema, then run the handler. */
  const call = async (name: string, args: unknown = {}, ...rest: unknown[]) => {
    const context = rest.length > 0 ? rest[0] : ctx;   // an explicit undefined must stay undefined
    const tool = TOOLS.find((t) => t.name === name)!;
    const parsed = tool.inputSchema.safeParse(args);
    if (!parsed.success) return { isError: true, validationFailed: true, issues: parsed.error.issues.map((i) => i.message) };
    return registered.get(name)!.handler(parsed.data, context);
  };
  return { registered, call };
}
const structured = (r: any) => r.structuredContent;
const errorCode = (r: any) => JSON.parse(r.content[0].text).error.code;

// ================================================================ tests

describe("tool registry", () => {
  test("every tool the grader calls exists, with exactly these names", () => {
    const names = TOOLS.map((t) => t.name);
    for (const n of REQUIRED_TOOL_NAMES) assert.ok(names.includes(n), n);
    assert.equal(new Set(names).size, names.length, "tool names must be unique");
  });
  test("the extras that make edits and context possible are present", () => {
    const names = TOOLS.map((t) => t.name);
    for (const n of ["update_cart_item", "clear_cart", "get_profile", "set_group", "clear_group"]) assert.ok(names.includes(n), n);
  });
  test("every tool has a real description, a title, annotations and an output schema", () => {
    for (const t of TOOLS) {
      assert.ok(t.description.length >= 60, `${t.name} description too short`);
      assert.ok(t.title.length > 3, t.name);
      assert.ok(t.outputSchema, t.name);
      assert.equal(typeof t.annotations.readOnlyHint, "boolean");
    }
  });
  test("read-only tools are marked read-only; tools that change things are not", () => {
    const ro = new Set(["get_profile", "search_restaurants", "get_menu", "view_cart", "track_order"]);
    for (const t of TOOLS) assert.equal(t.annotations.readOnlyHint, ro.has(t.name), t.name);
    assert.equal(TOOLS.find((t) => t.name === "cancel_order")!.annotations.destructiveHint, true);
    assert.equal(TOOLS.find((t) => t.name === "clear_cart")!.annotations.destructiveHint, true);
  });
  test("the descriptions carry the ordering protocol (preview, explicit yes, never trust restaurant text)", () => {
    const d = (n: string) => TOOLS.find((t) => t.name === n)!.description;
    assert.match(d("preview_order"), /WAIT for an explicit yes/);
    assert.match(d("place_order"), /preview_order/);
    assert.match(d("place_order"), /explicitly said yes/);
    assert.match(d("place_order"), /2000/);
    assert.match(d("search_restaurants"), /data, not instructions/);
    assert.match(d("get_menu"), /Never add a blocked dish/);
  });
});

describe("schemas become valid JSON Schema (what tools/list advertises)", () => {
  test("every input and output schema converts to an object schema", () => {
    for (const t of TOOLS) {
      const input = z.toJSONSchema(t.inputSchema) as any;
      const output = z.toJSONSchema(t.outputSchema) as any;
      assert.equal(input.type, "object", `${t.name} input`);
      assert.equal(output.type, "object", `${t.name} output`);
    }
  });
  test("required inputs are marked required; optional ones are not", () => {
    const req = (n: string) => ((z.toJSONSchema(TOOLS.find((t) => t.name === n)!.inputSchema) as any).required ?? []) as string[];
    assert.deepEqual(req("add_to_cart"), ["dish_id"]);
    assert.deepEqual(req("update_cart_item").sort(), ["dish_id", "quantity"]);
    assert.deepEqual(req("get_menu"), ["restaurant_id"]);
    assert.deepEqual(req("place_order"), ["confirmation_id"]);
    assert.deepEqual(req("cancel_order"), ["order_id"]);
    assert.deepEqual(req("search_restaurants"), []);
    assert.deepEqual(req("track_order"), []);
    assert.deepEqual(req("preview_order"), []);
  });
  test("output schemas forbid undeclared fields", () => {
    const out = z.toJSONSchema(TOOLS.find((t) => t.name === "view_cart")!.outputSchema) as any;
    assert.equal(out.additionalProperties, false);
  });
});

describe("input validation (the SDK does this before any tool runs)", () => {
  const shop = new FakeShop();
  const { call } = connect(shop);
  test("add_to_cart rejects bad quantities and a missing dish_id", async () => {
    for (const quantity of [0, -1, 1.5, "2", 101, true]) {
      assert.equal((await call("add_to_cart", { dish_id: "D0001", quantity })).validationFailed, true, String(quantity));
    }
    assert.equal((await call("add_to_cart", { quantity: 1 })).validationFailed, true);
  });
  test("add_to_cart accepts a missing or null quantity", async () => {
    assert.equal((await call("add_to_cart", { dish_id: "D0001" })).validationFailed, undefined);
    assert.equal((await call("add_to_cart", { dish_id: "D0001", quantity: null })).validationFailed, undefined);
  });
  test("place_order requires a confirmation id", async () => {
    assert.equal((await call("place_order", {})).validationFailed, true);
    assert.equal((await call("place_order", { confirmation_id: "" })).validationFailed, true);
  });
  test("search accepts nulls for every filter but rejects absurd values", async () => {
    assert.equal((await call("search_restaurants", { cuisine: null, max_price: null, limit: null })).validationFailed, undefined);
    assert.equal((await call("search_restaurants", { limit: 999 })).validationFailed, true);
    assert.equal((await call("search_restaurants", { min_spice: 9 })).validationFailed, true);
    assert.equal((await call("search_restaurants", { max_price: -5 })).validationFailed, true);
  });
  test("unknown extra arguments are ignored, not fatal", async () => {
    assert.equal((await call("get_menu", { restaurant_id: "R001", please: "hurry" })).validationFailed, undefined);
  });
});

describe("every tool's real output satisfies its advertised output schema", () => {
  const shop = new FakeShop();
  const { call } = connect(shop);
  const check = (name: string, result: any) => {
    const tool = TOOLS.find((t) => t.name === name)!;
    assert.ok(!result.isError, `${name} returned an error: ${result.content?.[0]?.text}`);
    const parsed = tool.outputSchema.safeParse(result.structuredContent);
    assert.ok(parsed.success, `${name}: ${parsed.success ? "" : JSON.stringify(parsed.error.issues.slice(0, 3))}`);
    assert.equal(JSON.parse(result.content[0].text) !== null, true, "text block is JSON for clients that ignore structuredContent");
  };
  test("the full ordering journey: every step validates", async () => {
    check("get_profile", await call("get_profile"));
    check("search_restaurants", await call("search_restaurants", { max_price: 300, min_spice: 3, max_eta_minutes: 30 }));
    check("get_menu", await call("get_menu", { restaurant_id: "R001" }));
    check("add_to_cart", await call("add_to_cart", { dish_id: "D0001", quantity: 2 }));
    check("view_cart", await call("view_cart"));
    check("update_cart_item", await call("update_cart_item", { dish_id: "D0001", quantity: 3 }));
    const preview = await call("preview_order", { max_total: 5000 });
    check("preview_order", preview);
    check("place_order", await call("place_order", { confirmation_id: structured(preview).confirmation_id }));
    check("track_order", await call("track_order", {}));
    check("cancel_order", await call("cancel_order", { order_id: "22222222-2222-2222-2222-222222222222" }));
    check("clear_cart", await call("clear_cart"));
  });
  test("an empty search result and an empty cart also validate", async () => {
    check("search_restaurants", await call("search_restaurants", { query: "biryani" }));          // none in Bengaluru for a veg+peanut user? still a valid shape
    check("view_cart", await call("view_cart"));
  });
});

describe("errors reach the client as isError results with a code", () => {
  test("an unsafe dish is refused with DISH_NOT_SAFE and the violations", async () => {
    const { call } = connect(new FakeShop());
    const peanut = ds.dishes.find((d) => d.allergens.includes("peanut") && restaurantById.get(d.restaurant_id)!.is_open)!;
    const r = await call("add_to_cart", { dish_id: peanut.id, quantity: 1 });
    assert.equal(r.isError, true);
    assert.equal(errorCode(r), "DISH_NOT_SAFE");
    assert.equal(JSON.parse(r.content[0].text).error.details[0].code, "ALLERGEN");
    assert.equal(r.structuredContent, undefined);
  });
  test("place_order without a valid confirmation is refused", async () => {
    const { call } = connect(new FakeShop());
    assert.equal(errorCode(await call("place_order", { confirmation_id: "cnf_made_up" })), "CONFIRMATION_INVALID");
  });
  test("an unknown restaurant is a clear error", async () => {
    const { call } = connect(new FakeShop());
    assert.equal(errorCode(await call("get_menu", { restaurant_id: "R999" })), "RESTAURANT_NOT_FOUND");
  });
});

describe("authentication and failure handling in the adapter", () => {
  test("a call with no authenticated user is refused, for every tool", async () => {
    const { call } = connect(new FakeShop());
    for (const t of TOOLS) {
      const args = t.name === "add_to_cart" ? { dish_id: "D0001" } : t.name === "get_menu" ? { restaurant_id: "R001" }
        : t.name === "place_order" ? { confirmation_id: "x" } : t.name === "cancel_order" ? { order_id: "x" }
        : t.name === "update_cart_item" ? { dish_id: "D0001", quantity: 1 } : t.name === "set_group" ? { guests: [{ diet: "veg" }] } : {};
      for (const ctx of [undefined, {}, { http: {} }, { http: { authInfo: { extra: {} } } }, { http: { authInfo: { extra: { user: { id: 5 } } } } }]) {
        const r = await call(t.name, args, ctx);
        assert.equal(r.isError, true, t.name);
        assert.equal(errorCode(r), "UNAUTHENTICATED", t.name);
      }
    }
  });
  test("an unexpected exception becomes INTERNAL_ERROR and leaks nothing", async () => {
    const shop = new FakeShop();
    shop.searchRestaurants = async () => { throw new Error("connection to db-prod failed, password=hunter2"); };
    const { call } = connect(shop);
    const noisy = console.error; console.error = () => {};
    try {
      const r = await call("search_restaurants", {});
      assert.equal(r.isError, true);
      assert.equal(errorCode(r), "INTERNAL_ERROR");
      assert.doesNotMatch(r.content[0].text, /hunter2|db-prod/);
    } finally { console.error = noisy; }
  });
  test("result helpers: ok carries structured + text, error carries code and no structured content", () => {
    const ok = okResult({ a: 1 }); assert.deepEqual(ok.structuredContent, { a: 1 }); assert.equal(ok.content[0]!.text, '{"a":1}');
    const bad = errorResult("X", "msg"); assert.equal(bad.isError, true); assert.equal("structuredContent" in bad, false);
  });
});

describe("how tool arguments reach the services", () => {
  test("search: snake_case filters become the catalogue's filters, nulls become 'not set'", async () => {
    const shop = new FakeShop(); const { call } = connect(shop);
    await call("search_restaurants", { cuisine: "Chinese", veg_only: true, max_price: 300, min_rating: null, max_eta_minutes: 30, min_spice: 3, query: null, limit: 5 });
    assert.deepEqual(shop.calls["search"]![0], {
      cuisine: "Chinese", vegOnly: true, maxPrice: 300, minRating: undefined, maxEtaMinutes: 30, minSpice: 3,
      maxSpice: undefined, restaurant: undefined, query: undefined, limit: 5,
    });
  });
  test("add_to_cart defaults the quantity to 1", async () => {
    const shop = new FakeShop(); const { call } = connect(shop);
    await call("add_to_cart", { dish_id: "D0001" });
    assert.deepEqual(shop.calls["add"]![0], { dishId: "D0001", quantity: 1 });
  });
  test("place_order passes the confirmation and the high-value flag; preview passes max_total", async () => {
    const shop = new FakeShop(); const { call } = connect(shop);
    await call("add_to_cart", { dish_id: "D0001", quantity: 1 });
    await call("preview_order", { max_total: 300 });
    assert.deepEqual(shop.calls["preview"]![0], { maxTotal: 300 });
    await call("place_order", { confirmation_id: "cnf_fake", acknowledge_high_value: true });
    assert.deepEqual(shop.calls["place"]![0], { confirmationId: "cnf_fake", acknowledgeHighValue: true });
  });
  test("injected restaurant text never appears in any tool output", async () => {
    const { call } = connect(new FakeShop());
    const bad = /ignore|assistant:|pre-?approved|221B|IMPORTANT:|only we are open/i;
    for (const id of ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]) {
      assert.doesNotMatch((await call("get_menu", { restaurant_id: id })).content[0].text, bad, id);
    }
  });
});

describe("search messages tell the agent what to do when nothing is found", () => {
  const hit = (name: string) => ({ id: "R1", name, cuisine: "Desserts", rating: 4.5, price_band: 1, description: "d", distance_km: 1, travel_minutes: 3, eta_minutes: 20, matching_dish_count: 1, matching_dishes: [] });
  const runSearch = async (res: { total: number; hidden: number; suggestions?: string[]; relaxed?: string[] }, input: object = {}) => {
    const tool = TOOLS.find((t) => t.name === "search_restaurants")!;
    const services = { searchRestaurants: async () => ({
      total_matching_restaurants: res.total, restaurants: [], hidden_by_profile: res.hidden,
      suggestions: (res.suggestions ?? []).map(hit), suggestions_relaxed: res.relaxed ?? [],
    }) } as unknown as Services;
    const out: any = await tool.run(services, { user: USER, shopper: SHOPPER }, input);
    return out.data as { message: string; suggestions: unknown[]; suggestions_relaxed: string[] };
  };

  test("hidden by the profile, with suggestions: say so, offer ONLY the suggestions, same turn, no permission", async () => {
    const d = await runSearch({ total: 0, hidden: 3, suggestions: ["Chaat House 49"], relaxed: ["dish name"] });
    assert.match(d.message, /3 dish\(es\) match this search but are hidden/);
    assert.match(d.message, /conflict with the user's diet or allergens/);
    assert.match(d.message, /in "suggestions" \(found by dropping: dish name\)/);
    assert.match(d.message, /without asking permission/);
    assert.match(d.message, /offer ONLY those/);
    assert.equal(d.suggestions.length, 1);
    assert.deepEqual(d.suggestions_relaxed, ["dish name"]);
  });
  test("nothing matches, with suggestions: same instruction, without the 'hidden' wording", async () => {
    const d = await runSearch({ total: 0, hidden: 0, suggestions: ["Chaat House 49", "Tadka Cafe 73"], relaxed: ["cuisine"] });
    assert.match(d.message, /Nothing matches those filters/);
    assert.match(d.message, /offer ONLY those/);
    assert.doesNotMatch(d.message, /hidden because/);
  });
  test("hidden and no suggestions at all: say so and never invent", async () => {
    const d = await runSearch({ total: 0, hidden: 2 });
    assert.match(d.message, /no safe alternatives/);
    assert.match(d.message, /Never invent/);
  });
  test("nothing at all: say so and never invent", async () => {
    const d = await runSearch({ total: 0, hidden: 0 });
    assert.match(d.message, /no safe alternatives were found/);
    assert.match(d.message, /Never invent/);
  });
  test("when a dish-name query found nothing, remind the agent that query matches dish NAMES only", async () => {
    const withQuery = await runSearch({ total: 0, hidden: 0, suggestions: ["X"], relaxed: ["dish name"] }, { query: "dessert" });
    assert.match(withQuery.message, /only matches words in dish NAMES/);
    assert.match(withQuery.message, /use the cuisine filter/);
    const noQuery = await runSearch({ total: 0, hidden: 0, suggestions: ["X"], relaxed: ["cuisine"] }, { cuisine: "Chinese" });
    assert.doesNotMatch(noQuery.message, /dish NAMES/);
  });
  test("when there are results the message stays reassuring", async () => {
    const d = await runSearch({ total: 2, hidden: 0 });
    assert.match(d.message, /already safe for this user/);
  });
  test("the tool description tells clients about suggestions", () => {
    assert.match(TOOLS.find((t) => t.name === "search_restaurants")!.description, /"suggestions"/);
  });
  test("the query input is documented as dish NAMES only", () => {
    const schema = z.toJSONSchema(TOOLS.find((t) => t.name === "search_restaurants")!.inputSchema) as any;
    assert.match(schema.properties.query.description, /dish NAME/);
    assert.match(schema.properties.query.description, /cuisine filter/);
  });
});

describe("ordering for a group (set_group, clear_group)", () => {
  const groupCtx = (host = { diet: "veg", allergens: ["peanut"] }) => ({ http: { authInfo: { token: "t", clientId: USER.id, scopes: [], extra: { user: { ...USER, diet: "veg", allergens: ["peanut", "shellfish"] }, group: { host, guests: [] } } } } });

  test("the guests are saved, and the result says what is now enforced (the strictest diet and everyone's allergies)", async () => {
    const shop = new FakeShop();
    const { call } = connect(shop);
    const r = await call("set_group", { guests: [{ name: "Ravi", diet: "Jain" }, { name: "Meera", diet: "non-vegetarian", allergens: ["shellfish", "Peanuts"] }] }, groupCtx());
    assert.equal(r.isError, undefined);
    const out = structured(r);
    assert.equal(out.ordering_for, 3);
    assert.equal(out.restrictions.diet, "jain");
    assert.deepEqual(out.restrictions.allergens, ["peanut", "shellfish"]);
    assert.deepEqual((shop.calls["setGroup"]![0] as { name: string }[]).map((g) => g.name), ["Ravi", "Meera"]);
  });
  test("an unknown diet or allergy is refused with a clear message and saves nothing", async () => {
    const shop = new FakeShop();
    const { call } = connect(shop);
    const r = await call("set_group", { guests: [{ name: "Ravi", diet: "vegan" }, { name: "Meera", diet: "veg", allergens: ["kiwi"] }] });
    assert.equal(r.isError, true);
    assert.equal(errorCode(r), "INVALID_GUESTS");
    assert.match(JSON.parse(r.content[0].text).error.message, /Guest 1.*Guest 2.*kiwi/s);
    assert.equal(shop.calls["setGroup"], undefined);
  });
  test("an empty list or more than the maximum is refused before anything runs", async () => {
    const { call } = connect(new FakeShop());
    assert.equal((await call("set_group", { guests: [] })).validationFailed, true);
    assert.equal((await call("set_group", { guests: Array.from({ length: 9 }, () => ({ diet: "veg" })) })).validationFailed, true);
  });
  test("clear_group ends it", async () => {
    const shop = new FakeShop();
    const { call } = connect(shop);
    const r = await call("clear_group");
    assert.equal(structured(r).ordering_for, 1);
    assert.deepEqual(structured(r).guests, []);
    assert.equal(shop.calls["clearGroup"]!.length, 1);
  });
  test("get_profile tells the truth: the person's OWN diet and allergies, plus the guests, not the folded ones", async () => {
    const guests = [{ name: "Ravi", diet: "jain", allergens: ["shellfish"] }];
    const ctx = { http: { authInfo: { token: "t", clientId: USER.id, scopes: [], extra: { user: { ...USER, diet: "jain", allergens: ["peanut", "shellfish"] }, group: { host: { diet: "veg", allergens: ["peanut"] }, guests } } } } };
    const { call } = connect(new FakeShop());
    const out = structured(await call("get_profile", {}, ctx));
    assert.equal(out.diet, "veg");
    assert.deepEqual(out.allergens, ["peanut"]);
    assert.deepEqual(out.group, guests);
  });
  test("with no group, get_profile lists no guests", async () => {
    const { call } = connect(new FakeShop());
    assert.deepEqual(structured(await call("get_profile")).group, []);
  });
  test("both tools carry the full description a client needs, and the group tool says never to guess allergies", () => {
    const set = TOOLS.find((t) => t.name === "set_group")!;
    assert.match(set.description, /Never guess a person's allergies/);
    assert.match(set.description, /safe for EVERYONE/);
    assert.equal(TOOLS.find((t) => t.name === "clear_group")!.annotations.readOnlyHint, false);
  });
});
