import type { PrismaClient } from "../../app/generated/prisma/client";

import { queueNotificationPushes, type PushDraft } from "./send-push";

type NotificationRow = {
  hotelTenantId?: string;
  recipientId?: string;
  destination?: string;
  titleEn?: string;
  titleDe?: string;
  titleIt?: string;
  bodyEn?: string;
  bodyDe?: string;
  bodyIt?: string;
};

function draft(row: NotificationRow): PushDraft | null {
  if (!row.hotelTenantId || !row.recipientId || !row.destination || !row.titleEn || !row.titleDe || !row.titleIt || !row.bodyEn || !row.bodyDe || !row.bodyIt) return null;
  return {
    hotelTenantId: row.hotelTenantId,
    recipientId: row.recipientId,
    destination: row.destination,
    text: {
      en: { title: row.titleEn, body: row.bodyEn },
      de: { title: row.titleDe, body: row.bodyDe },
      it: { title: row.titleIt, body: row.bodyIt },
    },
  };
}

export function withNotificationPush(client: PrismaClient) {
  return client.$extends({
    query: {
      notification: {
        async create({ args, query }) {
          const result = await query(args);
          const item = args.data ? draft(args.data) : null;
          if (item) queueNotificationPushes([item]);
          return result;
        },
        async createMany({ args, query }) {
          const result = await query(args);
          const rows = Array.isArray(args.data) ? args.data : [];
          if (result.count > 0) {
            const items = rows.map((row) => draft(row)).filter((item): item is PushDraft => item !== null);
            if (items.length) queueNotificationPushes(items);
          }
          return result;
        },
      },
    },
  }) as unknown as PrismaClient;
}
