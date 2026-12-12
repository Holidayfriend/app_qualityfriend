import assert from "node:assert/strict";
import test from "node:test";
import { isPseudoRoomNumber } from "../lib/housekeeping/pseudo-rooms";

test("ASA offer placeholders 100 and 200 are not guest rooms", () => {
  assert.equal(isPseudoRoomNumber("100"), true);
  assert.equal(isPseudoRoomNumber("200"), true);
  assert.equal(isPseudoRoomNumber(" 100 "), true);
  assert.equal(isPseudoRoomNumber("48"), false);
  assert.equal(isPseudoRoomNumber("1001"), false);
  assert.equal(isPseudoRoomNumber("RN_100"), false);
});
