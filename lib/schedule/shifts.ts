import "server-only";

import { randomUUID } from "node:crypto";
import { prisma } from "../prisma";
import { recordAuditLog } from "../audit/audit-service";
import { pickLocalized } from "../recruiting/job-fields";
import { addDaysIso, datesFromThroughWeeks, mondayOfIso, weekIsoDates } from "./week";
import { translateShiftNote } from "./translate";
import { notifySchedulePublished } from "./notify";
import { shouldCopyWeekShift } from "./copy-policy";
import { breakMinutesForSave, conflictingWorkDates, sevenDayWorkWarnings } from "./shift-rules";
import { Prisma } from "../../app/generated/prisma/client";
import type { ScheduleActor } from "./access";
import {
  asLeaveCategory, asLeaveDuration, fromDbCategory, fromDbDuration, personName, toDbCategory, toDbDuration,
  type LeaveCategory, type LeaveDuration,
} from "./leave-fields";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type PublicShift = {
  userId: string;
  date: string;
  kind: "work" | "off" | "vac";
  start: string;
  end: string;
  breakMins: number;
  splitStart: string;
  splitEnd: string;
  splitBreakMins: number;
  note: string;
  templateId: string;
  leaveCategory: LeaveCategory | "";
  leaveDuration: LeaveDuration | "";
  updatedBy: string;
  draft: boolean;
};

export function parseTime(value: string) {
  const match = value.trim().match(/^(\d{1,2}):([0-5]\d)/);
  if (!match) return "";
  const hours = Number(match[1]);
  if (hours > 23) return "";
  return `${String(hours).padStart(2, "0")}:${match[2]}`;
}

function asPublic(row: {
  userId: string;
  workDate: Date;
  kind: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  splitStartTime?: string;
  splitEndTime?: string;
  splitBreakMinutes?: number;
  note: string;
  noteDe: string;
  noteIt: string;
  templateId: string | null;
  leaveCategory?: string;
  leaveDuration?: string;
  createdBy?: { firstName: string; lastName: string } | null;
  updatedBy?: { firstName: string; lastName: string } | null;
}, locale: string, draft = false): PublicShift {
  const kind = row.kind === "OFF" ? "off" : row.kind === "VACATION" ? "vac" : "work";
  const leaveCategory = kind === "off" ? fromDbCategory(row.leaveCategory ?? "") : "";
  const leaveDuration = kind === "off" || kind === "vac" ? fromDbDuration(row.leaveDuration ?? "") : "";
  return {
    userId: row.userId,
    date: row.workDate.toISOString().slice(0, 10),
    kind,
    start: row.startTime,
    end: row.endTime,
    breakMins: row.breakMinutes,
    splitStart: row.splitStartTime ?? "",
    splitEnd: row.splitEndTime ?? "",
    splitBreakMins: row.splitBreakMinutes ?? 0,
    note: pickLocalized(row.note, row.noteDe, row.noteIt, locale),
    templateId: row.templateId ?? "",
    leaveCategory: kind === "off" ? leaveCategory : kind === "vac" ? "vacation" : "",
    leaveDuration,
    updatedBy: personName(row.updatedBy) || personName(row.createdBy),
    draft,
  };
}

export async function ensureShiftTable() {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "hotel_shifts" (
      "id" UUID NOT NULL,
      "hotel_tenant_id" UUID NOT NULL,
      "user_id" UUID NOT NULL,
      "created_by_id" UUID NOT NULL,
      "template_id" UUID,
      "work_date" DATE NOT NULL,
      "kind" VARCHAR(20) NOT NULL,
      "start_time" VARCHAR(5) NOT NULL DEFAULT '',
      "end_time" VARCHAR(5) NOT NULL DEFAULT '',
      "break_minutes" INTEGER NOT NULL DEFAULT 0,
      "leave_category" VARCHAR(20) NOT NULL DEFAULT '',
      "leave_duration" VARCHAR(20) NOT NULL DEFAULT '',
      "note" TEXT NOT NULL DEFAULT '',
      "note_de" TEXT NOT NULL DEFAULT '',
      "note_it" TEXT NOT NULL DEFAULT '',
      "original_locale" VARCHAR(8) NOT NULL DEFAULT 'en',
      "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "hotel_shifts_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`ALTER TABLE "hotel_shifts" ADD COLUMN IF NOT EXISTS "leave_category" VARCHAR(20) NOT NULL DEFAULT ''`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "hotel_shifts" ADD COLUMN IF NOT EXISTS "leave_duration" VARCHAR(20) NOT NULL DEFAULT ''`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "hotel_shifts" ADD COLUMN IF NOT EXISTS "updated_by_id" UUID`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "hotel_shifts" ADD COLUMN IF NOT EXISTS "split_start_time" VARCHAR(5) NOT NULL DEFAULT ''`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "hotel_shifts" ADD COLUMN IF NOT EXISTS "split_end_time" VARCHAR(5) NOT NULL DEFAULT ''`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "hotel_shifts" ADD COLUMN IF NOT EXISTS "split_break_minutes" INTEGER NOT NULL DEFAULT 0`);
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "hotel_shifts_hotel_tenant_id_user_id_work_date_key" ON "hotel_shifts"("hotel_tenant_id", "user_id", "work_date")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "hotel_shifts_hotel_tenant_id_work_date_idx" ON "hotel_shifts"("hotel_tenant_id", "work_date")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "hotel_shifts_user_id_work_date_idx" ON "hotel_shifts"("user_id", "work_date")`);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "hotel_shift_drafts" (
      "id" UUID NOT NULL,
      "hotel_tenant_id" UUID NOT NULL,
      "user_id" UUID NOT NULL,
      "created_by_id" UUID NOT NULL,
      "template_id" UUID,
      "work_date" DATE NOT NULL,
      "kind" VARCHAR(20) NOT NULL,
      "start_time" VARCHAR(5) NOT NULL DEFAULT '',
      "end_time" VARCHAR(5) NOT NULL DEFAULT '',
      "break_minutes" INTEGER NOT NULL DEFAULT 0,
      "leave_category" VARCHAR(20) NOT NULL DEFAULT '',
      "leave_duration" VARCHAR(20) NOT NULL DEFAULT '',
      "note" TEXT NOT NULL DEFAULT '',
      "note_de" TEXT NOT NULL DEFAULT '',
      "note_it" TEXT NOT NULL DEFAULT '',
      "original_locale" VARCHAR(8) NOT NULL DEFAULT 'en',
      "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_by_id" UUID,
      CONSTRAINT "hotel_shift_drafts_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`ALTER TABLE "hotel_shift_drafts" ADD COLUMN IF NOT EXISTS "split_start_time" VARCHAR(5) NOT NULL DEFAULT ''`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "hotel_shift_drafts" ADD COLUMN IF NOT EXISTS "split_end_time" VARCHAR(5) NOT NULL DEFAULT ''`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "hotel_shift_drafts" ADD COLUMN IF NOT EXISTS "split_break_minutes" INTEGER NOT NULL DEFAULT 0`);
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "hotel_shift_drafts_hotel_tenant_id_user_id_work_date_key" ON "hotel_shift_drafts"("hotel_tenant_id", "user_id", "work_date")`);
}

type ShiftWrite = {
  kind: string;
  templateId: string | null;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  splitStartTime: string;
  splitEndTime: string;
  splitBreakMinutes: number;
  leaveCategory: string;
  leaveDuration: string;
  originalLocale: string;
  note: string;
  noteDe: string;
  noteIt: string;
};

async function writeShiftRow(
  tx: Prisma.TransactionClient,
  table: "hotel_shifts" | "hotel_shift_drafts",
  actor: ScheduleActor,
  userId: string,
  workDate: string,
  data: ShiftWrite,
) {
  const id = randomUUID();
  await tx.$executeRawUnsafe(
    `INSERT INTO "${table}" (
      "id","hotel_tenant_id","user_id","created_by_id","updated_by_id","template_id","work_date","kind",
      "start_time","end_time","break_minutes","split_start_time","split_end_time","split_break_minutes","leave_category","leave_duration","original_locale",
      "note","note_de","note_it","created_at","updated_at"
    ) VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
    ON CONFLICT ("hotel_tenant_id","user_id","work_date") DO UPDATE SET
      "kind"=EXCLUDED."kind",
      "template_id"=EXCLUDED."template_id",
      "start_time"=EXCLUDED."start_time",
      "end_time"=EXCLUDED."end_time",
      "break_minutes"=EXCLUDED."break_minutes",
      "split_start_time"=EXCLUDED."split_start_time",
      "split_end_time"=EXCLUDED."split_end_time",
      "split_break_minutes"=EXCLUDED."split_break_minutes",
      "leave_category"=EXCLUDED."leave_category",
      "leave_duration"=EXCLUDED."leave_duration",
      "original_locale"=EXCLUDED."original_locale",
      "note"=EXCLUDED."note",
      "note_de"=EXCLUDED."note_de",
      "note_it"=EXCLUDED."note_it",
      "updated_by_id"=EXCLUDED."updated_by_id",
      "updated_at"=CURRENT_TIMESTAMP`,
    id,
    actor.hotel_tenant_id,
    userId,
    actor.id,
    actor.id,
    data.templateId,
    workDate,
    data.kind,
    data.startTime,
    data.endTime,
    data.breakMinutes,
    data.splitStartTime,
    data.splitEndTime,
    data.splitBreakMinutes,
    data.leaveCategory,
    data.leaveDuration,
    data.originalLocale,
    data.note,
    data.noteDe,
    data.noteIt,
  );
}

export async function upsertShiftDays(
  tx: Prisma.TransactionClient,
  actor: ScheduleActor,
  userId: string,
  dates: string[],
  data: ShiftWrite,
) {
  for (const workDate of dates) {
    await writeShiftRow(tx, "hotel_shift_drafts", actor, userId, workDate, data);
  }
}

export async function applyOffDays(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  actor: ScheduleActor,
  input: {
    userId: string;
    dates: string[];
    category: LeaveCategory;
    duration: LeaveDuration;
    startTime: string;
    endTime: string;
    notes: { en: string; de: string; it: string };
    locale: string;
  },
) {
  if (input.category === "swap") return;
  const vacation = input.category === "vacation";
  const partial = input.duration === "partial";
  const data: ShiftWrite = {
    kind: vacation ? "VACATION" : "OFF",
    templateId: null,
    startTime: partial ? input.startTime : "",
    endTime: partial ? input.endTime : "",
    breakMinutes: 0,
    splitStartTime: "",
    splitEndTime: "",
    splitBreakMinutes: 0,
    leaveCategory: vacation ? "" : toDbCategory(input.category),
    leaveDuration: toDbDuration(input.duration),
    originalLocale: input.locale,
    note: input.notes.en,
    noteDe: input.notes.de,
    noteIt: input.notes.it,
  };
  for (const workDate of input.dates) {
    await writeShiftRow(tx, "hotel_shifts", actor, input.userId, workDate, data);
  }
  await tx.hotelShiftDraft.deleteMany({
    where: {
      hotelTenantId: actor.hotel_tenant_id,
      userId: input.userId,
      workDate: { in: input.dates.map((date) => new Date(`${date}T00:00:00.000Z`)) },
    },
  });
}

export async function applySwapDays(
  tx: Prisma.TransactionClient,
  actor: ScheduleActor,
  input: { userId: string; otherUserId: string; dates: string[] },
) {
  if (input.userId === input.otherUserId) return;
  for (const workDate of input.dates) {
    const day = new Date(`${workDate}T00:00:00.000Z`);
    const left = await effectiveShift(tx, actor.hotel_tenant_id, input.userId, day);
    const right = await effectiveShift(tx, actor.hotel_tenant_id, input.otherUserId, day);
    await assignLiveShift(tx, actor, input.userId, workDate, toShiftWrite(right));
    await assignLiveShift(tx, actor, input.otherUserId, workDate, toShiftWrite(left));
  }
}

async function effectiveShift(tx: Prisma.TransactionClient, hotelTenantId: string, userId: string, workDate: Date) {
  const draft = await tx.hotelShiftDraft.findFirst({ where: { hotelTenantId, userId, workDate } });
  if (draft) return draft;
  return tx.hotelShift.findFirst({ where: { hotelTenantId, userId, workDate } });
}

function toShiftWrite(row: {
  kind: string;
  templateId: string | null;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  splitStartTime?: string;
  splitEndTime?: string;
  splitBreakMinutes?: number;
  leaveCategory: string;
  leaveDuration: string;
  originalLocale: string;
  note: string;
  noteDe: string;
  noteIt: string;
} | null): ShiftWrite | null {
  if (!row) return null;
  return {
    kind: row.kind,
    templateId: row.templateId,
    startTime: row.startTime,
    endTime: row.endTime,
    breakMinutes: row.breakMinutes,
    splitStartTime: row.splitStartTime ?? "",
    splitEndTime: row.splitEndTime ?? "",
    splitBreakMinutes: row.splitBreakMinutes ?? 0,
    leaveCategory: row.leaveCategory,
    leaveDuration: row.leaveDuration,
    originalLocale: row.originalLocale,
    note: row.note,
    noteDe: row.noteDe,
    noteIt: row.noteIt,
  };
}

async function assignLiveShift(
  tx: Prisma.TransactionClient,
  actor: ScheduleActor,
  userId: string,
  workDate: string,
  data: ShiftWrite | null,
) {
  const day = new Date(`${workDate}T00:00:00.000Z`);
  if (data) await writeShiftRow(tx, "hotel_shifts", actor, userId, workDate, data);
  else {
    await tx.hotelShift.deleteMany({
      where: { hotelTenantId: actor.hotel_tenant_id, userId, workDate: day },
    });
  }
  await tx.hotelShiftDraft.deleteMany({
    where: { hotelTenantId: actor.hotel_tenant_id, userId, workDate: day },
  });
}

function shiftKey(userId: string, workDate: Date | string) {
  const date = typeof workDate === "string" ? workDate.slice(0, 10) : workDate.toISOString().slice(0, 10);
  return `${userId}:${date}`;
}

function isoDay(value: Date | string) {
  return typeof value === "string" ? value.slice(0, 10) : value.toISOString().slice(0, 10);
}

export async function workShiftConflictDates(actor: ScheduleActor, userId: string, dates: string[]) {
  const unique = [...new Set(dates.filter((date) => DATE.test(date)))];
  if (!unique.length || !UUID.test(userId)) return [];
  await ensureShiftTable();
  const days = unique.map((date) => new Date(`${date}T00:00:00.000Z`));
  const where = { hotelTenantId: actor.hotel_tenant_id, userId, workDate: { in: days } };
  const published = await prisma.hotelShift.findMany({ where, select: { workDate: true, kind: true } });
  const drafts = await prisma.hotelShiftDraft.findMany({ where, select: { workDate: true, kind: true } });
  return conflictingWorkDates(unique, [
    ...published.map((row) => ({ date: isoDay(row.workDate), kind: row.kind, draft: false })),
    ...drafts.map((row) => ({ date: isoDay(row.workDate), kind: row.kind, draft: true })),
  ]);
}

export async function countShiftDrafts(actor: ScheduleActor) {
  if (!actor.canManage) return 0;
  await ensureShiftTable();
  try {
    return await prisma.hotelShiftDraft.count({ where: { hotelTenantId: actor.hotel_tenant_id, user: { isEmployee: true } } });
  } catch {
    return 0;
  }
}

export async function listWeekShifts(actor: ScheduleActor, weekStart: string, locale: string) {
  if (!DATE.test(weekStart)) return [];
  return listShiftsInRange(actor, weekStart, addDaysIso(weekStart, 6), locale);
}

/** Work streaks of 7 or more published days that touch this week. Unpublished drafts are ignored. */
export async function listSevenDayWarnings(actor: ScheduleActor, weekStart: string) {
  if (!DATE.test(weekStart)) return [];
  const monday = mondayOfIso(weekStart);
  await ensureShiftTable();
  const from = new Date(`${addDaysIso(monday, -6)}T00:00:00.000Z`);
  const to = new Date(`${addDaysIso(monday, 12)}T00:00:00.000Z`);
  const published = await prisma.hotelShift.findMany({
    where: { hotelTenantId: actor.hotel_tenant_id, workDate: { gte: from, lte: to }, kind: "WORK", user: { isEmployee: true } },
    select: { userId: true, workDate: true },
  });
  return sevenDayWorkWarnings(
    published.map((row) => ({ userId: row.userId, date: isoDay(row.workDate) })),
    weekIsoDates(monday),
  );
}

export async function listShiftsInRange(actor: ScheduleActor, fromIso: string, toIso: string, locale: string) {
  if (!DATE.test(fromIso) || !DATE.test(toIso) || toIso < fromIso) return [];
  await ensureShiftTable();
  const from = new Date(`${fromIso}T00:00:00.000Z`);
  const to = new Date(`${toIso}T00:00:00.000Z`);
  const include = {
    createdBy: { select: { firstName: true, lastName: true } },
    updatedBy: { select: { firstName: true, lastName: true } },
  };
  const published = await prisma.hotelShift.findMany({
    where: { hotelTenantId: actor.hotel_tenant_id, workDate: { gte: from, lte: to }, user: { isEmployee: true, isDeleted: false } },
    include,
  });
  if (!actor.canManage) return published.map((row) => asPublic(row, locale, false));

  let drafts: Awaited<ReturnType<typeof prisma.hotelShiftDraft.findMany>> = [];
  try {
    drafts = await prisma.hotelShiftDraft.findMany({
      where: { hotelTenantId: actor.hotel_tenant_id, workDate: { gte: from, lte: to }, user: { isEmployee: true, isDeleted: false } },
      include,
    });
  } catch {
    drafts = [];
  }
  const merged = new Map<string, PublicShift>();
  for (const row of published) merged.set(shiftKey(row.userId, row.workDate), asPublic(row, locale, false));
  for (const row of drafts) merged.set(shiftKey(row.userId, row.workDate), asPublic(row, locale, true));
  return [...merged.values()];
}

export async function copyWeekShifts(actor: ScheduleActor, fromWeekStart: string, toWeekStart: string) {
  if (!DATE.test(fromWeekStart) || !DATE.test(toWeekStart)) return { error: "INVALID" as const };
  const sourceMonday = mondayOfIso(fromWeekStart);
  const targetMonday = mondayOfIso(toWeekStart);
  if (sourceMonday === targetMonday) return { error: "SAME_WEEK" as const };
  await ensureShiftTable();
  const sourceDates = weekIsoDates(sourceMonday);
  const targetDates = weekIsoDates(targetMonday);
  const from = new Date(`${sourceMonday}T00:00:00.000Z`);
  const to = new Date(`${addDaysIso(sourceMonday, 6)}T00:00:00.000Z`);
  const cells = await prisma.$transaction(async (tx) => {
    const staffIds = new Set((await tx.user.findMany({
      where: { hotelTenantId: actor.hotel_tenant_id, isEmployee: true, isDeleted: false },
      select: { id: true },
    })).map((row) => row.id));
    const published = await tx.hotelShift.findMany({
      where: { hotelTenantId: actor.hotel_tenant_id, workDate: { gte: from, lte: to }, userId: { in: [...staffIds] } },
    });
    let drafts: typeof published = [];
    try {
      drafts = await tx.hotelShiftDraft.findMany({
        where: { hotelTenantId: actor.hotel_tenant_id, workDate: { gte: from, lte: to }, userId: { in: [...staffIds] } },
      }) as typeof published;
    } catch {
      drafts = [];
    }
    const merged = new Map<string, (typeof published)[number]>();
    for (const row of published) merged.set(shiftKey(row.userId, row.workDate), row);
    for (const row of drafts) merged.set(shiftKey(row.userId, row.workDate), row);
    let copied = 0;
    for (const row of merged.values()) {
      if (!shouldCopyWeekShift(row.kind)) continue;
      const date = typeof row.workDate === "string" ? String(row.workDate).slice(0, 10) : row.workDate.toISOString().slice(0, 10);
      const index = sourceDates.indexOf(date);
      if (index < 0) continue;
      const data = toShiftWrite(row);
      if (!data) continue;
      await writeShiftRow(tx, "hotel_shift_drafts", actor, row.userId, targetDates[index], data);
      copied += 1;
    }
    await recordAuditLog(tx, { module: "schedule",
      hotelTenantId: actor.hotel_tenant_id,
      actorId: actor.id,
      action: "CREATE",
      entityType: "SHIFT_DRAFT",
      entityId: randomUUID(),
      changes: { after: { title: `${sourceMonday} → ${targetMonday} · ${copied}` } },
    });
    return copied;
  });
  return { cells, targetWeekStart: targetMonday };
}

export async function publishWeekShifts(actor: ScheduleActor, weekStart: string) {
  if (!DATE.test(weekStart)) return { error: "INVALID" as const };
  const monday = mondayOfIso(weekStart);
  const from = new Date(`${monday}T00:00:00.000Z`);
  const to = new Date(`${addDaysIso(monday, 6)}T00:00:00.000Z`);
  await ensureShiftTable();
  const result = await prisma.$transaction(async (tx) => {
    const staffIds = new Set((await tx.user.findMany({
      where: { hotelTenantId: actor.hotel_tenant_id, isEmployee: true, isDeleted: false },
      select: { id: true },
    })).map((row) => row.id));
    const drafts = await tx.hotelShiftDraft.findMany({
      where: { hotelTenantId: actor.hotel_tenant_id, workDate: { gte: from, lte: to }, userId: { in: [...staffIds] } },
    });
    if (!drafts.length) return { cells: 0, employees: 0 };
    for (const draft of drafts) {
      const existing = await tx.hotelShift.findFirst({
        where: { hotelTenantId: actor.hotel_tenant_id, userId: draft.userId, workDate: draft.workDate },
      });
      const payload = {
        kind: draft.kind,
        templateId: draft.templateId,
        startTime: draft.startTime,
        endTime: draft.endTime,
        breakMinutes: draft.breakMinutes,
        splitStartTime: draft.splitStartTime,
        splitEndTime: draft.splitEndTime,
        splitBreakMinutes: draft.splitBreakMinutes,
        leaveCategory: draft.leaveCategory,
        leaveDuration: draft.leaveDuration,
        originalLocale: draft.originalLocale,
        note: draft.note,
        noteDe: draft.noteDe,
        noteIt: draft.noteIt,
        updatedById: actor.id,
      };
      if (existing) await tx.hotelShift.update({ where: { id: existing.id }, data: payload });
      else {
        await tx.hotelShift.create({
          data: {
            id: randomUUID(),
            hotelTenantId: actor.hotel_tenant_id,
            userId: draft.userId,
            createdById: actor.id,
            workDate: draft.workDate,
            ...payload,
          },
        });
      }
    }
    await tx.hotelShiftDraft.deleteMany({
      where: { hotelTenantId: actor.hotel_tenant_id, workDate: { gte: from, lte: to } },
    });
    const publishedUserIds = [...new Set(drafts.map((draft) => draft.userId))];
    await notifySchedulePublished(tx, actor.hotel_tenant_id, publishedUserIds, actor.id);
    await recordAuditLog(tx, { module: "schedule",
      hotelTenantId: actor.hotel_tenant_id,
      actorId: actor.id,
      action: "STATUS_CHANGE",
      entityType: "SHIFT",
      entityId: randomUUID(),
      changes: { after: { title: `${monday} · ${drafts.length} cells`, status: "PUBLISHED", cells: drafts.length, employees: publishedUserIds.filter((id) => id !== actor.id).length } },
    });
    return { cells: drafts.length, employees: publishedUserIds.filter((id) => id !== actor.id).length };
  });
  return result;
}

export async function saveShiftAssignment(actor: ScheduleActor, body: Record<string, unknown> | null, locale: string) {
  await ensureShiftTable();
  if (!body) return { error: "INVALID" as const };
  const userId = typeof body.userId === "string" ? body.userId : "";
  const date = typeof body.date === "string" ? body.date : "";
  if (!UUID.test(userId) || !DATE.test(date)) return { error: "INVALID" as const };
  const employee = await prisma.user.findFirst({
    where: { id: userId, hotelTenantId: actor.hotel_tenant_id, isDeleted: false, isActive: true, isEmployee: true },
    select: { id: true },
  });
  if (!employee) return { error: "INVALID" as const };

  const preset = typeof body.template === "string" ? body.template : "";
  let kind = "WORK";
  let templateId: string | null = null;
  let leaveCategory = "";
  let leaveDuration = "";
  if (preset === "off") {
    kind = "OFF";
    const category = asLeaveCategory(body.leaveCategory) ?? "paid";
    const duration = asLeaveDuration(body.leaveDuration) ?? "full";
    leaveCategory = toDbCategory(category);
    leaveDuration = toDbDuration(duration);
  } else if (preset === "vac") {
    kind = "VACATION";
    leaveDuration = toDbDuration(asLeaveDuration(body.leaveDuration) ?? "full");
  }
  else if (UUID.test(preset)) {
    const template = await prisma.hotelShiftTemplate.findFirst({
      where: { id: preset, hotelTenantId: actor.hotel_tenant_id },
      select: { id: true },
    });
    if (!template) return { error: "INVALID" as const };
    templateId = template.id;
  }

  const start = parseTime(typeof body.start === "string" ? body.start : "");
  const end = parseTime(typeof body.end === "string" ? body.end : "");
  const work = kind === "WORK";
  const breakMins = breakMinutesForSave(body.breakMins, work);
  if (breakMins === null) return { error: "INVALID_BREAK" as const };
  const splitStart = work ? parseTime(typeof body.splitStart === "string" ? body.splitStart : "") : "";
  const splitEnd = work ? parseTime(typeof body.splitEnd === "string" ? body.splitEnd : "") : "";
  if ((splitStart && !splitEnd) || (!splitStart && splitEnd)) return { error: "INVALID_TIMES" as const };
  const splitBreakMins = splitStart ? breakMinutesForSave(body.splitBreakMins, true) : 0;
  if (splitBreakMins === null) return { error: "INVALID_BREAK" as const };
  const needsTimes = work || ((kind === "OFF" || kind === "VACATION") && leaveDuration === "PARTIAL");
  if (needsTimes && (!start || !end)) return { error: "INVALID_TIMES" as const };

  const repeat = typeof body.repeat === "string" ? body.repeat : "";
  const dates = repeat === "thisWeek"
    ? datesFromThroughWeeks(date, 1)
    : Number.isInteger(Number(repeat)) && Number(repeat) >= 2 && Number(repeat) <= 8
      ? datesFromThroughWeeks(date, Number(repeat))
      : [date];
  const keepTimes = kind === "WORK" || leaveDuration === "PARTIAL";
  if (kind === "OFF" && leaveCategory === "PAID_SICK" && body.confirmOverwrite !== true) {
    const conflicts = await workShiftConflictDates(actor, userId, dates);
    if (conflicts.length) return { error: "SHIFT_CONFLICT" as const, dates: conflicts };
  }

  const note = typeof body.note === "string" ? body.note.trim().slice(0, 2000) : "";
  const source = locale === "de" || locale === "it" ? locale : "en";
  const notes = await translateShiftNote(actor.hotel_tenant_id, source, note);

  await prisma.$transaction(async (tx) => {
    await upsertShiftDays(tx, actor, userId, dates, {
      kind,
      templateId,
      startTime: keepTimes ? start : "",
      endTime: keepTimes ? end : "",
      breakMinutes: work ? breakMins : 0,
      splitStartTime: splitStart,
      splitEndTime: splitEnd,
      splitBreakMinutes: splitBreakMins,
      leaveCategory,
      leaveDuration,
      originalLocale: source,
      note: notes.en,
      noteDe: notes.de,
      noteIt: notes.it,
    });
    await recordAuditLog(tx, { module: "schedule",
      hotelTenantId: actor.hotel_tenant_id,
      actorId: actor.id,
      action: "CREATE",
      entityType: "SHIFT_DRAFT",
      entityId: userId,
      changes: { after: { title: `${dates[0]}${dates.length > 1 ? ` +${dates.length - 1}` : ""} · ${kind}` } },
    });
  });
  return { ok: true as const, dates, dayCount: dates.length, repeat: dates.length === 1 ? "none" : repeat || "none" };
}

export async function saveAiDrafts(actor: ScheduleActor, rows: { userId: string; date: string; start: string; end: string; breakMins: unknown; templateId: string }[]) {
  await ensureShiftTable();
  const unique = new Map<string, { userId: string; date: string; start: string; end: string; breakMins: number; templateId: string }>();
  for (const row of rows.slice(0, 300)) {
    const start = parseTime(row.start);
    const end = parseTime(row.end);
    const breakMins = breakMinutesForSave(row.breakMins, true);
    if (!UUID.test(row.userId) || !DATE.test(row.date) || !start || !end || breakMins == null) continue;
    unique.set(`${row.userId}|${row.date}`, {
      userId: row.userId,
      date: row.date,
      start,
      end,
      breakMins,
      templateId: UUID.test(row.templateId) ? row.templateId : "",
    });
  }
  const pending = [...unique.values()];
  if (!pending.length) return { saved: 0 };
  const userIds = [...new Set(pending.map((row) => row.userId))];
  const templateIds = [...new Set(pending.map((row) => row.templateId).filter(Boolean))];
  const [employees, templates] = await Promise.all([
    prisma.user.findMany({
      where: { hotelTenantId: actor.hotel_tenant_id, id: { in: userIds }, isActive: true, isDeleted: false, isEmployee: true },
      select: { id: true },
    }),
    templateIds.length
      ? prisma.hotelShiftTemplate.findMany({
        where: { hotelTenantId: actor.hotel_tenant_id, id: { in: templateIds } },
        select: { id: true },
      })
      : Promise.resolve([]),
  ]);
  const allowedUsers = new Set(employees.map((row) => row.id));
  const allowedTemplates = new Set(templates.map((row) => row.id));
  let saved = 0;
  await prisma.$transaction(async (tx) => {
    for (const row of pending) {
      if (!allowedUsers.has(row.userId)) continue;
      const day = new Date(`${row.date}T00:00:00.000Z`);
      const where = { hotelTenantId: actor.hotel_tenant_id, userId: row.userId, workDate: day };
      const published = await tx.hotelShift.findFirst({ where, select: { id: true } });
      const draft = published ? null : await tx.hotelShiftDraft.findFirst({ where, select: { id: true } });
      const leave = published || draft ? null : await tx.hotelLeaveRequest.findFirst({
        where: {
          hotelTenantId: actor.hotel_tenant_id,
          userId: row.userId,
          status: { not: "REJECTED" },
          category: { not: "SWAP" },
          startDate: { lte: day },
          endDate: { gte: day },
        },
        select: { id: true },
      });
      if (published || draft || leave) continue;
      await writeShiftRow(tx, "hotel_shift_drafts", actor, row.userId, row.date, {
        kind: "WORK",
        templateId: allowedTemplates.has(row.templateId) ? row.templateId : null,
        startTime: row.start,
        endTime: row.end,
        breakMinutes: row.breakMins,
        splitStartTime: "",
        splitEndTime: "",
        splitBreakMinutes: 0,
        leaveCategory: "",
        leaveDuration: "",
        originalLocale: "en",
        note: "",
        noteDe: "",
        noteIt: "",
      });
      saved += 1;
    }
    if (saved) {
      await recordAuditLog(tx, { module: "schedule",
        hotelTenantId: actor.hotel_tenant_id,
        actorId: actor.id,
        action: "CREATE",
        entityType: "SHIFT_DRAFT",
        entityId: actor.id,
        changes: { after: { title: `${saved} AI draft shifts` } },
      });
    }
  });
  return { saved };
}

export async function deleteShiftDay(actor: ScheduleActor, userId: string, date: string) {
  await ensureShiftTable();
  if (!UUID.test(userId) || !DATE.test(date)) return { error: "INVALID" as const };
  const day = new Date(`${date}T00:00:00.000Z`);
  await prisma.$transaction(async (tx) => {
    const where = { hotelTenantId: actor.hotel_tenant_id, userId, workDate: day };
    await tx.hotelShiftDraft.deleteMany({ where });
    await tx.hotelShift.deleteMany({ where });
    await recordAuditLog(tx, { module: "schedule",
      hotelTenantId: actor.hotel_tenant_id,
      actorId: actor.id,
      action: "DELETE",
      entityType: "SHIFT",
      entityId: userId,
      changes: { after: { title: date } },
    });
  });
  return { ok: true as const };
}
