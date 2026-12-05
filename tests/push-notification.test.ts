import assert from "node:assert/strict";
import { test } from "node:test";

import { queueNotificationPushes, textForLanguage } from "../lib/pwa/send-push";

const text = {
  en: { title: "New task", body: "A task was created." },
  de: { title: "Neue Aufgabe", body: "Eine Aufgabe wurde erstellt." },
  it: { title: "Nuovo compito", body: "È stato creato un compito." },
};

test("phone alerts use the saved user language", () => {
  assert.equal(textForLanguage("DE", text).title, "Neue Aufgabe");
  assert.equal(textForLanguage("it", text).title, "Nuovo compito");
  assert.equal(textForLanguage("EN", text).title, "New task");
  assert.equal(textForLanguage(null, text).body, "A task was created.");
});

test("phone alerts stay quiet when the server has no private key", () => {
  const previous = process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
  queueNotificationPushes([{ hotelTenantId: "00000000-0000-0000-0000-000000000001", recipientId: "00000000-0000-0000-0000-000000000002", destination: "/tasks", text }]);
  if (previous === undefined) delete process.env.VAPID_PRIVATE_KEY;
  else process.env.VAPID_PRIVATE_KEY = previous;
});
