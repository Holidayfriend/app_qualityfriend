import assert from "node:assert/strict";
import test from "node:test";
import { baselineRate, boundedRate, isWeekendStay, leadTimeDays } from "../lib/revenue/pricing";

test("lead time and weekend helpers", () => {
  assert.equal(leadTimeDays("2026-12-01", "2026-12-11"), 10);
  assert.equal(isWeekendStay("2026-12-05"), true); // Saturday
  assert.equal(isWeekendStay("2026-12-07"), false); // Monday
});

test("raises at high occupancy and busy weekends", () => {
  assert.equal(baselineRate({
    occupancy: 90,
    current: 400,
    competitorComparable: 390,
    pickupPoints: null,
    leadDays: 3,
    weekend: false,
    promotion: false,
    soldOutCompetitors: 0,
  }), 440);

  assert.equal(baselineRate({
    occupancy: 65,
    current: 400,
    competitorComparable: 390,
    pickupPoints: null,
    leadDays: 2,
    weekend: true,
    promotion: false,
    soldOutCompetitors: 0,
  }), 432);
});

test("soft far-out nights do not get deep flat cuts; promotions block cuts", () => {
  const softFar = baselineRate({
    occupancy: 20,
    current: 400,
    competitorComparable: 350,
    pickupPoints: null,
    leadDays: 14,
    weekend: false,
    promotion: false,
    soldOutCompetitors: 0,
  });
  assert.ok(softFar != null && softFar >= 380);

  assert.equal(baselineRate({
    occupancy: 20,
    current: 400,
    competitorComparable: 350,
    pickupPoints: null,
    leadDays: 14,
    weekend: false,
    promotion: true,
    soldOutCompetitors: 0,
  }), 400);
});

test("sold-out competitors and pickup push rates up; AI stays near baseline", () => {
  const withSoldOut = baselineRate({
    occupancy: 55,
    current: 400,
    competitorComparable: 400,
    pickupPoints: 4,
    leadDays: 5,
    weekend: false,
    promotion: false,
    soldOutCompetitors: 2,
  });
  assert.ok(withSoldOut != null && withSoldOut > 400);

  assert.equal(boundedRate(500, 400, 400), 420);
  assert.equal(boundedRate(null, 410, 400), 410);
});
