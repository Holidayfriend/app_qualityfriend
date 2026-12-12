import { recordAuditLog } from "../../../../lib/audit/audit-service";
import { categoryAuditSnapshot } from "../../../../lib/housekeeping/settings-audit";
import { housekeepingAccess } from "../../../../lib/housekeeping/access";
import { getSessionUserId } from "../../../../lib/auth/session";
import { PSEUDO_ROOM_NUMBERS } from "../../../../lib/housekeeping/pseudo-rooms";
import { prisma } from "../../../../lib/prisma";

type Locale = "en" | "de" | "it";
type Frequency = "DAILY" | "EVERY_SECOND_DAY" | "WEEKLY" | "ON_REQUEST";
const frequencies = new Set<Frequency>(["DAILY", "EVERY_SECOND_DAY", "WEEKLY", "ON_REQUEST"]);

async function actor() {
  const id = await getSessionUserId();
  if (!id) return null;
  const user = await prisma.user.findFirst({ where: { id, isActive: true, isDeleted: false }, select: { id: true, hotelTenantId: true, role: true } });
  if (!user) return null;
  return (await housekeepingAccess({ id: user.id, hotel_tenant_id: user.hotelTenantId, role: user.role })).admin ? user : null;
}

function locale(value: unknown): Locale { return value === "de" || value === "it" ? value : "en"; }
function validMinutes(value: unknown) { return value === null || typeof value === "number" && Number.isInteger(value) && value >= 0; }
function money(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(String(value).trim().replace(",", "."));
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 99_999_999.99) return undefined;
  return Math.round(parsed * 100) / 100;
}
function weekdays(value: unknown) { return Array.isArray(value) && value.every((day) => Number.isInteger(day) && day >= 1 && day <= 7) && new Set(value).size === value.length ? value as number[] : null; }

export async function GET(request: Request) {
  const user = await actor();
  if (!user) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
  const activeLocale = locale(new URL(request.url).searchParams.get("locale"));
  const categories = await prisma.roomCategory.findMany({ where: { hotelTenantId: user.hotelTenantId, isActive: true, archivedAt: null, NOT: { OR: [{ nameEn: { equals: "Angebot", mode: "insensitive" } }, { nameDe: { equals: "Angebot", mode: "insensitive" } }, { nameIt: { equals: "Angebot", mode: "insensitive" } }] } }, orderBy: { nameEn: "asc" }, select: { id: true, nameEn: true, nameDe: true, nameIt: true, expressMinutes: true, normalMinutes: true, departureMinutes: true, finalMinutes: true, _count: { select: { roomRecords: { where: { number: { notIn: [...PSEUDO_ROOM_NUMBERS] } } } } } } });
  const name = (category: typeof categories[number]) => activeLocale === "de" ? category.nameDe || category.nameEn : activeLocale === "it" ? category.nameIt || category.nameEn : category.nameEn;
  return Response.json({ categories: categories.map((category) => ({ id: category.id, name: name(category), express: category.expressMinutes, normal: category.normalMinutes, departure: category.departureMinutes, final: category.finalMinutes, canDelete: category._count.roomRecords === 0 })) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const user = await actor();
  if (!user) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const activeLocale = locale(body?.locale);
  const expressMinutes = body?.expressMinutes, normalMinutes = body?.normalMinutes, departureMinutes = body?.departureMinutes, finalMinutes = body?.finalMinutes, currentAdr = money(body?.currentAdr);
  const cleaningFrequency = body?.cleaningFrequency, linenFrequency = body?.linenFrequency, selectedCleaningWeekdays = weekdays(body?.cleaningWeekdays), selectedLinenWeekdays = weekdays(body?.linenWeekdays);
  if (!name || name.length > 180 || currentAdr === undefined || ![expressMinutes, normalMinutes, departureMinutes, finalMinutes].every(validMinutes) || !frequencies.has(cleaningFrequency as Frequency) || !frequencies.has(linenFrequency as Frequency) || selectedCleaningWeekdays === null || selectedLinenWeekdays === null || cleaningFrequency === "ON_REQUEST" && selectedCleaningWeekdays.length === 0 || linenFrequency === "ON_REQUEST" && selectedLinenWeekdays.length === 0) return Response.json({ error: "INVALID_FIELDS" }, { status: 400 });
  const cleaningWeekdays = cleaningFrequency === "ON_REQUEST" ? [...selectedCleaningWeekdays].sort((a, b) => a - b) : [];
  const linenWeekdays = linenFrequency === "ON_REQUEST" ? [...selectedLinenWeekdays].sort((a, b) => a - b) : [];
  const category = await prisma.$transaction(async tx => {
    const created = await tx.roomCategory.create({ data: { hotelTenantId: user.hotelTenantId, nameEn: name, nameDe: activeLocale === "de" ? name : null, nameIt: activeLocale === "it" ? name : null, expressMinutes: expressMinutes as number | null, normalMinutes: normalMinutes as number | null, departureMinutes: departureMinutes as number | null, finalMinutes: finalMinutes as number | null, currentAdr, cleaningFrequency: cleaningFrequency as Frequency, cleaningWeekdays, linenFrequency: linenFrequency as Frequency, linenWeekdays } });
    await recordAuditLog(tx, { module: "housekeeping", hotelTenantId: user.hotelTenantId, actorId: user.id, action: "CREATE", entityType: "ROOM_CATEGORY", entityId: created.id, changes: { after: categoryAuditSnapshot(created) } });
    return created;
  });
  return Response.json({ id: category.id }, { status: 201 });
}
