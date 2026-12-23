import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { haversineKm, travelMinutes, etaMinutes, AVG_SPEED_KMPH } from "../src/lib/geo";

describe("geo", () => {
  test("same point is 0 km", () => {
    assert.equal(haversineKm({ lat: 12.97, lng: 77.59 }, { lat: 12.97, lng: 77.59 }), 0);
  });
  test("Bengaluru to Chennai is roughly 290 km in a straight line", () => {
    const km = haversineKm({ lat: 12.9716, lng: 77.5946 }, { lat: 13.0827, lng: 80.2707 });
    assert.ok(km > 280 && km < 300, `got ${km}`);
  });
  test("distance is symmetric", () => {
    const a = { lat: 19.07, lng: 72.87 }, b = { lat: 18.52, lng: 73.85 };
    assert.equal(haversineKm(a, b), haversineKm(b, a));
  });
  test("travel time rounds UP and is never less than 1 minute", () => {
    assert.equal(travelMinutes(0), 1);
    assert.equal(travelMinutes(0.01), 1);
    assert.equal(travelMinutes(AVG_SPEED_KMPH), 60);
    assert.equal(travelMinutes(5), 12);      // 5 km at 25 km/h = 12 min exactly
    assert.equal(travelMinutes(5.1), 13);    // a little more rounds up
  });
  test("ETA = prep + travel", () => {
    assert.equal(etaMinutes(20, 5), 32);
  });
});
