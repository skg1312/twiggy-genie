import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { checkProfileForm, emptyProfileForm, formFromUser, friendlyFormErrors, profilePayload } from "../src/lib/profile-form";
import { parseProfile } from "../src/lib/profile";

const CITIES = ["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"];

describe("what the form sends", () => {
  test("an untouched form is a valid profile", () => {
    const r = parseProfile(profilePayload(emptyProfileForm()), CITIES);
    assert.ok(r.ok);
  });
  test("empty optional fields are left out (an empty budget would be rejected by the server)", () => {
    const body = profilePayload({ ...emptyProfileForm(), name: "  ", address: "", budget: "  " });
    assert.deepEqual(Object.keys(body).sort(), ["allergens", "city", "diet"]);
  });
  test("a filled form is trimmed and the budget becomes a number", () => {
    const body = profilePayload({ name: " Sai ", diet: "jain", allergens: ["dairy", "tree_nut"], city: "Mumbai", budget: "\u20B9 1,500", address: " 12 Marine Drive " });
    assert.deepEqual(body, { diet: "jain", allergens: ["dairy", "tree_nut"], city: "Mumbai", name: "Sai", address_text: "12 Marine Drive", budget: 1500 });
    assert.ok(parseProfile(body, CITIES).ok);
  });
  test("editing: a saved user fills the form, and sending it back changes nothing", () => {
    const user = { name: "Sai", diet: "veg" as const, allergens: ["peanut"], city: "Pune", default_budget: 400, address_text: null };
    const form = formFromUser(user);
    assert.deepEqual(form, { name: "Sai", diet: "veg", allergens: ["peanut"], city: "Pune", budget: "400", address: "" });
    const r = parseProfile(profilePayload(form), CITIES);
    assert.ok(r.ok && r.profile.defaultBudget === 400 && r.profile.allergens[0] === "peanut");
  });
  test("a user with no budget or name gives empty text, not the word null", () => {
    const form = formFromUser({ name: null, diet: "nonveg", allergens: [], city: "Delhi", default_budget: null, address_text: null });
    assert.deepEqual([form.name, form.budget, form.address], ["", "", ""]);
  });
});

describe("checks before sending", () => {
  test("a good form has no problems", () => { assert.deepEqual(checkProfileForm({ ...emptyProfileForm(), budget: "500" }), []); });
  test("a bad budget is explained", () => {
    for (const budget of ["abc", "-5", "0", "12.5", "999999"]) {
      const p = checkProfileForm({ ...emptyProfileForm(), budget });
      assert.equal(p.length, 1, budget);
      assert.match(p[0]!, /whole number of rupees/);
    }
  });
  test("too-long text is explained", () => {
    assert.equal(checkProfileForm({ ...emptyProfileForm(), name: "x".repeat(81) }).length, 1);
    assert.equal(checkProfileForm({ ...emptyProfileForm(), address: "x".repeat(201) }).length, 1);
  });
});

describe("the server's complaints, in plain words", () => {
  test("the real messages from the server", () => {
    assert.deepEqual(friendlyFormErrors(["email: Invalid email address; password: must be at least 8 characters"]), ["Enter a valid email address.", "Use a password of at least 8 characters."]);
    assert.deepEqual(friendlyFormErrors(["diet: must be one of veg, jain, eggetarian, nonveg"]), ["Choose a diet."]);
    assert.deepEqual(friendlyFormErrors(['allergens: unknown value(s) "mustard". Allowed: dairy, gluten']), ["One of the allergies you chose is not recognised."]);
    assert.deepEqual(friendlyFormErrors(["city: must be one of Bengaluru, Chennai"]), ["Choose a city from the list."]);
    assert.deepEqual(friendlyFormErrors(["budget: Too small: expected number to be >0"]), ["Enter your budget as a whole number of rupees, or leave it empty."]);
  });
  test("the same message twice is shown once", () => {
    assert.deepEqual(friendlyFormErrors(["diet: a", "diet: b"]), ["Choose a diet."]);
  });
  test("a message it does not know is shown as it is, and empty input gives nothing", () => {
    assert.deepEqual(friendlyFormErrors(["That email is already registered."]), ["That email is already registered."]);
    assert.deepEqual(friendlyFormErrors([]), []);
    assert.deepEqual(friendlyFormErrors(["", "  "]), []);
  });
  test("raw field names and technical words never reach the person", () => {
    const shown = friendlyFormErrors(["email: x", "password: y", "diet: z", "allergens: unknown value(s)", "city: q", "budget: r"]).join(" ");
    assert.doesNotMatch(shown, /allergens:|city:|budget:|diet:|unknown value/);
  });
});
