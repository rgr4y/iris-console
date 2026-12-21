import test from "node:test";
import assert from "node:assert/strict";
import { age, freshness, localTime, utcTime } from "../app/utils/time.mjs";

test("every formatted time names its zone", () => {
  assert.equal(utcTime("2026-12-17T13:48:11Z"), "2026-12-17 13:48 UTC");
  assert.equal(utcTime("2026-12-17T13:48:11Z", { seconds: true }), "2026-12-17 13:48:11 UTC");
  assert.match(localTime("2026-12-17T13:48:11Z"), /[A-Z]{2,5}([+-]\d+)?$|GMT[+-]\d+$/);
  assert.equal(localTime("nope"), "Time unavailable");
  assert.equal(utcTime(undefined), "Time unavailable");
});

test("freshness turns stale after two missed windows and expired after five", () => {
  const at = "2026-12-21T00:00:00Z", t0 = Date.parse(at), w = 10_000;
  assert.equal(freshness(at, w, t0 + 2 * w), "fresh");
  assert.equal(freshness(at, w, t0 + 2 * w + 1), "stale");
  assert.equal(freshness(at, w, t0 + 5 * w + 1), "expired");
  assert.equal(freshness(undefined, w, t0), "expired");
  assert.equal(age(at, t0 + 90_000), "2m ago");
});
