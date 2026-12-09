import assert from "node:assert/strict";
import test from "node:test";
import { averageAmount, fallbackRate, recommendationStatus, splitHotelRates, weekDates } from "../lib/revenue/daily-recommendations";
import { countBookedNights, openDayCount } from "../lib/revenue/overview";

test("revenue week is today and the next 13 days", () => {
  assert.deepEqual(weekDates("2026-11-09"), [
    "2026-11-09",
    "2026-11-10",
    "2026-11-11",
    "2026-11-12",
    "2026-11-13",
    "2026-11-14",
    "2026-11-15",
    "2026-11-16",
    "2026-11-17",
    "2026-11-18",
    "2026-11-19",
    "2026-11-20",
    "2026-11-21",
    "2026-11-22",
  ]);
});

test("own hotel ADR is current and the other ADR values average", () => {
  const rates = splitHotelRates([
    { name: "[OWN HOTEL] Weihrerhof", adr: 380 },
    { name: "Hotel Am Hang", adr: 400 },
    { name: "Post Hotel", adr: 402 },
    { name: "Missing price", adr: null },
  ]);
  assert.equal(rates.current, 380);
  assert.equal(rates.competitorAvg, 401);
});

test("missing prices stay empty and a high occupancy rate moves up", () => {
  assert.equal(fallbackRate(92, null, null), null);
  assert.equal(fallbackRate(92, 380, 401), 422);
  assert.equal(recommendationStatus(380, 420), "URGENT");
  assert.equal(recommendationStatus(380, 420, 0), "ADJUST");
  assert.equal(recommendationStatus(380, 420, 1), "ADJUST");
  assert.equal(recommendationStatus(380, 420, 2), "URGENT");
  assert.equal(recommendationStatus(300, 312), "ADJUST");
  assert.equal(recommendationStatus(280, 282), "OPTIMAL");
  assert.equal(recommendationStatus(null, null), "CLOSED");
  assert.equal(recommendationStatus(0, 100), "CLOSED");
  assert.equal(recommendationStatus(300, null), "ADJUST");
});

test("closed nights are left out of the occupancy count", () => {
  const stays = [{ id: "1", roomNumber: "101", arrival: "2026-12-09", departure: "2026-12-14" }];
  const closed = new Set(["2026-12-13", "2026-12-14"]);
  assert.equal(countBookedNights(stays, "2026-12-09", 14, closed), 4);
  assert.equal(openDayCount("2026-12-09", 14, closed), 12);
});

test("average ignores empty competitor prices", () => {
  assert.equal(averageAmount([null, undefined, 10]), 10);
  assert.equal(averageAmount([]), null);
});
