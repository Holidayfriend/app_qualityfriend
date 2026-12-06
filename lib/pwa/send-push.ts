import { createRequire } from "node:module";
import { AsyncLocalStorage } from "node:async_hooks";
import { Pool } from "pg";

import { vapidPublicKey } from "./vapid-public";

const require = createRequire(import.meta.url);
type WebPush = {
  setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
  sendNotification(subscription: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string, options?: { TTL?: number }): Promise<unknown>;
};
let webpush: WebPush | null | undefined;

function pushLibrary() {
  if (webpush !== undefined) return webpush;
  try {
    webpush = require("web-push") as WebPush;
  } catch (error) {
    webpush = null;
    console.error("Phone notifications are unavailable because web-push is not installed", error instanceof Error ? error.message : error);
  }
  return webpush;
}

export type PushDraft = {
  hotelTenantId: string;
  recipientId: string;
  destination: string;
  text: Record<"en" | "de" | "it", { title: string; body: string }>;
};

const skipPush = new AsyncLocalStorage<true>();
let vapidReady = false;
let pool: Pool | null = null;

export function withoutNotificationPush<T>(run: () => Promise<T>) {
  return skipPush.run(true, run);
}

export function textForLanguage(language: string | null | undefined, text: PushDraft["text"]) {
  const code = language?.toLowerCase();
  if (code === "de" || code === "it") return text[code];
  return text.en;
}

function privateKey() {
  const value = process.env.VAPID_PRIVATE_KEY?.trim();
  return value && value !== "replace_with_vapid_private_key" ? value : null;
}

function publicKey() {
  const value = (process.env.VAPID_PUBLIC_KEY || process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || vapidPublicKey).trim();
  return value && value !== "replace_with_vapid_public_key" ? value : null;
}

function subject() {
  const value = process.env.VAPID_SUBJECT?.trim();
  return value?.startsWith("mailto:") ? value : "mailto:noreply@qualityfriend.solutions";
}

export function queueNotificationPushes(drafts: PushDraft[]) {
  if (skipPush.getStore() || !drafts.length || !privateKey()) return;
  void sendNotificationPushes(drafts).catch((error) => console.error("Phone notification send failed", error));
}

export async function sendNotificationPushes(drafts: PushDraft[]) {
  const secret = privateKey();
  const key = publicKey();
  const connectionString = process.env.DATABASE_URL;
  const library = pushLibrary();
  if (!secret || !key || !connectionString || !drafts.length || !library) return;
  if (!vapidReady) {
    library.setVapidDetails(subject(), key, secret);
    vapidReady = true;
  }
  pool ??= new Pool({ connectionString, max: 2 });
  const groups = new Map<string, PushDraft[]>();
  for (const draft of drafts) {
    const id = `${draft.hotelTenantId}\n${draft.recipientId}`;
    groups.set(id, [...(groups.get(id) ?? []), draft]);
  }
  for (const [id, items] of groups) {
    const [hotelTenantId, recipientId] = id.split("\n");
    const saved = await pool.query<{ language: string; endpoint: string; p256dh: string; auth: string }>(
      `SELECT u.language::text AS language, s.endpoint, s.p256dh, s.auth
       FROM push_subscriptions s
       JOIN users u ON u.hotel_tenant_id = s.hotel_tenant_id AND u.id = s.user_id
       WHERE s.hotel_tenant_id = $1::uuid AND s.user_id = $2::uuid AND u.is_active AND NOT u.is_deleted`,
      [hotelTenantId, recipientId],
    );
    const language = saved.rows[0]?.language ?? "en";
    await Promise.all(items.flatMap((item) => {
      const text = textForLanguage(language, item.text);
      const payload = JSON.stringify({ title: text.title, body: text.body, url: item.destination });
      return saved.rows.map(async (row) => {
        try {
          await library.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, payload, { TTL: 60 * 60 });
        } catch (error) {
          const status = error && typeof error === "object" && "statusCode" in error ? Number(error.statusCode) : 0;
          if (status === 404 || status === 410) {
            await pool?.query("DELETE FROM push_subscriptions WHERE endpoint = $1", [row.endpoint]);
            return;
          }
          console.error("Phone notification was not delivered", status || "unknown");
        }
      });
    }));
  }
}
