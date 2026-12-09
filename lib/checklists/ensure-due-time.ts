import "server-only";

import { prisma } from "../prisma";
import { checklistItemColumnSql } from "./item-columns";

let ready: Promise<void> | null = null;

export function ensureChecklistDueTime() {
  ready ??= (async () => {
    await prisma.$executeRawUnsafe(`ALTER TABLE "hotel_checklists" ADD COLUMN IF NOT EXISTS "due_time" VARCHAR(5) NOT NULL DEFAULT ''`);
    for (const sql of checklistItemColumnSql) await prisma.$executeRawUnsafe(sql);
  })().catch((error: unknown) => {
    ready = null;
    throw error;
  });
  return ready;
}
