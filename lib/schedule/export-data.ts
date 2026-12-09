import "server-only";

import { pickLocalized } from "../recruiting/job-fields";
import { getScheduleMessages } from "../i18n/schedule-messages";
import { prisma } from "../prisma";
import { scheduleEditor } from "./access";
import { buildScheduleCsv, buildScheduleExcelHtml, buildSchedulePrintHtml, payrollExportEntries, totalsByEmployee, type CsvLabels } from "./export";
import { fromDbCategory, fromDbDuration } from "./leave-fields";
import { listShiftsInRange } from "./shifts";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function csvLabels(locale: "en" | "de" | "it"): CsvLabels {
  const t = getScheduleMessages(locale);
  return {
    headers: [t.exportColDate, t.exportColEmployee, t.exportColDepartment, t.exportColType, t.exportColStart, t.exportColEnd, t.exportColBreak, t.exportColHours, t.exportColDuration, t.exportColNote],
    types: { shift: t.exportTypeShift, off: t.exportTypeOff, holiday: t.exportTypeHoliday, sick: t.exportTypeSick },
    durationFull: t.durationFull,
    durationPartial: t.durationPartial,
    total: t.exportTotal,
  };
}

export async function buildScheduleExport(input: {
  from: string;
  to: string;
  department: string;
  userId: string;
  locale: string;
}) {
  const actor = await scheduleEditor();
  if (!actor) return { error: "FORBIDDEN" as const };
  const from = DATE.test(input.from) ? input.from : "";
  const to = DATE.test(input.to) ? input.to : "";
  if (!from || !to) return { error: "DATES" as const };
  if (to < from) return { error: "RANGE" as const };
  const span = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
  if (span > 93) return { error: "RANGE" as const };
  const locale = input.locale === "de" || input.locale === "it" ? input.locale : "en";
  const fromDate = new Date(`${from}T00:00:00.000Z`);
  const toDate = new Date(`${to}T00:00:00.000Z`);
  const [users, shifts, approvedAbsences] = await Promise.all([
    prisma.user.findMany({
      where: { hotelTenantId: actor.hotel_tenant_id, isDeleted: false, isActive: true, isEmployee: true },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
      select: {
        id: true,
        firstName: true,
        lastName: true,
        departmentId: true,
        department: { select: { nameEn: true, nameDe: true, nameIt: true, isDeleted: true } },
        departmentMemberships: {
          where: { department: { isDeleted: false, isActive: true } },
          select: { departmentId: true, department: { select: { nameEn: true, nameDe: true, nameIt: true } } },
        },
      },
    }),
    listShiftsInRange(actor, from, to, locale),
    prisma.hotelLeaveRequest.findMany({
      where: {
        hotelTenantId: actor.hotel_tenant_id,
        status: "APPROVED",
        category: { not: "SWAP" },
        startDate: { lte: toDate },
        endDate: { gte: fromDate },
      },
      select: {
        userId: true,
        startDate: true,
        endDate: true,
        category: true,
        duration: true,
        startTime: true,
        endTime: true,
        note: true,
        noteDe: true,
        noteIt: true,
        status: true,
      },
    }),
  ]);
  const people = users.map((row) => {
    const memberships = row.departmentMemberships.length
      ? row.departmentMemberships
      : row.department && !row.department.isDeleted && row.departmentId
        ? [{ departmentId: row.departmentId, department: row.department }]
        : [];
    const ids = memberships.map((item) => item.departmentId);
    return {
      id: row.id,
      name: `${row.firstName} ${row.lastName}`.trim(),
      departmentId: ids[0] ?? "",
      departmentIds: ids,
      departmentName: memberships.map((item) => pickLocalized(item.department.nameEn, item.department.nameDe, item.department.nameIt, locale)).filter(Boolean).join("/"),
    };
  }).filter((person) => {
    if (input.userId && person.id !== input.userId) return false;
    if (input.department === "none") return person.departmentIds.length === 0;
    if (input.department && input.department !== "all") return person.departmentIds.includes(input.department);
    return true;
  });
  const allowed = new Set(people.map((person) => person.id));
  const entries = payrollExportEntries(
    people,
    shifts.filter((row) => allowed.has(row.userId)),
    approvedAbsences.filter((row) => allowed.has(row.userId)).map((row) => ({
      userId: row.userId,
      start: row.startDate.toISOString().slice(0, 10),
      end: row.endDate.toISOString().slice(0, 10),
      category: fromDbCategory(row.category),
      duration: fromDbDuration(row.duration),
      startTime: row.startTime,
      endTime: row.endTime,
      note: pickLocalized(row.note, row.noteDe, row.noteIt, locale),
      status: "approved" as const,
    })),
    from,
    to,
  );
  const labels = csvLabels(locale);
  const totals = totalsByEmployee(entries);
  return {
    locale,
    entries,
    totals,
    csv: buildScheduleCsv(entries, totals, labels, locale),
    xls: buildScheduleExcelHtml(entries, totals, labels, locale),
    printHtml: buildSchedulePrintHtml(entries, { title: getScheduleMessages(locale).exportTitle, week: getScheduleMessages(locale).exportWeek, absent: getScheduleMessages(locale).exportAbsent }, locale, from, to),
  };
}
