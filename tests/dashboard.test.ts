import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  canCreatePersonalToken, cleanAsk, firstName, greeting, MAX_PERSONAL_TOKENS, moodIdeas, PERSONAL_TOKEN_LABEL, PERSONAL_TOKEN_TTL_MS,
  profileSummary, reorderMessage,
} from "../src/lib/dashboard";
import { mealTime } from "../src/lib/meal-time";
import { mealTime as viaPrompt } from "../src/lib/genie-prompt";

describe("greeting", () => {
  test("by the hour, with the first name", () => {
    assert.equal(greeting(8, "Sai Kumar"), "Good morning, Sai");
    assert.equal(greeting(12, "Sai"), "Good afternoon, Sai");
    assert.equal(greeting(16, "Sai"), "Good afternoon, Sai");
    assert.equal(greeting(17, "Sai"), "Good evening, Sai");
    assert.equal(greeting(21, "Sai"), "Good evening, Sai");
    assert.equal(greeting(22, "Sai"), "Hello, Sai");
    assert.equal(greeting(3, "Sai"), "Hello, Sai");
  });
  test("the exact edges of the day", () => {
    assert.equal(greeting(4, null), "Hello");
    assert.equal(greeting(5, null), "Good morning");
    assert.equal(greeting(11, null), "Good morning");
  });
  test("no name, blank name, or a very long one", () => {
    assert.equal(greeting(9, null), "Good morning");
    assert.equal(greeting(9, "   "), "Good morning");
    assert.equal(firstName("  Priya  Nair "), "Priya");
    assert.equal(firstName("x".repeat(100))!.length, 30);
    assert.equal(firstName(undefined), null);
  });
});

describe("ideas that suit the meal", () => {
  test("every meal has four distinct, short ideas", () => {
    for (const meal of ["breakfast time", "lunch time", "evening snack time", "dinner time", "late night"]) {
      const ideas = moodIdeas(meal);
      assert.equal(ideas.length, 4, meal);
      assert.equal(new Set(ideas).size, 4, meal);
      for (const i of ideas) assert.ok(i.length > 5 && i.length <= 70, i);
    }
  });
  test("the ideas differ between meals, and an unknown meal falls back to dinner", () => {
    assert.notDeepEqual(moodIdeas("breakfast time"), moodIdeas("dinner time"));
    assert.deepEqual(moodIdeas("elevenses"), moodIdeas("dinner time"));
  });
  test("they never name a diet or an allergy (Genie applies the profile)", () => {
    for (const meal of ["breakfast time", "lunch time", "evening snack time", "dinner time", "late night"]) {
      for (const i of moodIdeas(meal)) assert.doesNotMatch(i, /vegetarian|vegan|jain|peanut|gluten|dairy|allerg/i, i);
    }
  });
  test("the meal comes from the same function the agent uses", () => {
    assert.equal(viaPrompt, mealTime);
    assert.equal(mealTime(new Date("2026-12-23T15:00:00Z")).meal, "dinner time");
  });
});

describe("the profile in words", () => {
  test("a full profile", () => {
    assert.deepEqual(profileSummary({ diet: "veg", allergens: ["peanut", "tree_nut"], city: "Bengaluru", default_budget: 500 }),
      { diet: "Vegetarian", avoids: "Peanut, Tree nuts", city: "Bengaluru", budget: "\u20B9500" });
  });
  test("nothing to avoid and no budget", () => {
    assert.deepEqual(profileSummary({ diet: "nonveg", allergens: [], city: "Pune", default_budget: null }),
      { diet: "Non-vegetarian", avoids: "Nothing", city: "Pune", budget: "Not set" });
  });
  test("every diet and allergen has a readable label, never the raw code", () => {
    for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) assert.doesNotMatch(profileSummary({ diet, allergens: [], city: "x", default_budget: null }).diet, /^[a-z]+$/);
    assert.equal(profileSummary({ diet: "veg", allergens: ["shellfish", "soy", "egg", "dairy", "gluten"], city: "x", default_budget: null }).avoids, "Shellfish, Soy, Egg, Dairy, Gluten");
  });
});

describe("order again", () => {
  test("names the dishes, the quantities and the restaurant", () => {
    assert.equal(reorderMessage({ restaurant: { name: "Sweet Corner 85" }, items: [{ name: "Mysore Masala Dosa (Regular)", quantity: 2 }, { name: "Filter Coffee", quantity: 1 }] }),
      "Order again: 2 x Mysore Masala Dosa (Regular), 1 x Filter Coffee from Sweet Corner 85");
  });
  test("short enough for the chat's limit, even for a big order", () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ name: `Dish number ${i} with a fairly long name`, quantity: 2 }));
    assert.ok(cleanAsk(reorderMessage({ restaurant: { name: "R" }, items }))!.length <= 500);
  });
});

describe("text handed to the chat", () => {
  test("trimmed and flattened", () => { assert.equal(cleanAsk("  a dessert \n\n under 150\t"), "a dessert under 150"); });
  test("control characters cannot hide in it", () => { assert.equal(cleanAsk("a\u0000b\u001bc\u007fd"), "a b c d"); });
  test("empty, blank and not-text give nothing", () => { for (const x of ["", "   ", "\n\t", null, undefined, 5, {}, []]) assert.equal(cleanAsk(x), null, JSON.stringify(x)); });
  test("a very long text is cut", () => { assert.equal(cleanAsk("a".repeat(5000))!.length, 500); });
});

describe("connecting an assistant", () => {
  test("a person may hold a few connections, not unlimited", () => {
    assert.equal(MAX_PERSONAL_TOKENS, 5);
    assert.equal(canCreatePersonalToken(0), true);
    assert.equal(canCreatePersonalToken(4), true);
    assert.equal(canCreatePersonalToken(5), false);
    assert.equal(canCreatePersonalToken(99), false);
  });
  test("they last 30 days, and have their own label, apart from the chat's short-lived ones", () => {
    assert.equal(PERSONAL_TOKEN_TTL_MS, 30 * 24 * 3600 * 1000);
    assert.equal(PERSONAL_TOKEN_LABEL, "personal");
    assert.notEqual(PERSONAL_TOKEN_LABEL, "genie-chat");
  });
});

import { formatWhen } from "../src/lib/format";
import { allergenWords } from "../src/lib/dashboard";
import { istHour } from "../src/lib/meal-time";
import { resolveNav } from "../src/lib/nav-state";

describe("the same text on the server and in the browser (no hydration mismatch)", () => {
  test("a date reads the same in India time, whatever the machine's own time zone is", () => {
    const iso = "2026-12-23T14:44:00.000Z";
    const original = process.env.TZ;
    const seen = new Set<string>();
    try {
      for (const tz of ["UTC", "Asia/Kolkata", "America/New_York", "Pacific/Auckland", "Europe/London"]) { process.env.TZ = tz; seen.add(formatWhen(iso)); }
    } finally { if (original === undefined) delete process.env.TZ; else process.env.TZ = original; }
    assert.equal(seen.size, 1, [...seen].join(" | "));
    assert.match([...seen][0]!, /23 Dec 2026/);
    assert.match([...seen][0]!, /8:14\s?pm/i);
  });
  test("a missing or broken date never throws", () => {
    assert.equal(formatWhen(null), "never");
    assert.equal(formatWhen(undefined), "never");
    assert.equal(formatWhen("not a date"), "unknown");
  });
  test("the hour is India's hour, whatever the machine's time zone is", () => {
    const at = new Date("2026-12-23T15:00:00Z");           // 20:30 in India
    const original = process.env.TZ;
    try { for (const tz of ["UTC", "America/New_York", "Asia/Tokyo"]) { process.env.TZ = tz; assert.equal(istHour(at), 20, tz); } }
    finally { if (original === undefined) delete process.env.TZ; else process.env.TZ = original; }
    assert.equal(istHour(new Date("2026-12-22T18:29:59Z")), 23);
    assert.equal(istHour(new Date("2026-12-22T18:30:00Z")), 0);
  });
});

describe("what the navigation shows", () => {
  const a = { signedIn: false, isAdmin: false };
  test("the server's answer is used until the browser has asked: signed-in links from the first paint", () => {
    assert.deepEqual(resolveNav({ loading: true, ...a, initial: { signedIn: true, isAdmin: false } }), { kind: "signed-in", admin: false });
    assert.deepEqual(resolveNav({ loading: true, ...a, initial: { signedIn: true, isAdmin: true } }), { kind: "signed-in", admin: true });
    assert.deepEqual(resolveNav({ loading: true, ...a, initial: { signedIn: false, isAdmin: false } }), { kind: "signed-out" });
  });
  test("with nothing known yet it shows NO links, never the wrong ones", () => {
    assert.deepEqual(resolveNav({ loading: true, ...a }), { kind: "none" });
  });
  test("once the browser has asked, its answer wins (even against a wrong guess)", () => {
    assert.deepEqual(resolveNav({ loading: false, signedIn: true, isAdmin: false, initial: { signedIn: false, isAdmin: false } }), { kind: "signed-in", admin: false });
    assert.deepEqual(resolveNav({ loading: false, signedIn: false, isAdmin: false, initial: { signedIn: true, isAdmin: true } }), { kind: "signed-out" });
    assert.deepEqual(resolveNav({ loading: false, signedIn: true, isAdmin: true }), { kind: "signed-in", admin: true });
  });
});

describe("allergens as words in the admin screens", () => {
  test("codes become readable lower-case words, in the order given", () => {
    assert.equal(allergenWords(["dairy", "tree_nut"]), "dairy, tree nuts");
    assert.equal(allergenWords(["peanut"]), "peanut");
    assert.equal(allergenWords([]), "");
  });
  test("an unknown code is shown as plain text, never as an underscore code or a crash", () => {
    assert.equal(allergenWords(["some_new_thing"]), "some new thing");
  });
  test("every real allergen has a word", () => {
    for (const a of ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"]) assert.doesNotMatch(allergenWords([a]), /_/, a);
  });
});
