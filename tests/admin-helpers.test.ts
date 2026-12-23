import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { isUuid, likePattern, matchesFilter, PAGE_SIZE, paginate, parseAction, parseOrderFilter, parsePage, ORDER_ACTIONS, USER_ACTIONS } from "../src/lib/admin-helpers";

const ID = "a3d6ada5-b9ef-4a92-86b9-8ca9165ec757";

describe("ids", () => {
  test("only a real UUID passes", () => {
    assert.equal(isUuid(ID), true);
    assert.equal(isUuid(ID.toUpperCase()), true);
    for (const bad of ["", "x", ID + "x", `${ID}; DROP TABLE users`, "1", null, undefined, 5, {}, [ID]]) assert.equal(isUuid(bad), false, JSON.stringify(bad));
  });
});

describe("page numbers from the address bar", () => {
  test("sensible values pass; everything else becomes page 1", () => {
    assert.equal(parsePage("3"), 3);
    for (const bad of [null, undefined, "", "0", "-4", "abc", "NaN"]) assert.equal(parsePage(bad), 1, String(bad));
    assert.equal(parsePage("2.9"), 2);          // read as the whole number 2
    assert.equal(parsePage("7abc"), 7);         // reads the leading digits, like parseInt
  });
  test("an absurd page is capped", () => { assert.equal(parsePage("99999999"), 10_000); });
});

describe("search text becomes a safe pattern", () => {
  test("wrapped in wildcards, trimmed, case is left to ILIKE", () => { assert.equal(likePattern("  Sai  "), "%Sai%"); });
  test("characters that mean something to LIKE are searched for, not interpreted", () => {
    assert.equal(likePattern("100%"), "%100\\%%");
    assert.equal(likePattern("a_b"), "%a\\_b%");
    assert.equal(likePattern("back\\slash"), "%back\\\\slash%");
    assert.equal(likePattern("%"), "%\\%%");
  });
  test("quotes and SQL are just text (the query is parameterised)", () => {
    assert.equal(likePattern("x'; DROP TABLE users;--"), "%x'; DROP TABLE users;--%");
  });
  test("empty means no search; very long input is cut", () => {
    for (const none of [null, undefined, "", "   "]) assert.equal(likePattern(none), null);
    assert.equal(likePattern("a".repeat(500))!.length, 82);
  });
});

describe("which actions an admin may ask for", () => {
  test("a listed action with a real id is accepted", () => {
    assert.deepEqual(parseAction({ id: ID, action: "clear_chat" }, USER_ACTIONS, "id"), { action: "clear_chat", id: ID });
    assert.deepEqual(parseAction({ order_id: ID, action: "cancel" }, ORDER_ACTIONS, "order_id"), { action: "cancel", id: ID });
  });
  test("an unknown action, a bad id, or a wrong shape is refused", () => {
    for (const body of [null, undefined, "x", 5, [], {}, { id: ID }, { action: "clear_chat" }, { id: ID, action: "delete_user" }, { id: ID, action: "DROP" },
      { id: "not-a-uuid", action: "clear_chat" }, { id: ID, action: ["clear_chat"] }, { id: [ID], action: "clear_chat" }]) {
      assert.equal(parseAction(body, USER_ACTIONS, "id"), null, JSON.stringify(body));
    }
  });
  test("there is no action that deletes a user, changes a password or impersonates one", () => {
    const all = [...USER_ACTIONS, ...ORDER_ACTIONS].join(" ");
    for (const dangerous of ["delete", "password", "impersonate", "login_as", "grant_admin", "make_admin"]) assert.doesNotMatch(all, new RegExp(dangerous));
  });
});

describe("order filters", () => {
  test("unknown filters become 'all'", () => {
    assert.equal(parseOrderFilter("active"), "active");
    for (const bad of [null, undefined, "", "everything", "ACTIVE", "x; DROP"]) assert.equal(parseOrderFilter(bad), "all");
  });
  test("what each filter keeps", () => {
    const statuses = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"];
    assert.deepEqual(statuses.filter((s) => matchesFilter(s, "active")), ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"]);
    assert.deepEqual(statuses.filter((s) => matchesFilter(s, "delivered")), ["DELIVERED"]);
    assert.deepEqual(statuses.filter((s) => matchesFilter(s, "cancelled")), ["CANCELLED"]);
    assert.equal(statuses.filter((s) => matchesFilter(s, "all")).length, 6);
  });
});

describe("paging", () => {
  const items = Array.from({ length: PAGE_SIZE * 2 + 3 }, (_, i) => i);
  test("pages, totals and the last short page", () => {
    assert.deepEqual([paginate(items, 1).rows.length, paginate(items, 1).pages, paginate(items, 1).total], [PAGE_SIZE, 3, PAGE_SIZE * 2 + 3]);
    assert.equal(paginate(items, 3).rows.length, 3);
  });
  test("a page past the end shows the last page; no items is one empty page", () => {
    assert.equal(paginate(items, 99).page, 3);
    assert.deepEqual(paginate([], 1), { rows: [], total: 0, pages: 1, page: 1 });
  });
});
