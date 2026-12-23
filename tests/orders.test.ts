import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  ORDER_STATUSES, DEFAULT_SIM_SPEED, resolveSimSpeed, timelineFor, computeStatus, canCancel, buildTracking,
  type OrderRow, type OrderStatus,
} from "../src/lib/orders";
import { mapOrderRow } from "../src/lib/orders-db";

const PLACED_AT = new Date("2026-12-21T12:00:00Z");
const minutesLater = (m: number) => new Date(PLACED_AT.getTime() + m * 60_000);

const order = (o: Partial<OrderRow> = {}): OrderRow => ({
  id: "o1", restaurant_id: "R001", restaurant_name: "Test Kitchen",
  items: [{ dish_id: "D1", name: "Dosa", unit_price: 100, quantity: 2, line_total: 200, prep_minutes: 20 },
          { dish_id: "D2", name: "Vada", unit_price: 50, quantity: 1, line_total: 50, prep_minutes: 12 }],
  total: 250, eta_minutes: 30, delivery_text: "Bengaluru (city centre)",
  placed_at: PLACED_AT, cancelled_at: null, db_now: PLACED_AT, ...o,
});
// speed 1: order minutes == real minutes, so the boundaries are easy to read.
const statusAfter = (m: number, o = order()) => computeStatus(o, minutesLater(m), 1);

describe("lifecycle timeline (speed 1; prep 20, ETA 30)", () => {
  test("PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED at the right moments", () => {
    assert.equal(statusAfter(0), "PLACED");
    assert.equal(statusAfter(0.99), "PLACED");
    assert.equal(statusAfter(1), "ACCEPTED");
    assert.equal(statusAfter(1.99), "ACCEPTED");
    assert.equal(statusAfter(2), "PREPARING");
    assert.equal(statusAfter(19.99), "PREPARING");
    assert.equal(statusAfter(20), "OUT_FOR_DELIVERY");   // slowest dish (20 min) is ready
    assert.equal(statusAfter(29.99), "OUT_FOR_DELIVERY");
    assert.equal(statusAfter(30), "DELIVERED");           // the quoted ETA
    assert.equal(statusAfter(10_000), "DELIVERED");
  });
  test("a clock slightly BEFORE placement (skew) still reads PLACED, never an error", () => {
    assert.equal(computeStatus(order(), new Date(PLACED_AT.getTime() - 5000), 1), "PLACED");
  });
  test("cancelled overrides every other status", () => {
    assert.equal(computeStatus(order({ cancelled_at: minutesLater(1) }), minutesLater(100), 1), "CANCELLED");
  });
  test("for ANY prep time and travel time the stages are strictly ordered and status never goes backwards", () => {
    const rank = (s: OrderStatus) => ORDER_STATUSES.indexOf(s);
    for (let prep = 10; prep <= 30; prep++) for (let travel = 1; travel <= 60; travel += 3) {
      const tl = timelineFor(prep, prep + travel);
      assert.ok(tl.acceptedAt < tl.preparingAt && tl.preparingAt < tl.outForDeliveryAt && tl.outForDeliveryAt < tl.deliveredAt, `${prep}/${travel}`);
      assert.equal(tl.deliveredAt, prep + travel);
      let last = -1;
      for (let m = 0; m <= prep + travel + 5; m += 0.5) {
        const s = computeStatus(order({ items: [{ dish_id: "D", name: "x", unit_price: 1, quantity: 1, line_total: 1, prep_minutes: prep }], eta_minutes: prep + travel }), minutesLater(m), 1);
        assert.ok(rank(s) >= last, `went backwards at ${m} (${prep}/${travel})`);
        last = rank(s);
      }
      assert.equal(last, rank("DELIVERED"));
    }
  });
});

describe("simulation speed", () => {
  test("default is 10x: ACCEPTED after 6 real seconds, DELIVERED after 3 real minutes for a 30-minute ETA", () => {
    const at = (sec: number) => computeStatus(order(), new Date(PLACED_AT.getTime() + sec * 1000), DEFAULT_SIM_SPEED);
    assert.equal(at(5), "PLACED");
    assert.equal(at(6), "ACCEPTED");
    assert.equal(at(179), "OUT_FOR_DELIVERY");
    assert.equal(at(180), "DELIVERED");
  });
  test("junk SIM_SPEED values fall back to the default; sane ones are kept and clamped", () => {
    for (const bad of [undefined, "", "abc", "0", "-3", NaN, null, {}]) assert.equal(resolveSimSpeed(bad), DEFAULT_SIM_SPEED, String(bad));
    assert.equal(resolveSimSpeed("1"), 1);
    assert.equal(resolveSimSpeed("2.5"), 2.5);
    assert.equal(resolveSimSpeed("99999"), 1000);
  });
});

describe("cancelling", () => {
  test("allowed until the rider picks the food up, never after", () => {
    const allowed: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING"];
    for (const s of ORDER_STATUSES) assert.equal(canCancel(s), allowed.includes(s), s);
  });
});

describe("tracking output", () => {
  test("fields, remaining time and the estimated delivery clock time", () => {
    const t = buildTracking(order({ db_now: minutesLater(10) }), 1);
    assert.equal(t.status, "PREPARING");
    assert.equal(t.eta_minutes, 30);
    assert.equal(t.eta_remaining_minutes, 20);
    assert.equal(t.estimated_delivery_at, minutesLater(30).toISOString());
    assert.equal(t.can_cancel, true);
    assert.equal(t.total, 250);
    assert.equal(t.delivery_to, "Bengaluru (city centre)");
    assert.deepEqual(t.stages.map((s) => [s.status, s.reached]),
      [["PLACED", true], ["ACCEPTED", true], ["PREPARING", true], ["OUT_FOR_DELIVERY", false], ["DELIVERED", false]]);
  });
  test("internal fields (prep minutes) are not leaked into the output", () => {
    const t = buildTracking(order(), 1);
    for (const i of t.items) assert.equal("prep_minutes" in i, false);
  });
  test("delivered: nothing remaining and cannot cancel", () => {
    const t = buildTracking(order({ db_now: minutesLater(45) }), 1);
    assert.deepEqual([t.status, t.eta_remaining_minutes, t.can_cancel], ["DELIVERED", 0, false]);
  });
  test("cancelled: status, no ETA, only the stages reached before cancelling", () => {
    const t = buildTracking(order({ cancelled_at: minutesLater(1.5), db_now: minutesLater(20) }), 1);
    assert.deepEqual([t.status, t.eta_remaining_minutes, t.can_cancel, t.cancelled_at], ["CANCELLED", null, false, minutesLater(1.5).toISOString()]);
    assert.deepEqual(t.stages.filter((s) => s.reached).map((s) => s.status), ["PLACED", "ACCEPTED"]);
  });
  test("remaining time is never negative", () => {
    assert.equal(buildTracking(order({ db_now: minutesLater(9999) }), 1).eta_remaining_minutes, 0);
  });
});

describe("order row mapper", () => {
  test("database strings become numbers and dates; jsonb items are converted", () => {
    const row = mapOrderRow({
      id: "o1", restaurant_id: "R1", restaurant_name: "N",
      items: [{ dish_id: "D1", name: "Dosa", unit_price: "100", quantity: "2", line_total: "200", prep_minutes: "20" }],
      total: "200", eta_minutes: "30", delivery_text: null,
      placed_at: "2026-12-21T12:00:00.000Z", cancelled_at: null, db_now: "2026-12-21T12:05:00.000Z",
    });
    assert.deepEqual([row.total, row.eta_minutes, row.items[0]!.unit_price, row.items[0]!.prep_minutes], [200, 30, 100, 20]);
    assert.ok(row.placed_at instanceof Date && row.db_now instanceof Date);
    assert.equal(row.cancelled_at, null);
  });
  test("a cancelled order keeps its cancel time; missing items do not crash", () => {
    const row = mapOrderRow({ id: "o", restaurant_id: "R", restaurant_name: "N", items: null, total: 1, eta_minutes: 20,
      placed_at: "2026-12-21T12:00:00Z", cancelled_at: "2026-12-21T12:01:00Z", db_now: "2026-12-21T12:02:00Z" });
    assert.equal(row.cancelled_at!.toISOString(), "2026-12-21T12:01:00.000Z");
    assert.deepEqual(row.items, []);
  });
});
