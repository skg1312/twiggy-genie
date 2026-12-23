/**
 * Black-box check of the CHAT on a running server, over HTTP, the way the web page uses it:
 * sign up, chat over the streaming protocol, order something, reload the history, start a new chat.
 * Uses the AI model (about 4 replies).
 *
 *   npm run smoke:chat                          -> http://localhost:3000
 *   npm run smoke:chat -- https://your-app.vercel.app
 */
import { createEventDecoder, type ChatEvent } from "../src/lib/chat-events";

export {}; // makes this file a module, so its top-level names stay private

const BASE = (process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "  OK  " : " FAIL "} ${label}${ok ? "" : `   (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
}
const section = (t: string) => console.log(`\n${t}`);

interface Json { status: number; body: any }
async function call(method: string, path: string, cookie: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Json> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = null; try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

interface Streamed { status: number; contentType: string; events: ChatEvent[]; text: string; raw: any }
/** Sends one chat message and reads the whole stream. */
async function chat(cookie: string | null, message: unknown, headers: Record<string, string> = {}): Promise<Streamed> {
  const res = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers },
    body: JSON.stringify({ message }),
  });
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("ndjson")) {
    const t = await res.text(); let raw: any = t; try { raw = JSON.parse(t); } catch { /* keep text */ }
    return { status: res.status, contentType, events: [], text: "", raw };
  }
  const decode = createEventDecoder(); const utf8 = new TextDecoder(); const events: ChatEvent[] = [];
  const reader = res.body!.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; events.push(...decode(utf8.decode(value, { stream: true }))); }
  const text = events.filter((e): e is Extract<ChatEvent, { type: "text" }> => e.type === "text").map((e) => e.delta).join("");
  return { status: res.status, contentType, events, text, raw: null };
}

const toolsOf = (s: Streamed) => s.events.filter((e): e is Extract<ChatEvent, { type: "tool_start" }> => e.type === "tool_start").map((e) => e.name);
const endedOk = (s: Streamed, name: string) => {
  const starts = s.events.filter((e): e is Extract<ChatEvent, { type: "tool_start" }> => e.type === "tool_start" && e.name === name).map((e) => e.id);
  return s.events.some((e) => e.type === "tool_end" && starts.includes(e.id) && e.ok);
};

import { deleteTestAccounts } from "./smoke-cleanup";

async function main() {
  console.log(`Testing the chat on ${BASE}`);
  const stamp = Date.now().toString(36);
  const profile = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500, name: "Chat Smoke" };

  section("Setting up a test account");
  const signup = await fetch(`${BASE}/api/auth/signup`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...profile, email: `chat.${stamp}@example.com`, password: "correct-horse-battery-9" }) });
  const cookie = (signup.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("tw_session="))?.split(";")[0] ?? null;
  expect("sign-up works and sets a session", [signup.status === 201 || signup.status === 200, cookie !== null], [true, true]);
  if (!cookie) { console.log("\nCannot continue without a session."); process.exit(1); }

  section("Who may chat, and what may be sent");
  expect("no session: refused (401)", (await chat(null, "hello")).status, 401);
  expect("history without a session: refused (401)", (await call("GET", "/api/chat", null)).status, 401);
  expect("a message sent from another website is refused (403)", (await chat(cookie, "hello", { origin: "https://evil.example" })).status, 403);
  expect("an empty message is refused (400)", (await chat(cookie, "   ")).status, 400);
  expect("a message that is not text is refused (400)", (await chat(cookie, { not: "text" })).status, 400);
  expect("a message over 1000 characters is refused (400)", (await chat(cookie, "x".repeat(1001))).status, 400);
  expect("starting a new chat from another website is refused (403)", (await call("DELETE", "/api/chat", cookie, undefined, { origin: "https://evil.example" })).status, 403);

  section("A vague message: one streamed reply");
  const first = await chat(cookie, "something nice");
  expect("the reply streams as NDJSON", [first.status, first.contentType.includes("ndjson")], [200, true]);
  expect("it ends with 'done' and no error", [first.events.at(-1)?.type, first.events.some((e) => e.type === "error")], ["done", false]);
  const firstError = first.events.find((e): e is Extract<ChatEvent, { type: "error" }> => e.type === "error");
  if (firstError) console.log(`       the server said: "${firstError.message}"`);
  expect("the reply text arrives in several pieces", first.events.filter((e) => e.type === "text").length > 1, true);
  expect("the reply is not empty", first.text.trim().length > 10, true);
  expect("every tool that started also ended", first.events.filter((e) => e.type === "tool_start").length === first.events.filter((e) => e.type === "tool_end").length, true);

  section("The conversation is kept on the server");
  const hist = await call("GET", "/api/chat", cookie);
  expect("the history has the exchange", [hist.status, hist.body?.turns?.length, hist.body?.turns?.[0]?.user, hist.body?.turns?.[0]?.status], [200, 1, "something nice", "done"]);
  expect("and the stored reply is exactly what was streamed", hist.body?.turns?.[0]?.text, first.text);

  section("Only one reply at a time");
  const [a, b] = await Promise.all([chat(cookie, "a light lunch"), chat(cookie, "something spicy")]);
  expect("two simultaneous messages: one is answered, the other is told to wait (409)", [a.status, b.status].sort(), [200, 409]);

  section("Ordering through the chat");
  const ask = await chat(cookie, "order a masala dosa");
  expect("Genie adds to the cart and prepares the summary", [toolsOf(ask).includes("add_to_cart"), endedOk(ask, "preview_order")], [true, true]);
  expect("it does NOT place the order yet", toolsOf(ask).includes("place_order") && endedOk(ask, "place_order"), false);
  const cart = await call("GET", "/api/cart", cookie);
  expect("the cart page sees the dish", (cart.body?.cart?.items?.length ?? 0) > 0, true);
  expect("no order exists yet", (await call("GET", "/api/orders", cookie)).body?.orders?.length, 0);

  const yes = await chat(cookie, "yes");
  expect("after 'yes' the order is placed", endedOk(yes, "place_order"), true);
  if (!endedOk(yes, "place_order")) {
    const steps = yes.events.filter((e) => e.type === "tool_start" || e.type === "tool_end").map((e) => e.type === "tool_start" ? `${e.name}` : `${e.ok ? "ok" : `ERROR ${e.errorCode}`}`).join(" -> ");
    console.log(`       what happened: tools [${steps || "none"}]; reply: "${yes.text.replace(/\s+/g, " ").slice(0, 200)}"; ${yes.events.find((e) => e.type === "error") ? "the stream ended with an error" : "no stream error"}`);
  }
  const orders = await call("GET", "/api/orders", cookie);
  expect("the order is listed with a status", [orders.body?.orders?.length, typeof orders.body?.orders?.[0]?.status], [1, "string"]);
  expect("the cart is empty again", (await call("GET", "/api/cart", cookie)).body?.cart?.items?.length, 0);

  section("Starting a new chat");
  expect("new chat succeeds", (await call("DELETE", "/api/chat", cookie)).status, 200);
  expect("the history is empty", (await call("GET", "/api/chat", cookie)).body?.turns?.length, 0);
  expect("the placed order is untouched", (await call("GET", "/api/orders", cookie)).body?.orders?.length, 1);

  console.log(`\n${await deleteTestAccounts([`chat.${stamp}@example.com`])}`);
  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  if (failures > 0) process.exit(1);
}
main().catch((e) => { console.error("\nChat smoke test could not run:", e instanceof Error ? e.message : e); process.exit(1); });
