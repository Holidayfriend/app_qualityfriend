import assert from "node:assert/strict";
import { test } from "node:test";
import { assignmentCompletionForCleanliness, noServiceAfterSave } from "../lib/housekeeping/room-flags";

test("leaving no-cleaning requested clears the no-service flag when the checkbox is off", () => {
  assert.equal(noServiceAfterSave({ status: "dirty", checkbox: false, previousPreference: "NONE", nextPreference: "DAILY" }), false);
  assert.equal(noServiceAfterSave({ status: "dirty", checkbox: false, previousPreference: "DAILY", nextPreference: "AS_NEEDED" }), false);
});

test("no-cleaning requested and the no-service status keep the flag on", () => {
  assert.equal(noServiceAfterSave({ status: "dirty", checkbox: false, previousPreference: "DAILY", nextPreference: "NONE" }), true);
  assert.equal(noServiceAfterSave({ status: "noCleaningDesired", checkbox: false, previousPreference: "DAILY", nextPreference: "DAILY" }), true);
});

test("clean and inspected finish the day's job, including an unassigned room", () => {
  assert.equal(assignmentCompletionForCleanliness("CLEAN"), "finished");
  assert.equal(assignmentCompletionForCleanliness("INSPECTED"), "finished");
});

test("dirty, cleaning, and unknown reopen the day's job", () => {
  assert.equal(assignmentCompletionForCleanliness("DIRTY"), "open");
  assert.equal(assignmentCompletionForCleanliness("CLEANING"), "open");
  assert.equal(assignmentCompletionForCleanliness("UNKNOWN"), "open");
});

test("the no-service checkbox still applies when the stay preference is daily", () => {
  assert.equal(noServiceAfterSave({ status: "dirty", checkbox: true, previousPreference: "DAILY", nextPreference: "DAILY" }), true);
  assert.equal(noServiceAfterSave({ status: "clean", checkbox: false, previousPreference: "AS_NEEDED", nextPreference: "AS_NEEDED" }), false);
});
