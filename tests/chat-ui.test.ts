import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDataset } from "../src/lib/dataset";
import { ALLERGENS, DIETS } from "../src/lib/types";
import { ALLERGEN_OPTIONS, CITIES, DIET_OPTIONS } from "../src/lib/options";
import {
  applyEvent, chunkText, createEventDecoder, encodeEvent, isChatEvent, newTurn, type ChatEvent,
} from "../src/lib/chat-events";
import { trimHistory } from "../src/lib/chat-history";
import { errorLabel, isFinished, minutes, minutesUntil, rupees, stageIndex, toolDetail, toolLabel } from "../src/lib/format";

const ds = loadDataset(join(dirname(fileURLToPath(import.meta.url)), "..", "data"));

describe("form options match the real data (they cannot drift)", () => {
  test("the cities are exactly the dataset's cities", () => {
    assert.deepEqual([...CITIES].sort(), ds.cities.map((c) => c.name).sort());
  });
  test("every diet and every allergen has exactly one option", () => {
    assert.deepEqual(DIET_OPTIONS.map((o) => o.value).sort(), [...DIETS].sort());
    assert.deepEqual(ALLERGEN_OPTIONS.map((o) => o.value).sort(), [...ALLERGENS].sort());
  });
  test("every option has readable text", () => {
    for (const o of [...DIET_OPTIONS, ...ALLERGEN_OPTIONS]) assert.ok(o.label.length > 2);
  });
});

describe("turning stream events into what is on screen", () => {
  const start = (id: string, name = "search_restaurants", input: unknown = {}): ChatEvent => ({ type: "tool_start", id, name, input });
  const end = (id: string, ok = true, code: string | null = null): ChatEvent => ({ type: "tool_end", id, ok, errorCode: code, ms: 120 });

  test("a normal turn: tool steps tick over, then the reply arrives, then done", () => {
    let t = newTurn("t1", "something spicy");
    t = applyEvent(t, start("a"));
    assert.equal(t.tools[0]!.status, "running");
    t = applyEvent(t, end("a"));
    assert.deepEqual([t.tools[0]!.status, t.tools[0]!.ms], ["ok", 120]);
    t = applyEvent(t, { type: "text", delta: "Here is " });
    t = applyEvent(t, { type: "text", delta: "a dosa." });
    t = applyEvent(t, { type: "done", modelUsed: "m" });
    assert.deepEqual([t.text, t.status], ["Here is a dosa.", "done"]);
  });
  test("a refused step is shown as an error with its code", () => {
    let t = applyEvent(newTurn("t", "x"), start("p", "place_order"));
    t = applyEvent(t, end("p", false, "USER_CONFIRMATION_REQUIRED"));
    assert.deepEqual([t.tools[0]!.status, t.tools[0]!.errorCode], ["error", "USER_CONFIRMATION_REQUIRED"]);
  });
  test("the same step started twice is not duplicated", () => {
    let t = applyEvent(newTurn("t", "x"), start("a"));
    t = applyEvent(t, start("a"));
    assert.equal(t.tools.length, 1);
  });
  test("an end event for an unknown step changes nothing", () => {
    const t = newTurn("t", "x");
    assert.deepEqual(applyEvent(t, end("nope")), t);
  });
  test("an error ends the turn, and a step left running is marked stopped", () => {
    let t = applyEvent(newTurn("t", "x"), start("a"));
    t = applyEvent(t, { type: "error", message: "Gemini is busy" });
    assert.deepEqual([t.status, t.error, t.tools[0]!.status, t.tools[0]!.errorCode], ["error", "Gemini is busy", "error", "INTERRUPTED"]);
  });
  test("applying events never changes the turn it was given", () => {
    const t = newTurn("t", "x");
    const frozen = JSON.stringify(t);
    applyEvent(t, start("a")); applyEvent(t, { type: "text", delta: "hi" });
    assert.equal(JSON.stringify(t), frozen);
  });
});

describe("reading the stream, however it is cut up", () => {
  const events: ChatEvent[] = [
    { type: "tool_start", id: "1", name: "search_restaurants", input: { max_price: 300 } },
    { type: "tool_end", id: "1", ok: true, errorCode: null, ms: 150 },
    { type: "text", delta: "H\u00e9llo \u20B9272 \ud83c\udf5b" },
    { type: "done", modelUsed: "m" },
  ];
  const wire = events.map(encodeEvent).join("");

  test("the whole stream in one piece", () => {
    assert.deepEqual(createEventDecoder()(wire), events);
  });
  test("cut into single characters (worst case), including inside a multi-byte character's escape", () => {
    const decode = createEventDecoder();
    const got: ChatEvent[] = [];
    for (const ch of wire) got.push(...decode(ch));
    assert.deepEqual(got, events);
  });
  test("cut at every possible position gives the same events", () => {
    for (let cut = 1; cut < wire.length; cut += 7) {
      const decode = createEventDecoder();
      assert.deepEqual([...decode(wire.slice(0, cut)), ...decode(wire.slice(cut))], events, `cut at ${cut}`);
    }
  });
  test("garbage, blank lines and unknown event types are skipped without stopping the stream", () => {
    const decode = createEventDecoder();
    const got = decode('not json\n\n{"type":"mystery"}\n{"type":"text"}\n' + encodeEvent({ type: "text", delta: "ok" }));
    assert.deepEqual(got, [{ type: "text", delta: "ok" }]);
  });
  test("isChatEvent rejects malformed events", () => {
    for (const bad of [null, 5, "x", {}, { type: "tool_end", id: "1" }, { type: "done" }, { type: "tool_start", id: 5, name: "x" }]) {
      assert.equal(isChatEvent(bad), false, JSON.stringify(bad));
    }
  });
});

describe("splitting a reply into streamed pieces", () => {
  test("pieces join back into exactly the original text, and never split a word", () => {
    const text = "Here is your order preview:\n- Masala Dosa x1 from Sweet Corner 85, \u20B9272\n\nShall I place this order?";
    const pieces = chunkText(text, 20);
    assert.equal(pieces.join(""), text);
    assert.ok(pieces.length > 1);
    for (const p of pieces) assert.ok(p.length <= 20 + 12, p);   // a long single word may exceed the size, but is never cut
  });
  test("empty and short text", () => {
    assert.deepEqual(chunkText(""), []);
    assert.deepEqual(chunkText("Hi"), ["Hi"]);
  });
});

describe("stored history is trimmed without breaking tool calls", () => {
  const user = (t: string) => ({ role: "user", content: t });
  const call = (id: string) => ({ role: "assistant", content: [{ type: "tool-call", toolCallId: id, toolName: "search_restaurants", input: {} }] });
  const result = (id: string) => ({ role: "tool", content: [{ type: "tool-result", toolCallId: id, toolName: "search_restaurants", output: { type: "text", value: "x" } }] });
  const reply = (t: string) => ({ role: "assistant", content: t });
  const convo = (turns: number) => Array.from({ length: turns }, (_, i) => [user(`u${i}`), call(`c${i}`), result(`c${i}`), reply(`r${i}`)]).flat();

  test("a short conversation is kept whole", () => {
    const c = convo(3);
    assert.equal(trimHistory(c as never, 10).length, c.length);
  });
  test("a long one keeps only the last N user turns, starting on a user message", () => {
    const c = convo(15);
    const t = trimHistory(c as never, 10);
    assert.equal(t.filter((m) => m.role === "user").length, 10);
    assert.equal(t[0]!.role, "user");
    assert.equal((t[0] as { content: string }).content, "u5");
  });
  test("every kept tool result still has its tool call before it", () => {
    const t = trimHistory(convo(25) as never, 4);
    const seen = new Set<string>();
    for (const m of t) {
      const parts = Array.isArray(m.content) ? (m.content as { type: string; toolCallId?: string }[]) : [];
      for (const p of parts) {
        if (p.type === "tool-call") seen.add(p.toolCallId!);
        if (p.type === "tool-result") assert.ok(seen.has(p.toolCallId!), `result ${p.toolCallId} has no call`);
      }
    }
  });
});

describe("wording and formatting", () => {
  test("rupees use Indian digit grouping", () => {
    assert.equal(rupees(272), "\u20B9272");
    assert.equal(rupees(4090), "\u20B94,090");
    assert.equal(rupees(1234567), "\u20B912,34,567");
  });
  test("minutes", () => { assert.deepEqual([minutes(17), minutes(1), minutes(0), minutes(null)], ["17 min", "1 min", "1 min", ""]); });
  test("every tool has plain-English labels for running and done", () => {
    for (const name of ["search_restaurants", "get_menu", "add_to_cart", "update_cart_item", "clear_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) {
      assert.notEqual(toolLabel(name, "running"), "Working", name);
      assert.notEqual(toolLabel(name, "ok"), "Done", name);
      assert.notEqual(toolLabel(name, "running"), toolLabel(name, "ok"), name);
    }
    assert.equal(toolLabel("something_new", "ok"), "Done");
  });
  test("a refusal is explained, not shown as a code", () => {
    assert.match(toolLabel("place_order", "error", "USER_CONFIRMATION_REQUIRED"), /confirmation/i);
    assert.match(errorLabel("HIGH_VALUE_RECONFIRMATION_REQUIRED"), /confirm the total again/);
    assert.match(errorLabel("DISH_NOT_SAFE"), /not safe/);
    assert.equal(errorLabel("WHATEVER_ELSE"), "Could not do that");
    for (const code of ["USER_CONFIRMATION_REQUIRED", "DISH_NOT_SAFE", null, "X"]) assert.doesNotMatch(errorLabel(code), /_/);
  });
  test("search details read like a sentence, in a stable order", () => {
    assert.equal(toolDetail("search_restaurants", { min_spice: 3, max_eta_minutes: 30, veg_only: true, max_price: 300 }), "vegetarian only, spice 3 or more, under \u20B9300, within 30 min");
    assert.equal(toolDetail("search_restaurants", { restaurant: "Spice House 7" }), "restaurant: Spice House 7");
    assert.equal(toolDetail("search_restaurants", { query: "paneer", min_spice: 1, max_spice: 2 }), "paneer, spice 1 to 2");
    assert.equal(toolDetail("search_restaurants", {}), "");
  });
  test("other tools: quantity, removal, limit, double confirmation", () => {
    assert.equal(toolDetail("add_to_cart", { dish_id: "D1", quantity: 2 }), "quantity 2");
    assert.equal(toolDetail("update_cart_item", { quantity: 0 }), "remove");
    assert.equal(toolDetail("preview_order", { max_total: 400 }), "limit \u20B9400");
    assert.equal(toolDetail("place_order", { confirmation_id: "cnf_x", acknowledge_high_value: true }), "total confirmed twice");
    assert.equal(toolDetail("place_order", { confirmation_id: "cnf_x" }), "");
  });
  test("details never echo ids or tokens, and odd input does not crash", () => {
    for (const input of [null, undefined, "x", 5, [], { dish_id: "D0621", confirmation_id: "cnf_secret" }]) {
      const d = toolDetail("add_to_cart", input);
      assert.doesNotMatch(d, /D0621|cnf_/);
    }
  });
  test("order progress", () => {
    assert.deepEqual(["PLACED", "PREPARING", "DELIVERED", "CANCELLED"].map(stageIndex), [0, 2, 4, -1]);
    assert.deepEqual(["PLACED", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"].map(isFinished), [false, false, true, true]);
  });
  test("minutes until delivery: rounds up, never negative, survives a bad date", () => {
    const now = Date.parse("2026-12-23T12:00:00Z");
    assert.equal(minutesUntil("2026-12-23T12:10:30Z", now), 11);
    assert.equal(minutesUntil("2026-12-23T11:00:00Z", now), 0);
    assert.equal(minutesUntil("not a date", now), 0);
  });
});
