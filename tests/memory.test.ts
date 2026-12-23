import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { describeForPerson, parseMemoryAction, preferenceLines, summarizePreferences, type HabitLine, type MemoryInput } from "../src/lib/memory";

const L = (orderId: string, dish: string, restaurant: string, cuisine: string | null, spice: number | null, qty = 1): HabitLine => ({ orderId, dish, restaurant, cuisine, spice, qty });
const base = (over: Partial<MemoryInput> = {}): MemoryInput => ({ orders: 0, medianTotal: null, lines: [], last: null, ...over });
const LAST = { restaurant: "Sweet Corner 85", items: "1 x Mysore Masala Dosa (Regular)", total: 272 };

describe("what is learned, and when", () => {
  test("no orders: nothing is learned", () => { assert.equal(summarizePreferences(base()), null); });
  test("one order: only 'last order'. One order is not a pattern", () => {
    const p = summarizePreferences(base({ orders: 1, medianTotal: 272, last: LAST, lines: [L("o1", "Mysore Masala Dosa", "Sweet Corner 85", "South Indian", 3)] }))!;
    assert.equal(p.habitsKnown, false);
    assert.deepEqual([p.cuisines, p.spice, p.typicalSpend, p.favouriteDishes, p.favouriteRestaurant], [[], null, null, [], null]);
    assert.deepEqual(p.last, LAST);
  });
  test("two orders with the same dish and place: favourites appear", () => {
    const lines = [L("o1", "Masala Dosa", "Sweet Corner 85", "South Indian", 3), L("o2", "Masala Dosa", "Sweet Corner 85", "South Indian", 3), L("o2", "Filter Coffee", "Sweet Corner 85", "South Indian", 0)];
    const p = summarizePreferences(base({ orders: 2, medianTotal: 283, lines, last: LAST }))!;
    assert.equal(p.habitsKnown, true);
    assert.deepEqual(p.cuisines, ["South Indian"]);
    assert.deepEqual(p.favouriteDishes, [{ dish: "Masala Dosa", restaurant: "Sweet Corner 85" }]);
    assert.equal(p.favouriteRestaurant, "Sweet Corner 85");
    assert.equal(p.typicalSpend, 280);
  });
  test("ONE big order cannot fake a habit: ten of a dish in a single order is not a favourite", () => {
    const lines = [L("o1", "Paneer Tikka", "A 1", "North Indian", 2, 10), L("o2", "Dosa", "B 2", "South Indian", 1)];
    const p = summarizePreferences(base({ orders: 2, medianTotal: 500, lines }))!;
    assert.deepEqual(p.favouriteDishes, []);
    assert.deepEqual(p.cuisines, []);
    assert.equal(p.favouriteRestaurant, null);
  });
  test("two cuisines at most, three dishes at most, most frequent first, ties broken by name", () => {
    const lines: HabitLine[] = [];
    for (const [id, c] of [["o1", "Zeta"], ["o2", "Zeta"], ["o3", "Alpha"], ["o4", "Alpha"], ["o5", "Mid"], ["o6", "Mid"], ["o7", "Mid"]] as const) lines.push(L(id, `${c} dish`, `${c} Cafe 1`, c, 2));
    const p = summarizePreferences(base({ orders: 7, medianTotal: 300, lines }))!;
    assert.deepEqual(p.cuisines, ["Mid", "Alpha"]);
    assert.equal(p.favouriteDishes.length, 3);
    assert.equal(p.favouriteDishes[0]!.dish, "Mid dish");
  });
  test("spice: weighted by quantity, banded mild / medium / hot", () => {
    const run = (spice: number, qty = 1) => summarizePreferences(base({ orders: 2, medianTotal: 100, lines: [L("o1", "a", "R 1", null, spice, qty), L("o2", "b", "R 1", null, spice, qty)] }))!.spice;
    assert.equal(run(0), "mild"); assert.equal(run(1), "mild"); assert.equal(run(2), "medium"); assert.equal(run(3), "medium"); assert.equal(run(4), "hot"); assert.equal(run(5, 3), "hot");
    const mixed = summarizePreferences(base({ orders: 2, medianTotal: 100, lines: [L("o1", "a", "R 1", null, 5, 1), L("o2", "b", "R 1", null, 1, 9)] }))!;
    assert.equal(mixed.spice, "mild");     // nine mild dishes outweigh one hot one
  });
  test("unknown spice data gives no spice claim; unknown cuisine gives no cuisine claim", () => {
    const p = summarizePreferences(base({ orders: 2, medianTotal: null, lines: [L("o1", "a", "R 1", null, null), L("o2", "a", "R 1", null, null)] }))!;
    assert.deepEqual([p.spice, p.cuisines, p.typicalSpend], [null, [], null]);
  });
  test("typical spend is rounded to the nearest ten", () => {
    for (const [median, want] of [[272, 270], [275, 280], [304, 300], [5, 10], [0, 0]] as const) {
      assert.equal(summarizePreferences(base({ orders: 2, medianTotal: median, lines: [] }))!.typicalSpend, want, String(median));
    }
  });
});

describe("telling the model, softly", () => {
  const rich = summarizePreferences(base({ orders: 3, medianTotal: 281, last: LAST, lines: [
    L("o1", "Masala Dosa", "Sweet Corner 85", "South Indian", 3), L("o2", "Masala Dosa", "Sweet Corner 85", "South Indian", 3), L("o3", "Masala Dosa", "Sweet Corner 85", "South Indian", 3)] }))!;
  test("the lines carry the facts and nothing else", () => {
    const t = preferenceLines(rich).join("\n");
    for (const part of ["Orders so far: 3", "Last order: 1 x Mysore Masala Dosa (Regular) from Sweet Corner 85", "Usually orders: South Indian", "Usual spice: medium", "about \u20B9280", "Masala Dosa from Sweet Corner 85"]) assert.ok(t.includes(part), part);
  });
  test("with one order only the count and the last order are given", () => {
    const t = preferenceLines(summarizePreferences(base({ orders: 1, last: LAST }))!).join("\n");
    assert.match(t, /Orders so far: 1/); assert.match(t, /Last order/); assert.doesNotMatch(t, /Usually|spice|Favourites/);
  });
});

describe("telling the person", () => {
  test("friendly sentences for someone with habits", () => {
    const t = describeForPerson(summarizePreferences(base({ orders: 3, medianTotal: 281, lines: [L("o1", "Masala Dosa", "Sweet Corner 85", "South Indian", 3), L("o2", "Masala Dosa", "Sweet Corner 85", "South Indian", 3)] }))!);
    assert.deepEqual(t, ["You usually order South Indian food.", "You like it medium.", "A typical order is about \u20B9280.", "Your usual: Masala Dosa from Sweet Corner 85."]);
  });
  test("one order: says what comes next. Two orders with no pattern: says so honestly", () => {
    assert.match(describeForPerson(summarizePreferences(base({ orders: 1, last: LAST }))!)[0]!, /After your second/);
    const none = summarizePreferences(base({ orders: 2, medianTotal: null, lines: [L("o1", "a", "R 1", "X", null), L("o2", "b", "S 2", "Y", null)] }))!;
    assert.match(describeForPerson(none)[0]!, /not noticed a pattern/);
  });
});

describe("the person's controls", () => {
  test("only forget, pause and resume are accepted", () => {
    for (const a of ["forget", "pause", "resume"]) assert.equal(parseMemoryAction({ action: a }), a);
    for (const bad of [null, undefined, {}, { action: "delete" }, { action: "FORGET" }, { action: ["forget"] }, "forget", 5]) assert.equal(parseMemoryAction(bad), null, JSON.stringify(bad));
  });
});
