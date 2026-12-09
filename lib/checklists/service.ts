import "server-only";

import { randomUUID } from "node:crypto";
import type { HotelChecklistAssignType, HotelChecklistDueType, HotelChecklistItemState, HotelChecklistKind, HotelChecklistRecurrence, HotelChecklistStatus, Prisma } from "../../app/generated/prisma/client";
import { recordAuditLog } from "../audit/audit-service";
import { pickLocalized } from "../recruiting/job-fields";
import { formatHotelDate, formatHotelDateTime } from "../hotel/clock";
import { hotelTimeZoneFor } from "../hotel/context";
import { prisma } from "../prisma";
import { departmentIdsOf } from "../users/memberships";
import type { TasksActor } from "../tasks/access";
import { copyAttachmentFile, deleteAttachmentFile, isAttachmentUpload, saveAttachmentFile } from "../attachments/storage";
import { hotelTodayIso, isoDate, nextDueIso, parseIsoDate } from "./recurrence";
import { notifyChecklist, recipientIds } from "./spawn";
import { translateChecklistFields } from "./translate";
import { checklistDueTime } from "./due-time";
import { ensureChecklistDueTime } from "./ensure-due-time";
import { checklistCompletionError, checklistItemError, isChecklistItemState } from "./item-policy";
import { normalizeRecordedValue, parseChecklistItems } from "./item-value";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const include = {
  createdBy: { select: { firstName: true, lastName: true } },
  assignee: { select: { id: true, firstName: true, lastName: true } },
  completedBy: { select: { firstName: true, lastName: true } },
  department: { select: { id: true, nameEn: true, nameDe: true, nameIt: true } },
  departments: {
    select: {
      departmentId: true,
      department: { select: { nameEn: true, nameDe: true, nameIt: true } },
    },
  },
  attachments: { orderBy: { createdAt: "asc" as const } },
  original: { select: { id: true, attachments: { orderBy: { createdAt: "asc" as const } } } },
  items: {
    orderBy: { sortOrder: "asc" as const },
    include: {
      assignee: { select: { id: true, firstName: true, lastName: true } },
      attachments: { orderBy: { createdAt: "asc" as const } },
    },
  },
  completions: {
    orderBy: { createdAt: "desc" as const },
    take: 8,
    include: { author: { select: { firstName: true, lastName: true } } },
  },
};

type Row = Prisma.HotelChecklistGetPayload<{ include: typeof include }>;

export function isUuid(value: string) {
  return uuid.test(value);
}

function nameOf(row: { firstName: string; lastName: string } | null) {
  return row ? `${row.firstName} ${row.lastName}`.trim() : "";
}

function dateOf(value: Date | null, locale: string, timeZone?: string | null) {
  if (!value) return "";
  return formatHotelDate(value, locale, timeZone);
}

function dateTimeOf(value: Date | null, locale: string, timeZone?: string | null) {
  if (!value) return "";
  return formatHotelDateTime(value, locale, timeZone);
}

function titlesOf(row: { title: string; titleDe: string; titleIt: string }) {
  return { title: row.title, titleDe: row.titleDe, titleIt: row.titleIt };
}

function assignedWhere(actor: TasksActor): Prisma.HotelChecklistWhereInput[] {
  return [
    { assignType: "ALL" },
    ...(departmentIdsOf(actor).length ? [{
      assignType: "DEPT" as const,
      OR: [
        { departments: { some: { departmentId: { in: departmentIdsOf(actor) } } } },
        { departmentId: { in: departmentIdsOf(actor) } },
      ],
    }] : []),
    { assignType: "PERSON", assigneeId: actor.id },
  ];
}

function liveChecklistWhere(): Prisma.HotelChecklistWhereInput {
  return {
    isDeleted: false,
    OR: [
      { origin: "ORIGINAL" },
      { original: { isDeleted: false } },
    ],
  };
}

export function visibleChecklistWhere(actor: TasksActor): Prisma.HotelChecklistWhereInput {
  if (actor.canManage) return { hotelTenantId: actor.hotel_tenant_id, ...liveChecklistWhere() };
  return {
    hotelTenantId: actor.hotel_tenant_id,
    isDeleted: false,
    kind: "CHECKLIST",
    status: "ACTIVE",
    AND: [
      { OR: [{ origin: "ORIGINAL" }, { original: { isDeleted: false } }] },
      { OR: assignedWhere(actor) },
    ],
  };
}

export function toPublicChecklist(row: Row, locale: string, today: string, timeZone?: string | null) {
  const departmentIds = row.departments.length
    ? row.departments.map((item) => item.departmentId)
    : row.departmentId ? [row.departmentId] : [];
  const assignee = row.assignType === "PERSON"
    ? nameOf(row.assignee)
    : row.assignType === "DEPT" && row.departments.length
      ? row.departments.map((item) => pickLocalized(item.department.nameEn, item.department.nameDe, item.department.nameIt, locale)).join(", ")
      : row.assignType === "DEPT" && row.department
        ? pickLocalized(row.department.nameEn, row.department.nameDe, row.department.nameIt, locale)
        : "";
  const resolved = row.items.filter((item) => item.state !== "OPEN").length;
  const nextIso = row.origin === "RUN" ? isoDate(row.dueAt) : nextDueIso(row, today);
  const attachments = row.origin === "RUN" && row.original ? row.original.attachments : row.attachments;
  return {
    id: row.id,
    originalId: row.originalId || "",
    origin: row.origin === "RUN" ? "run" : "original",
    isOriginal: row.origin === "ORIGINAL" && row.dueType === "RECURRING" && row.kind === "CHECKLIST",
    kind: row.kind === "TEMPLATE" ? "template" : "checklist",
    title: pickLocalized(row.title, row.titleDe, row.titleIt, locale),
    desc: pickLocalized(row.description, row.descriptionDe, row.descriptionIt, locale),
    status: row.status === "DRAFT" ? "draft" : row.status === "ARCHIVED" ? "archived" : "active",
    assignType: row.assignType === "PERSON" ? "person" : row.assignType === "DEPT" ? "dept" : "all",
    assignee,
    assigneeId: row.assigneeId || "",
    departmentId: departmentIds[0] || "",
    departmentIds,
    dueType: row.dueType === "RECURRING" ? "recurring" : "once",
    recurrence: row.recurrence.toLowerCase() as "once" | "daily" | "weekly" | "monthly" | "quarterly" | "half_yearly" | "yearly",
    weekdays: row.weekdays,
    dueIso: isoDate(row.dueAt),
    dueTime: row.dueTime || "",
    startIso: isoDate(row.startAt),
    endIso: isoDate(row.endAt),
    nextDue: dateOf(parseIsoDate(nextIso), locale, timeZone),
    nextDueIso: nextIso,
    completedAt: dateTimeOf(row.completedAt, locale, timeZone),
    completedBy: nameOf(row.completedBy),
    attachments: attachments.map((file) => ({
      id: file.id,
      name: file.fileName,
      type: "photo" as const,
      url: `/api/checklists/${row.id}/attachments/${file.id}`,
    })),
    items: row.items.map((item) => ({
      id: item.id,
      text: pickLocalized(item.text, item.textDe, item.textIt, locale),
      state: item.state === "DONE" ? "done" : item.state === "EXCEPTION" ? "exception" : "open",
      comment: item.comment,
      valueLabel: pickLocalized(item.valueLabel ?? "", item.valueLabelDe ?? "", item.valueLabelIt ?? "", locale),
      valueUnit: item.valueUnit ?? "",
      valueMin: item.valueMin ?? null,
      valueMax: item.valueMax ?? null,
      recordedValue: item.recordedValue ?? "",
      assigneeId: item.assigneeId || "",
      assignee: nameOf(item.assignee),
      attachments: item.attachments.map((file) => ({
        id: file.id,
        name: file.fileName,
        type: "photo" as const,
        url: `/api/checklists/${row.id}/attachments/${file.id}`,
      })),
    })),
    progress: `${resolved}/${row.items.length}`,
    completions: row.completions.map((item) => ({
      id: item.id,
      result: "done",
      author: nameOf(item.author),
      date: dateOf(item.createdAt, locale, timeZone),
    })),
  };
}

const MAX_CHECKLIST_FILES = 10;

function parseJsonList(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || !value.trim()) return [] as string[];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.map((item) => String(item).trim()).filter(Boolean) : [];
  } catch {
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }
}

function formValue(form: FormData, key: string) {
  return String(form.get(key) ?? "");
}

function parseJson(value: FormDataEntryValue | null): unknown {
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return [];
  }
}

function checklistBody(form: FormData): Record<string, unknown> {
  return {
    title: formValue(form, "title"),
    desc: formValue(form, "desc"),
    items: parseJson(form.get("items")),
    assignType: formValue(form, "assignType"),
    departmentId: formValue(form, "departmentId"),
    departmentIds: parseJsonList(form.get("departmentIds")),
    assigneeId: formValue(form, "assigneeId"),
    dueType: formValue(form, "dueType"),
    recurrence: formValue(form, "recurrence"),
    weekdays: parseJsonList(form.get("weekdays")),
    dueIso: formValue(form, "dueIso"),
    dueTime: formValue(form, "dueTime"),
    startIso: formValue(form, "startIso"),
    endIso: formValue(form, "endIso"),
    noEnd: formValue(form, "noEnd") === "true",
    status: formValue(form, "status"),
    kind: formValue(form, "kind"),
  };
}

async function saveUploads(files: File[]) {
  const saved: { fileName: string; storageKey: string; mimeType: string; byteSize: number }[] = [];
  for (const file of files) {
    const stored = await saveAttachmentFile("checklists", file);
    if (stored) saved.push({ fileName: stored.originalName, storageKey: stored.storageKey, mimeType: stored.mimeType, byteSize: stored.byteSize });
  }
  return saved;
}

async function copyAttachments(hotelTenantId: string, ids: string[]) {
  if (!ids.length) return [] as { fileName: string; storageKey: string; mimeType: string; byteSize: number }[];
  const rows = await prisma.hotelChecklistAttachment.findMany({ where: { id: { in: ids }, checklist: { hotelTenantId } } });
  const copied: { fileName: string; storageKey: string; mimeType: string; byteSize: number }[] = [];
  for (const file of rows) {
    const storageKey = await copyAttachmentFile("checklists", file.storageKey);
    if (storageKey) copied.push({ fileName: file.fileName, storageKey, mimeType: file.mimeType, byteSize: file.byteSize });
  }
  return copied;
}

async function collectAttachments(form: FormData, hotelTenantId: string, existing?: { attachments: { id: string; storageKey: string }[] }) {
  const keepIds = parseJsonList(form.get("keepAttachmentIds")).filter(isUuid);
  const kept = existing?.attachments.filter((file) => keepIds.includes(file.id)) ?? [];
  const copied = await copyAttachments(hotelTenantId, keepIds.filter((id) => !kept.some((file) => file.id === id)));
  const remaining = MAX_CHECKLIST_FILES - kept.length - copied.length;
  const saved = await saveUploads(form.getAll("files").filter(isAttachmentUpload).slice(0, Math.max(0, remaining)));
  const removed = existing?.attachments.filter((file) => !keepIds.includes(file.id)) ?? [];
  return { copied, saved, removed };
}

async function validDepartmentIds(hotelTenantId: string, ids: string[]) {
  const requested = [...new Set(ids.filter(isUuid))];
  if (!requested.length) return [] as string[];
  const rows = await prisma.department.findMany({
    where: { hotelTenantId, isDeleted: false, isActive: true, id: { in: requested } },
    select: { id: true },
  });
  const valid = new Set(rows.map((row) => row.id));
  return requested.filter((id) => valid.has(id));
}

async function validUserId(hotelTenantId: string, id: string) {
  if (!isUuid(id)) return null;
  const row = await prisma.user.findFirst({
    where: { hotelTenantId, id, isActive: true, isDeleted: false },
    select: { id: true },
  });
  return row?.id ?? null;
}

async function parsedBody(actor: TasksActor, body: Record<string, unknown>, locale: string) {
  const title = String(body.title ?? "").trim();
  if (!title) return { error: "INVALID" as const };
  const kind: HotelChecklistKind = String(body.kind) === "template" ? "TEMPLATE" : "CHECKLIST";
  const status: HotelChecklistStatus = String(body.status) === "draft" ? "DRAFT" : String(body.status) === "archived" ? "ARCHIVED" : "ACTIVE";
  const assignType: HotelChecklistAssignType = String(body.assignType) === "person" ? "PERSON" : String(body.assignType) === "dept" ? "DEPT" : "ALL";
  const dueType: HotelChecklistDueType = String(body.dueType) === "recurring" ? "RECURRING" : "ONCE";
  const recurrenceMap: Record<string, HotelChecklistRecurrence> = {
    daily: "DAILY", weekly: "WEEKLY", monthly: "MONTHLY", quarterly: "QUARTERLY", half_yearly: "HALF_YEARLY", yearly: "YEARLY", once: "ONCE",
  };
  const recurrence = dueType === "ONCE" ? "ONCE" : (recurrenceMap[String(body.recurrence)] ?? "WEEKLY");
  const requestedDepartmentIds = Array.isArray(body.departmentIds) && body.departmentIds.length
    ? body.departmentIds.map((id) => String(id))
    : [String(body.departmentId ?? "")];
  const departmentIds = assignType === "DEPT" ? await validDepartmentIds(actor.hotel_tenant_id, requestedDepartmentIds) : [];
  const departmentId = departmentIds[0] ?? null;
  const assigneeId = assignType === "PERSON" ? await validUserId(actor.hotel_tenant_id, String(body.assigneeId ?? "")) : null;
  if (assignType === "DEPT" && !departmentIds.length) return { error: "INVALID" as const };
  if (assignType === "PERSON" && !assigneeId) return { error: "INVALID" as const };
  const rawItems = parseChecklistItems(body.items);
  const locales = await translateChecklistFields(actor.hotel_tenant_id, locale, {
    title,
    desc: String(body.desc ?? ""),
    items: rawItems.map((item) => item.text),
    valueLabels: rawItems.map((item) => item.valueLabel),
  });
  const itemSpecs = rawItems.map((item, index) => ({
    text: locales.items[index],
    valueLabel: locales.valueLabels[index],
    valueUnit: item.valueUnit,
    valueMin: item.valueMin,
    valueMax: item.valueMax,
  }));
  const weekdays = Array.isArray(body.weekdays) ? body.weekdays.map((item) => String(item)).filter((item) => ["mo", "tu", "we", "th", "fr", "sa", "su"].includes(item)) : [];
  return {
    kind,
    status,
    assignType,
    dueType,
    recurrence,
    departmentId,
    departmentIds,
    assigneeId,
    weekdays,
    startAt: dueType === "RECURRING" ? parseIsoDate(String(body.startIso ?? "")) : null,
    endAt: dueType === "RECURRING" && !body.noEnd ? parseIsoDate(String(body.endIso ?? "")) : null,
    dueAt: dueType === "ONCE" ? parseIsoDate(String(body.dueIso ?? "")) : null,
    dueTime: checklistDueTime(body.dueTime),
    originalLocale: locale === "de" || locale === "it" ? locale : "en",
    title: locales.title.en,
    titleDe: locales.title.de,
    titleIt: locales.title.it,
    description: locales.desc.en,
    descriptionDe: locales.desc.de,
    descriptionIt: locales.desc.it,
    itemSpecs,
  };
}

function itemCreateData(item: {
  text: { en: string; de: string; it: string };
  valueLabel: { en: string; de: string; it: string };
  valueUnit: string;
  valueMin: number | null;
  valueMax: number | null;
}, index: number) {
  return {
    sortOrder: index,
    text: item.text.en,
    textDe: item.text.de,
    textIt: item.text.it,
    valueLabel: item.valueLabel.en,
    valueLabelDe: item.valueLabel.de,
    valueLabelIt: item.valueLabel.it,
    valueUnit: item.valueUnit,
    valueMin: item.valueMin,
    valueMax: item.valueMax,
  };
}

async function hotelToday(actor: TasksActor) {
  const timeZone = await hotelTimeZoneFor(actor.hotel_tenant_id);
  return { timeZone, today: hotelTodayIso(timeZone) };
}

export async function listChecklists(actor: TasksActor, locale: string) {
  await ensureChecklistDueTime();
  const { today, timeZone } = await hotelToday(actor);
  const rows = await prisma.hotelChecklist.findMany({
    where: visibleChecklistWhere(actor),
    include,
    orderBy: [{ status: "asc" }, { dueAt: "asc" }, { createdAt: "desc" }],
  });
  return rows.map((row) => toPublicChecklist(row, locale, today, timeZone));
}

export async function getChecklist(actor: TasksActor, id: string, locale: string) {
  if (!isUuid(id)) return null;
  await ensureChecklistDueTime();
  const { today, timeZone } = await hotelToday(actor);
  const row = await prisma.hotelChecklist.findFirst({ where: { id, ...visibleChecklistWhere(actor) }, include });
  return row ? toPublicChecklist(row, locale, today, timeZone) : null;
}

export async function createChecklist(actor: TasksActor, form: FormData, locale: string) {
  await ensureChecklistDueTime();
  const body = checklistBody(form);
  const parsed = await parsedBody(actor, body, locale);
  if ("error" in parsed) return parsed;
  const { itemSpecs, departmentIds, ...data } = parsed;
  const files = await collectAttachments(form, actor.hotel_tenant_id);
  const { today, timeZone } = await hotelToday(actor);
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.hotelChecklist.create({
      data: {
        hotelTenantId: actor.hotel_tenant_id,
        createdById: actor.id,
        origin: "ORIGINAL",
        ...data,
        departments: { create: departmentIds.map((departmentId) => ({ departmentId })) },
        items: { create: itemSpecs.map(itemCreateData) },
      },
      include,
    });
    await recordAuditLog(tx, { module: "tasks",
      hotelTenantId: actor.hotel_tenant_id,
      actorId: actor.id,
      action: "CREATE",
      entityType: created.kind === "TEMPLATE" ? "CHECKLIST_TEMPLATE" : "CHECKLIST",
      entityId: created.id,
      changes: { after: titlesOf(created) },
    });
    const incoming = [...files.copied, ...files.saved];
    if (incoming.length) await tx.hotelChecklistAttachment.createMany({ data: incoming.map((file) => ({ id: randomUUID(), checklistId: created.id, ...file })) });
    const notify = created.kind === "CHECKLIST" && created.status === "ACTIVE";
    if (notify) {
      await notifyChecklist(tx, {
        hotelTenantId: actor.hotel_tenant_id,
        skipId: actor.id,
        author: `${actor.firstName} ${actor.lastName}`.trim(),
        checklistId: created.id,
        event: "create",
        title: { en: created.title, de: created.titleDe, it: created.titleIt },
        ids: await recipientIds(tx, actor.hotel_tenant_id, created, actor.id),
      });
    }
    return tx.hotelChecklist.findFirstOrThrow({ where: { id: created.id }, include });
  });
  return { checklist: toPublicChecklist(row, locale, today, timeZone) };
}

export async function updateChecklist(actor: TasksActor, id: string, form: FormData, locale: string) {
  if (!isUuid(id)) return { error: "NOT_FOUND" as const };
  await ensureChecklistDueTime();
  const existing = await prisma.hotelChecklist.findFirst({ where: { id, hotelTenantId: actor.hotel_tenant_id, origin: "ORIGINAL", isDeleted: false }, include: { attachments: true } });
  if (!existing) return { error: "NOT_FOUND" as const };
  const body = checklistBody(form);
  const parsed = await parsedBody(actor, body, locale);
  if ("error" in parsed) return parsed;
  const { itemSpecs, departmentIds, ...data } = parsed;
  const files = await collectAttachments(form, actor.hotel_tenant_id, existing);
  const { today, timeZone } = await hotelToday(actor);
  const row = await prisma.$transaction(async (tx) => {
    await tx.hotelChecklistItem.deleteMany({ where: { checklistId: id } });
    const updated = await tx.hotelChecklist.update({
      where: { id },
      data: {
        ...data,
        departments: {
          deleteMany: {},
          create: departmentIds.map((departmentId) => ({ departmentId })),
        },
        items: { create: itemSpecs.map(itemCreateData) },
      },
      include,
    });
    if (files.removed.length) await tx.hotelChecklistAttachment.deleteMany({ where: { checklistId: id, id: { in: files.removed.map((file) => file.id) } } });
    const incoming = [...files.copied, ...files.saved];
    if (incoming.length) await tx.hotelChecklistAttachment.createMany({ data: incoming.map((file) => ({ id: randomUUID(), checklistId: id, ...file })) });
    await recordAuditLog(tx, { module: "tasks",
      hotelTenantId: actor.hotel_tenant_id,
      actorId: actor.id,
      action: "UPDATE",
      entityType: "CHECKLIST",
      entityId: id,
      changes: { before: titlesOf(existing), after: titlesOf(updated) },
    });
    return tx.hotelChecklist.findFirstOrThrow({ where: { id }, include });
  });
  for (const file of files.removed) await deleteAttachmentFile("checklists", file.storageKey);
  return { checklist: toPublicChecklist(row, locale, today, timeZone) };
}

export async function updateChecklistStatus(actor: TasksActor, id: string, status: string, locale: string) {
  if (!isUuid(id)) return { error: "NOT_FOUND" as const };
  const next: HotelChecklistStatus | null = status === "active" ? "ACTIVE" : status === "archived" ? "ARCHIVED" : status === "draft" ? "DRAFT" : null;
  if (!next) return { error: "INVALID" as const };
  const existing = await prisma.hotelChecklist.findFirst({ where: { id, hotelTenantId: actor.hotel_tenant_id, origin: "ORIGINAL", isDeleted: false } });
  if (!existing) return { error: "NOT_FOUND" as const };
  const { today, timeZone } = await hotelToday(actor);
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.hotelChecklist.update({ where: { id }, data: { status: next }, include });
    await recordAuditLog(tx, { module: "tasks",
      hotelTenantId: actor.hotel_tenant_id,
      actorId: actor.id,
      action: "STATUS_CHANGE",
      entityType: "CHECKLIST",
      entityId: id,
      changes: { before: { ...titlesOf(existing), status: existing.status }, after: { ...titlesOf(updated), status: next } },
    });
    return updated;
  });
  return { checklist: toPublicChecklist(row, locale, today, timeZone) };
}

async function collectItemAttachments(form: FormData | undefined, existing: { id: string; storageKey: string }[]) {
  if (!form) return { saved: [] as { fileName: string; storageKey: string; mimeType: string; byteSize: number }[], removed: [] as typeof existing };
  const keepIds = parseJsonList(form.get("keepAttachmentIds")).filter(isUuid);
  const kept = existing.filter((file) => keepIds.includes(file.id));
  const removed = existing.filter((file) => !keepIds.includes(file.id));
  const saved = await saveUploads(form.getAll("files").filter(isAttachmentUpload).slice(0, Math.max(0, MAX_CHECKLIST_FILES - kept.length)));
  return { saved, removed };
}

export async function updateChecklistItem(actor: TasksActor, id: string, itemId: string, input: {
  state?: unknown;
  comment?: unknown;
  recordedValue?: unknown;
  assigneeId?: unknown;
}, locale: string, form?: FormData) {
  if (!isUuid(id) || !isUuid(itemId)) return { error: "NOT_FOUND" as const };
  await ensureChecklistDueTime();
  const existing = await prisma.hotelChecklist.findFirst({ where: { id, ...visibleChecklistWhere(actor) }, include });
  if (!existing || existing.kind !== "CHECKLIST") return { error: "NOT_FOUND" as const };
  const item = existing.items.find((row) => row.id === itemId);
  if (!item) return { error: "NOT_FOUND" as const };
  if (existing.completedAt) {
    const files = await collectItemAttachments(form, item.attachments);
    await prisma.$transaction(async (tx) => {
      if (files.removed.length) await tx.hotelChecklistItemAttachment.deleteMany({ where: { itemId, id: { in: files.removed.map((file) => file.id) } } });
      if (files.saved.length) await tx.hotelChecklistItemAttachment.createMany({ data: files.saved.map((file) => ({ id: randomUUID(), itemId, ...file })) });
    });
    for (const file of files.removed) await deleteAttachmentFile("checklists", file.storageKey);
    return getChecklist(actor, id, locale).then((checklist) => checklist ? { checklist } : { error: "NOT_FOUND" as const });
  }

  const currentState = item.state === "DONE" ? "done" : item.state === "EXCEPTION" ? "exception" : "open";
  const state = input.state === undefined ? currentState : input.state;
  if (!isChecklistItemState(state)) return { error: "INVALID_STATE" as const };
  const comment = input.comment === undefined ? item.comment : String(input.comment).trim().slice(0, 2000);
  const recordedValue = input.recordedValue === undefined ? item.recordedValue : normalizeRecordedValue(input.recordedValue);
  if (recordedValue == null) return { error: "INVALID_VALUE" as const };
  const validationError = checklistItemError({ state, comment });
  if (validationError) return { error: validationError };

  let assigneeId = item.assigneeId;
  if (input.assigneeId !== undefined) {
    const requestedAssigneeId = String(input.assigneeId ?? "");
    assigneeId = requestedAssigneeId ? await validUserId(actor.hotel_tenant_id, requestedAssigneeId) : null;
    if (requestedAssigneeId && !assigneeId) return { error: "INVALID_ASSIGNEE" as const };
  }

  const next: HotelChecklistItemState = state === "done" ? "DONE" : state === "exception" ? "EXCEPTION" : "OPEN";
  const files = await collectItemAttachments(form, item.attachments);
  await prisma.$transaction(async (tx) => {
    await tx.hotelChecklistItem.update({
      where: { id: itemId },
      data: { state: next, comment, recordedValue, assigneeId },
    });
    if (files.removed.length) await tx.hotelChecklistItemAttachment.deleteMany({ where: { itemId, id: { in: files.removed.map((file) => file.id) } } });
    if (files.saved.length) await tx.hotelChecklistItemAttachment.createMany({ data: files.saved.map((file) => ({ id: randomUUID(), itemId, ...file })) });
    await recordAuditLog(tx, { module: "tasks",
      hotelTenantId: actor.hotel_tenant_id,
      actorId: actor.id,
      action: "UPDATE",
      entityType: "CHECKLIST",
      entityId: id,
      changes: {
        itemId,
        before: { state: item.state, comment: item.comment, recordedValue: item.recordedValue, assigneeId: item.assigneeId },
        after: { state: next, comment, recordedValue, assigneeId, attachmentsAdded: files.saved.length, attachmentsRemoved: files.removed.length },
      },
    });
  });
  for (const file of files.removed) await deleteAttachmentFile("checklists", file.storageKey);
  return getChecklist(actor, id, locale).then((checklist) => checklist ? { checklist } : { error: "NOT_FOUND" as const });
}

export async function reorderChecklistItems(actor: TasksActor, id: string, itemIds: unknown, locale: string) {
  if (!isUuid(id) || !actor.canManage) return { error: "NOT_FOUND" as const };
  await ensureChecklistDueTime();
  const existing = await prisma.hotelChecklist.findFirst({ where: { id, hotelTenantId: actor.hotel_tenant_id, isDeleted: false }, include });
  if (!existing || existing.completedAt) return { error: "NOT_FOUND" as const };
  const known = new Set(existing.items.map((item) => item.id));
  const requested = Array.isArray(itemIds) ? itemIds.map((item) => String(item)) : [];
  const ordered = requested.filter((itemId, index) => isUuid(itemId) && known.has(itemId) && requested.indexOf(itemId) === index);
  for (const item of existing.items) if (!ordered.includes(item.id)) ordered.push(item.id);
  await prisma.$transaction(async (tx) => {
    for (const [index, itemId] of ordered.entries()) {
      await tx.hotelChecklistItem.update({ where: { id: itemId }, data: { sortOrder: index } });
    }
    await recordAuditLog(tx, { module: "tasks",
      hotelTenantId: actor.hotel_tenant_id,
      actorId: actor.id,
      action: "UPDATE",
      entityType: "CHECKLIST",
      entityId: id,
      changes: { itemOrder: ordered },
    });
  });
  return getChecklist(actor, id, locale).then((checklist) => checklist ? { checklist } : { error: "NOT_FOUND" as const });
}

export async function completeChecklist(actor: TasksActor, id: string, comment: string, locale: string) {
  if (!isUuid(id)) return { error: "NOT_FOUND" as const };
  const existing = await prisma.hotelChecklist.findFirst({ where: { id, ...visibleChecklistWhere(actor) }, include });
  if (!existing || existing.kind !== "CHECKLIST") return { error: "NOT_FOUND" as const };
  if (existing.completedAt) {
    const clock = await hotelToday(actor);
    return { checklist: toPublicChecklist(existing, locale, clock.today, clock.timeZone) };
  }
  const completionError = checklistCompletionError(existing.items.map((item) => ({
    state: item.state === "DONE" ? "done" : item.state === "EXCEPTION" ? "exception" : "open",
    comment: item.comment,
  })));
  if (completionError) return { error: completionError };
  const { today, timeZone } = await hotelToday(actor);
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.hotelChecklist.update({
      where: { id },
      data: { completedAt: new Date(), completedById: actor.id },
      include,
    });
    await tx.hotelChecklistCompletion.create({
      data: { checklistId: id, authorId: actor.id, comment: comment.trim().slice(0, 2000) },
    });
    await recordAuditLog(tx, { module: "tasks",
      hotelTenantId: actor.hotel_tenant_id,
      actorId: actor.id,
      action: "STATUS_CHANGE",
      entityType: "CHECKLIST",
      entityId: id,
      changes: { before: { ...titlesOf(existing), status: "OPEN" }, after: { ...titlesOf(updated), status: "DONE" } },
    });
    const roleIds = await tx.user.findMany({
      where: { hotelTenantId: actor.hotel_tenant_id, isActive: true, isDeleted: false },
      select: { id: true, role: true },
    });
    const permissions = await tx.roleModulePermission.findMany({
      where: { hotelTenantId: actor.hotel_tenant_id, moduleKey: "tasks" },
      select: { role: true, canView: true },
    });
    const override = new Map(permissions.map((item) => [item.role, item.canView]));
    const ids = roleIds.filter((user) => {
      if (user.id === actor.id) return false;
      if (user.role === "ADMIN") return true;
      if (override.has(user.role)) return Boolean(override.get(user.role));
      return user.role === "EMPLOYEE" || user.role === "TEAM_LEAD" || user.role === "MANAGEMENT";
    }).map((user) => user.id);
    await notifyChecklist(tx, {
      hotelTenantId: actor.hotel_tenant_id,
      author: `${actor.firstName} ${actor.lastName}`.trim(),
      checklistId: id,
      event: "done",
      title: { en: updated.title, de: updated.titleDe, it: updated.titleIt },
      ids,
    });
    return tx.hotelChecklist.findFirstOrThrow({ where: { id }, include });
  });
  return { checklist: toPublicChecklist(row, locale, today, timeZone) };
}

export async function removeChecklist(actor: TasksActor, id: string) {
  if (!actor.canManage || !isUuid(id)) return { error: "FORBIDDEN" as const };
  const existing = await prisma.hotelChecklist.findFirst({
    where: { id, hotelTenantId: actor.hotel_tenant_id, kind: "CHECKLIST", isDeleted: false },
    select: { id: true, title: true, titleDe: true, titleIt: true },
  });
  if (!existing) return { error: "NOT_FOUND" as const };
  await prisma.$transaction(async (tx) => {
    await tx.hotelChecklist.update({ where: { id }, data: { isDeleted: true, deletedAt: new Date() } });
    await recordAuditLog(tx, { module: "tasks",
      hotelTenantId: actor.hotel_tenant_id,
      actorId: actor.id,
      action: "DELETE",
      entityType: "CHECKLIST",
      entityId: id,
      changes: { before: { en: existing.title, de: existing.titleDe, it: existing.titleIt } },
    });
  });
  return { ok: true as const };
}
