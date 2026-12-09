import assert from "node:assert/strict";
import test from "node:test";
import { formatTargetRange, normalizeRecordedValue, parseChecklistItems, valueOutOfRange } from "../lib/checklists/item-value";

test("parses a template value with label, unit, and target range", () => {
  const [item] = parseChecklistItems([{ text: "Cold room", valueLabel: "Temperature", valueUnit: "°C", valueMin: "4", valueMax: "2" }]);
  assert.equal(item.text, "Cold room");
  assert.equal(item.valueLabel, "Temperature");
  assert.equal(item.valueUnit, "°C");
  assert.equal(item.valueMin, 2);
  assert.equal(item.valueMax, 4);
});

test("keeps plain text items working", () => {
  const [item] = parseChecklistItems(["Check the seal"]);
  assert.deepEqual(item, { text: "Check the seal", valueLabel: "", valueUnit: "", valueMin: null, valueMax: null });
});

test("warns only when a reading is outside the target range", () => {
  assert.equal(valueOutOfRange("3", 2, 4), false);
  assert.equal(valueOutOfRange("2", 2, 4), false);
  assert.equal(valueOutOfRange("4", 2, 4), false);
  assert.equal(valueOutOfRange("1,5", 2, 4), true);
  assert.equal(valueOutOfRange("6", 2, 4), true);
  assert.equal(valueOutOfRange("", 2, 4), false);
  assert.equal(formatTargetRange(2, 4, "°C"), "2–4 °C");
});

test("rejects a reading that is not a number", () => {
  assert.equal(normalizeRecordedValue(" 3,5 "), "3.5");
  assert.equal(normalizeRecordedValue(""), "");
  assert.equal(normalizeRecordedValue("warm"), null);
});
