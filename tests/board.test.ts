import assert from "node:assert/strict";
import test from "node:test";
import { competitorHpEquivalent, halfBoardForTwo, ourRateWithoutHp } from "../lib/revenue/board";

test("half board for 2 adults is twice the per-person supplement", () => {
  assert.equal(halfBoardForTwo(45), 90);
  assert.equal(halfBoardForTwo(null), 0);
});

test("competitor HP equivalent adds the supplement so it can be compared to our HP rate", () => {
  assert.equal(competitorHpEquivalent(235, 45), 325);
  assert.equal(competitorHpEquivalent(null, 45), null);
});

test("our rate without HP subtracts the supplement for a public-price compare", () => {
  assert.equal(ourRateWithoutHp(394, 45), 304);
  assert.equal(ourRateWithoutHp(null, 45), null);
});
