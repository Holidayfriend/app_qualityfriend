import assert from "node:assert/strict";
import test from "node:test";
import { competitorsOnDate, dailyFromMentions, mean, median, openDatesInWindow, soldOutFromMentions, weightedPrice } from "../lib/revenue/market-prices";

const dates = new Set(["2026-11-24", "2026-11-25", "2026-11-26"]);

test("reads the bookable price per date, not the average of min and max", () => {
  const days = dailyFromMentions([
    { date: "2026-11-24", price: 160, minPrice: 160, maxPrice: 220, adr: 190 },
    { date: "2026-11-25", price: 200 },
    { date: "2026-12-30", price: 999 },
    { date: "2026-11-26", price: 0 },
    { date: "2026-11-26", soldOut: true },
    "junk",
  ], dates);
  assert.deepEqual([...days.entries()], [["2026-11-24", 160], ["2026-11-25", 200]]);
  assert.equal(dailyFromMentions(null, dates).size, 0);
  assert.deepEqual([...soldOutFromMentions([{ date: "2026-11-26", soldOut: true }, { date: "2026-11-24", price: 100 }], dates)], ["2026-11-26"]);
});

test("median ignores one very expensive hotel", () => {
  assert.equal(median([200, 210, 1500]), 210);
  assert.equal(median([200, 300]), 250);
});

test("competitor level for one date uses only real prices that night", () => {
  const competitors = [
    { days: new Map([["2026-11-24", 190], ["2026-11-25", 200]]), soldOut: new Set<string>() },
    { days: new Map([["2026-11-24", 250]]), soldOut: new Set<string>() },
    { days: new Map([["2026-11-24", 1500]]), soldOut: new Set<string>() },
    { days: new Map<string, number>(), soldOut: new Set(["2026-11-26"]) },
  ];
  assert.deepEqual(competitorsOnDate(competitors, "2026-11-24"), { avg: 250, low: 190, high: 1500, count: 3, priced: 3, soldOut: 0 });
  assert.deepEqual(competitorsOnDate(competitors, "2026-11-26"), { avg: null, low: null, high: null, count: 0, priced: 0, soldOut: 1 });
});

test("missing nights stay empty instead of filling with another day's ADR", () => {
  const competitors = [
    { days: new Map([["2026-11-25", 801], ["2026-11-27", 1001]]), soldOut: new Set<string>() },
    { days: new Map([["2026-11-27", 200]]), soldOut: new Set(["2026-11-25"]) },
    { days: new Map<string, number>(), soldOut: new Set<string>() },
  ];
  assert.deepEqual(competitorsOnDate(competitors, "2026-11-25"), { avg: 801, low: 801, high: 801, count: 1, priced: 1, soldOut: 1 });
  assert.deepEqual(competitorsOnDate(competitors, "2026-11-24"), { avg: null, low: null, high: null, count: 0, priced: 0, soldOut: 0 });
});

test("nights without an own rate drop out of the window", () => {
  const dates = ["2026-12-09", "2026-12-10", "2026-12-13"];
  const own = new Map<string, number | null>([["2026-12-09", 380], ["2026-12-10", 390], ["2026-12-13", null]]);
  assert.deepEqual(openDatesInWindow(dates, own), ["2026-12-09", "2026-12-10"]);
  assert.deepEqual(openDatesInWindow(dates, new Map()), dates);
});

test("our price is the room-count weighted average of the categories that have a price", () => {
  assert.equal(weightedPrice([
    { price: 446, weight: 2 },
    { price: 374, weight: 6 },
    { price: null, weight: 2 },
  ]), 392);
  assert.equal(weightedPrice([{ price: null, weight: 2 }]), null);
  assert.equal(mean([100, null, 200]), 150);
});
