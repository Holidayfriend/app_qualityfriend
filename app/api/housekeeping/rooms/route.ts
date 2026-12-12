import { totalChildren } from "../../../../lib/housekeeping/guest-counts";
import { recordAuditLog } from "../../../../lib/audit/audit-service";
import { roomAuditSnapshot } from "../../../../lib/housekeeping/settings-audit";
import { hotelTimeZone } from "../../../../lib/hotel/clock";
import { housekeepingAccess } from "../../../../lib/housekeeping/access";
import { activeHousekeeperIds } from "../../../../lib/housekeeping/active-housekeepers";
import { coverageGaps, loadAwayUserIds } from "../../../../lib/housekeeping/away-staff";
import { getSessionUserId } from "../../../../lib/auth/session";
import { prisma } from "../../../../lib/prisma";
import { expectedCleaningFlags, hotelLocalDate, workDateOrToday } from "../../../../lib/housekeeping/daily-plan";
import { isPseudoRoomNumber, PSEUDO_ROOM_NUMBERS } from "../../../../lib/housekeeping/pseudo-rooms";

type Locale = "en" | "de" | "it";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function locale(value: string | null): Locale { return value === "de" || value === "it" ? value : "en"; }
function translatedName(item: { nameEn: string | null; nameDe: string | null; nameIt: string | null }, activeLocale: Locale) {
  return activeLocale === "de" ? item.nameDe || item.nameEn : activeLocale === "it" ? item.nameIt || item.nameEn : item.nameEn;
}
function localDate(timeZone: string) {
  return hotelLocalDate(timeZone);
}
function utcDate(value: string) { return new Date(`${value}T00:00:00.000Z`); }
function strings(value: unknown) { return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []; }
function dateOnly(value: Date) { return value.toISOString().slice(0, 10); }
async function housekeepingUsers(hotelTenantId: string) {
  const users = await prisma.user.findMany({ where: { hotelTenantId, isActive: true, isDeleted: false }, orderBy: [{ firstName: "asc" }, { lastName: "asc" }], select: { id: true, firstName: true, lastName: true, role: true } });
  const access = await Promise.all(users.map(async (employee) => ({ employee, allowed: employee.role !== "ADMIN" && (await housekeepingAccess({ id: employee.id, hotel_tenant_id: hotelTenantId, role: employee.role })).housekeeper })));
  return access.filter((entry) => entry.allowed).map(({ employee }) => ({ id: employee.id, name: `${employee.firstName} ${employee.lastName}`.trim() }));
}
function birthdayDuringStay(dateOfBirth: Date | null, arrival: Date, departure: Date) {
  if (!dateOfBirth) return false;
  for (let year = arrival.getUTCFullYear(); year <= departure.getUTCFullYear(); year++) {
    const birthday = new Date(Date.UTC(year, dateOfBirth.getUTCMonth(), dateOfBirth.getUTCDate()));
    if (birthday >= arrival && birthday <= departure) return true;
  }
  return false;
}

export async function GET(request: Request) {
  const id = await getSessionUserId();
  if (!id) return Response.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const user = await prisma.user.findFirst({ where: { id, isActive: true, isDeleted: false }, select: { id: true, hotelTenantId: true, role: true, hotelTenant: { select: { timeZone: true } } } });
  if (!user) return Response.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const access = await housekeepingAccess({ id: user.id, hotel_tenant_id: user.hotelTenantId, role: user.role });
  const params = new URL(request.url).searchParams;
  const boardRequest = params.get("summary") === "1" || params.get("board") === "1" || Boolean(params.get("detailId")?.trim());
  if (!(boardRequest ? access.board : access.admin)) return Response.json({ error: "FORBIDDEN" }, { status: 403 });

  if (new URL(request.url).searchParams.get("summary") === "1") {
    const floorWhere = { hotelTenantId: user.hotelTenantId, isActive: true, archivedAt: null };
    const [totalRooms, totalFloors] = await Promise.all([
      prisma.room.count({ where: { ...floorWhere, floorId: { not: null }, number: { notIn: [...PSEUDO_ROOM_NUMBERS] } } }),
      prisma.floor.count({ where: floorWhere }),
    ]);
    return Response.json({ totalRooms, totalFloors }, { headers: { "Cache-Control": "no-store" } });
  }

  const activeLocale = locale(new URL(request.url).searchParams.get("locale"));
  const detailId = new URL(request.url).searchParams.get("detailId")?.trim();
  if (detailId) {
    if (!uuid.test(detailId)) return Response.json({ error: "INVALID_ROOM_ID" }, { status: 400 });
    const configuredZone = hotelTimeZone(user.hotelTenant.timeZone);
    let date: string;
    try { date = localDate(configuredZone); } catch { return Response.json({ error: "INVALID_HOTEL_TIME_ZONE" }, { status: 500 }); }
    const day = utcDate(date);
    const room = await prisma.room.findFirst({
      where: { hotelTenantId: user.hotelTenantId, id: detailId, isActive: true, archivedAt: null, number: { notIn: [...PSEUDO_ROOM_NUMBERS] } },
      select: {
        id: true, number: true, nameEn: true, nameDe: true, nameIt: true,
        category: { select: { nameEn: true, nameDe: true, nameIt: true } },
        floor: { select: { code: true, nameEn: true, nameDe: true, nameIt: true } },
        checklistTemplate: true,
        roomOperationalStateRecords: { take: 1, select: { cleanliness: true, breakfastInRoom: true, doNotDisturb: true, noService: true, isExpress: true, isUrgent: true, guestCleaningPreference: true, lastCleanedAt: true, lastInspectedAt: true } },
        reservationRoomStayRecords: {
          where: { arrivalDate: { lte: day }, departureDate: { gte: day }, reservation: { sourcePresent: true, status: { notIn: ["CANCELLED", "NO_SHOW"] } } },
          orderBy: { arrivalDate: "asc" },
          select: { arrivalDate: true, departureDate: true, sourceStatus: true, adultCount: true, childCount: true, childK1Count: true, childK2Count: true, childK3Count: true, serviceRemarks: true, sourceFromRoomNumber: true, sourceToRoomNumber: true,
            reservation: { select: { bookingGroup: true, offer: true, board: true } },
            reservationGuestRecords: { orderBy: { name: "asc" }, select: { name: true, dateOfBirth: true, language: true, vip: true, previousStayCount: true } },
          },
        },
      },
    });
    if (!room) return Response.json({ error: "NOT_FOUND" }, { status: 404 });
    const stay = room.reservationRoomStayRecords[room.reservationRoomStayRecords.length - 1];
    const departureStay = stay?.arrivalDate.getTime() === day.getTime()
      ? room.reservationRoomStayRecords.find(candidate => candidate !== stay && candidate.departureDate.getTime() === day.getTime())
      : undefined;
    const serializeStay = (stay: (typeof room.reservationRoomStayRecords)[number]) => ({
        arrival: dateOnly(stay.arrivalDate), departure: dateOnly(stay.departureDate), days: Math.round((stay.departureDate.getTime() - stay.arrivalDate.getTime()) / 86400000),
        sourceStatus: stay.sourceStatus, adults: stay.adultCount, children: totalChildren(stay.childCount, stay.childK1Count, stay.childK2Count, stay.childK3Count), childK1: stay.childK1Count, childK2: stay.childK2Count, childK3: stay.childK3Count,
        bookingGroup: stay.reservation.bookingGroup, offer: stay.reservation.offer, board: stay.reservation.board, note: stay.serviceRemarks,
        fromRoom: stay.sourceFromRoomNumber, toRoom: stay.sourceToRoomNumber,
        guests: stay.reservationGuestRecords.map((guest) => ({ name: guest.name, dateOfBirth: guest.dateOfBirth ? dateOnly(guest.dateOfBirth) : null, language: guest.language, vip: guest.vip, previousStays: guest.previousStayCount })),
        birthdays: stay.reservationGuestRecords.filter((guest) => birthdayDuringStay(guest.dateOfBirth, stay.arrivalDate, stay.departureDate)).map((guest) => ({ name: guest.name, dateOfBirth: dateOnly(guest.dateOfBirth!) })),

    });
    const checklist = room.checklistTemplate;
    const roomChecks = activeLocale === "de" ? strings(checklist?.roomChecksDe) : activeLocale === "it" ? strings(checklist?.roomChecksIt) : strings(checklist?.roomChecksEn);
    const arrivalChecks = activeLocale === "de" ? strings(checklist?.arrivalChecksDe) : activeLocale === "it" ? strings(checklist?.arrivalChecksIt) : strings(checklist?.arrivalChecksEn);
    const state = room.roomOperationalStateRecords[0];
    const status = ({ UNKNOWN: "unassigned", DIRTY: "dirty", CLEANING: "cleaning", CLEAN: "clean", INSPECTED: "inspected" } as const)[state?.cleanliness ?? "UNKNOWN"];
    const [cleaners, assignment, completedChecks, housekeepers, away] = await Promise.all([
      access.admin ? housekeepingUsers(user.hotelTenantId) : Promise.resolve([]),
      prisma.housekeepingRoomAssignment.findFirst({
        where: { hotelTenantId: user.hotelTenantId, roomId: room.id, workDate: day },
        select: { assignedToId: true, assignedTo: { select: { firstName: true, lastName: true } } },
      }),
      prisma.$queryRaw<Array<{ checklist_type: "ROOM" | "ARRIVAL"; check_index: number }>>`SELECT checklist_type,check_index FROM housekeeping_checklist_completions WHERE hotel_tenant_id=${user.hotelTenantId}::uuid AND room_id=${room.id}::uuid AND work_date=${date}::date`,
      activeHousekeeperIds(prisma, user.hotelTenantId),
      loadAwayUserIds(prisma, user.hotelTenantId, date),
    ]);
    const assignedCleaner = assignment?.assignedToId && housekeepers.has(assignment.assignedToId) && !away.has(assignment.assignedToId) ? assignment : null;
    const completed = new Set(completedChecks.map((check) => `${check.checklist_type}:${check.check_index}`));
    return Response.json({ room: {
      id: room.id, number: room.number, name: translatedName(room, activeLocale),
      category: room.category ? translatedName(room.category, activeLocale) : null,
      floor: room.floor ? translatedName(room.floor, activeLocale) || room.floor.code : null,
      status, breakfastInRoom: state?.breakfastInRoom ?? false, doNotDisturb: state?.doNotDisturb ?? false, noService: state?.noService ?? false, isExpress: state?.isExpress ?? false, isUrgent: state?.isUrgent ?? false, guestCleaningPreference: state?.guestCleaningPreference ?? "DAILY",
      lastCleanedAt: state?.lastCleanedAt ?? null, lastInspectedAt: state?.lastInspectedAt ?? null,
      isArrivalToday: stay?.arrivalDate.getTime() === day.getTime(),
      canAdmin: access.admin,
      roomChecks: roomChecks.map((label, index) => ({ index, label, checked: completed.has(`ROOM:${index}`) })),
      arrivalChecks: arrivalChecks.map((label, index) => ({ index, label, checked: completed.has(`ARRIVAL:${index}`) })), cleaners,
      assignedCleanerId: assignedCleaner?.assignedToId ?? null,
      assignedCleanerName: assignedCleaner?.assignedTo ? `${assignedCleaner.assignedTo.firstName} ${assignedCleaner.assignedTo.lastName}`.trim() : null,
      reservation: stay ? serializeStay(stay) : null,
      departureReservation: departureStay ? serializeStay(departureStay) : null,

    } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (new URL(request.url).searchParams.get("board") === "1") {
    const configuredZone = hotelTimeZone(user.hotelTenant.timeZone);
    let today: string;
    try { today = localDate(configuredZone); } catch { return Response.json({ error: "INVALID_HOTEL_TIME_ZONE" }, { status: 500 }); }
    const date = workDateOrToday(new URL(request.url).searchParams.get("date"), today);
    const isToday = date === today;
    const day = utcDate(date);
    const [floors, housekeepers, away, permanents] = await Promise.all([
      prisma.floor.findMany({
      where: { hotelTenantId: user.hotelTenantId, isActive: true, archivedAt: null },
      orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
      select: { id: true, code: true, nameEn: true, nameDe: true, nameIt: true, roomRecords: {
        where: { isActive: true, archivedAt: null, number: { notIn: [...PSEUDO_ROOM_NUMBERS] }, OR: [
          { reservationRoomStayRecords: { some: {
            arrivalDate: { lte: day }, departureDate: { gte: day },
            reservation: { sourcePresent: true, status: { notIn: ["CANCELLED", "NO_SHOW"] } },
          } } },
          { housekeepingScheduleAssignmentRecords: { some: { workDate: day, carriedOver: true } } },
        ] }, orderBy: { number: "asc" }, select: {
          id: true, number: true,
          roomOperationalStateRecords: { take: 1, select: { cleanliness: true, breakfastInRoom: true, doNotDisturb: true, noService: true, isExpress: true, isUrgent: true, linenChange: true, guestCleaningPreference: true } },
          category: { select: { normalMinutes: true, expressMinutes: true, departureMinutes: true, cleaningFrequency: true, cleaningWeekdays: true, linenFrequency: true, linenWeekdays: true } },
          housekeepingScheduleAssignmentRecords: { where: { workDate: day }, take: 1, select: { cleaningType: true, carriedOver: true, assignedToId: true, completedAt: true, assignedTo: { select: { firstName: true, lastName: true } } } },
          reservationRoomStayRecords: { where: {
            arrivalDate: { lte: day }, departureDate: { gte: day },
            reservation: { sourcePresent: true, status: { notIn: ["CANCELLED", "NO_SHOW"] } },
          }, orderBy: { arrivalDate: "asc" }, select: { arrivalDate: true, departureDate: true, sourceStatus: true, serviceRemarks: true,
            sourceFromRoomNumber: true, sourceToRoomNumber: true,
            reservationGuestRecords: { orderBy: { name: "asc" }, select: { name: true } },
          },
          },
        },
      } },
    }),
      activeHousekeeperIds(prisma, user.hotelTenantId),
      loadAwayUserIds(prisma, user.hotelTenantId, date),
      prisma.housekeepingPermanentRoomAssignment.findMany({
        where: { hotelTenantId: user.hotelTenantId },
        select: { roomId: true, assignedToId: true, assignedTo: { select: { firstName: true, lastName: true } } },
      }),
    ]);
    const permanentByRoom = new Map(permanents.map((row) => [row.roomId, row]));
    const nameById = new Map(permanents.map((row) => [row.assignedToId, `${row.assignedTo.firstName} ${row.assignedTo.lastName}`.trim()]));
    const openRooms = floors.flatMap((floor) => floor.roomRecords.map((room) => {
      const assignment = room.housekeepingScheduleAssignmentRecords[0];
      return {
        number: room.number,
        permanentUserId: permanentByRoom.get(room.id)?.assignedToId ?? null,
        assignedToId: assignment?.assignedToId ?? null,
        completed: Boolean(assignment?.completedAt),
      };
    }));
    const coverage = coverageGaps(openRooms, away).flatMap((gap) => {
      const name = nameById.get(gap.userId);
      return name ? [{ id: gap.userId, name, rooms: gap.rooms }] : [];
    }).sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
    return Response.json({ date, today, timeZone: configuredZone, coverageGaps: isToday ? coverage : [], floors: floors.map((floor) => ({
      id: floor.id, code: floor.code, name: translatedName(floor, activeLocale) || floor.code,
      rooms: floor.roomRecords.map((room) => {
        const stays = room.reservationRoomStayRecords;
        const primaryStay = stays[stays.length - 1];
        const arrivalStay = stays.findLast((stay) => stay.arrivalDate.getTime() === day.getTime());
        const departureStay = stays.find((stay) => stay.departureDate.getTime() === day.getTime());
        const state = room.roomOperationalStateRecords[0];
        const assignment = room.housekeepingScheduleAssignmentRecords[0];
        const activeAssignee = assignment?.assignedToId && housekeepers.has(assignment.assignedToId) && !away.has(assignment.assignedToId) ? assignment.assignedTo : null;
        const expected = expectedFlagsForStay(room, departureStay ?? primaryStay, date);
        const liveStatus = state?.noService ? "noCleaningDesired" as const : ({ UNKNOWN: "unassigned", DIRTY: "dirty", CLEANING: "cleaning", CLEAN: "clean", INSPECTED: "inspected" } as const)[state?.cleanliness ?? "UNKNOWN"];
        const status = isToday ? liveStatus : assignment?.completedAt ? "clean" as const : assignment?.carriedOver || !(expected.noService || expected.type === "NONE") ? "dirty" as const : "noCleaningDesired" as const;
        const inHouse = stays.some((stay) => stay.arrivalDate.getTime() < day.getTime() && stay.departureDate.getTime() >= day.getTime());
        const carriedOver = Boolean(assignment?.carriedOver) && status !== "clean" && status !== "inspected" && !inHouse;
        if (stays.length === 0 && !carriedOver) return null;
        const isExpress = isToday ? Boolean(state?.isExpress) || assignment?.cleaningType === "EXPRESS" : expected.isExpress;
        const isUrgent = isToday ? Boolean(state?.isUrgent) : false;
        return { id: room.id, number: room.number, status, isExpress, isUrgent,
          assignedUserName: activeAssignee ? `${activeAssignee.firstName} ${activeAssignee.lastName}`.trim() || null : null,
          linenChange: isToday ? Boolean(state?.linenChange) : expected.linenChange,
          breakfastInRoom: isToday ? state?.breakfastInRoom ?? false : false,
          doNotDisturb: isToday ? state?.doNotDisturb ?? false : false,
          noService: isToday ? state?.noService ?? false : expected.noService,
          arrival: stays.some((stay) => stay.arrivalDate.getTime() === day.getTime()),
          departure: stays.some((stay) => stay.departureDate.getTime() === day.getTime()),
          checkedIn: stays.some((stay) => stay.sourceStatus === "occupied"),
          checkedOut: stays.some((stay) => stay.sourceStatus === "departed"),
          fromRooms: [...new Set(stays.filter((stay) => stay.arrivalDate.getTime() === day.getTime()).map((stay) => stay.sourceFromRoomNumber).filter((value): value is string => Boolean(value)))],
          toRooms: [...new Set(stays.filter((stay) => stay.departureDate.getTime() === day.getTime()).map((stay) => stay.sourceToRoomNumber).filter((value): value is string => Boolean(value)))],
          hasReservationNote: Boolean(primaryStay?.serviceRemarks?.trim()),
          arrivalGuestNames: arrivalStay?.reservationGuestRecords.map((guest) => guest.name) ?? [],
          departureGuestNames: departureStay?.reservationGuestRecords.map((guest) => guest.name) ?? [],
          carriedOver,
        };
      }).filter((room): room is NonNullable<typeof room> => room !== null).sort((a, b) => (a.carriedOver && a.arrival ? 0 : 1) - (b.carriedOver && b.arrival ? 0 : 1) || a.number.localeCompare(b.number, undefined, { numeric: true })),
    })) }, { headers: { "Cache-Control": "no-store" } });
  }
  if (new URL(request.url).searchParams.get("form") === "1") {
    const [categories, floors] = await Promise.all([
      prisma.roomCategory.findMany({ where: { hotelTenantId: user.hotelTenantId, isActive: true, archivedAt: null }, orderBy: { nameEn: "asc" }, select: { id: true, nameEn: true, nameDe: true, nameIt: true } }),
      prisma.floor.findMany({ where: { hotelTenantId: user.hotelTenantId, isActive: true, archivedAt: null }, orderBy: [{ sortOrder: "asc" }, { code: "asc" }], select: { id: true, code: true, nameEn: true, nameDe: true, nameIt: true } }),
    ]);
    return Response.json({ categories: categories.map((category) => ({ id: category.id, name: translatedName(category, activeLocale) })), floors: floors.map((floor) => ({ id: floor.id, name: translatedName(floor, activeLocale) || floor.code })) }, { headers: { "Cache-Control": "no-store" } });
  }
  const rooms = await prisma.room.findMany({
    where: { hotelTenantId: user.hotelTenantId, isActive: true, archivedAt: null, number: { notIn: [...PSEUDO_ROOM_NUMBERS] } },
    orderBy: { number: "asc" },
    select: {
      id: true,
      number: true,
      nameEn: true,
      nameDe: true,
      nameIt: true,
      category: { select: { nameEn: true, nameDe: true, nameIt: true } },
      floor: { select: { code: true, nameEn: true, nameDe: true, nameIt: true } },
    },
  });

  return Response.json({
    rooms: rooms.map((room) => ({
      id: room.id,
      number: room.number,
      name: translatedName(room, activeLocale),
      category: room.category ? translatedName(room.category, activeLocale) : null,
      floor: room.floor ? translatedName(room.floor, activeLocale) || room.floor.code : null,
    })),
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const id = await getSessionUserId();
  if (!id) return Response.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const user = await prisma.user.findFirst({ where: { id, isActive: true, isDeleted: false }, select: { id: true, hotelTenantId: true, role: true } });
  if (!user) return Response.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  if (!(await housekeepingAccess({ id: user.id, hotel_tenant_id: user.hotelTenantId, role: user.role })).admin) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
  const input = await roomInput(request);
  if ("error" in input) return Response.json(input, { status: 400 });
  const duplicate = await prisma.room.findFirst({ where: { hotelTenantId: user.hotelTenantId, number: input.number }, select: { id: true } });
  if (duplicate) return Response.json({ error: "ROOM_NUMBER_EXISTS" }, { status: 409 });
  const room = await prisma.$transaction(async tx => {
    const created = await tx.room.create({ data: { hotelTenantId: user.hotelTenantId, ...input.room, checklistTemplate: { create: { hotelTenantId: user.hotelTenantId, ...input.checklist } } }, include: { checklistTemplate: true } });
    await recordAuditLog(tx, { module: "housekeeping", hotelTenantId: user.hotelTenantId, actorId: user.id, action: "CREATE", entityType: "ROOM", entityId: created.id, changes: { after: roomAuditSnapshot(created, created.checklistTemplate) } });
    return created;
  });
  return Response.json({ id: room.id }, { status: 201 });
}

function expectedFlagsForStay(
  room: {
    category: { normalMinutes: number | null; expressMinutes: number | null; departureMinutes: number | null; cleaningFrequency: string | null; cleaningWeekdays: number[]; linenFrequency: string | null; linenWeekdays: number[] } | null;
    roomOperationalStateRecords: Array<{ guestCleaningPreference: string }>;
  },
  stay: { arrivalDate: Date; departureDate: Date } | undefined,
  date: string,
) {
  if (!stay) return { type: "NONE" as const, isExpress: false, linenChange: false, noService: false };
  const category = room.category;
  return expectedCleaningFlags({
    arrival_date: dateOnly(stay.arrivalDate),
    departure_date: dateOnly(stay.departureDate),
    normal_minutes: category?.normalMinutes ?? null,
    express_minutes: category?.expressMinutes ?? null,
    departure_minutes: category?.departureMinutes ?? null,
    cleaning_frequency: category?.cleaningFrequency ?? null,
    cleaning_weekdays: category?.cleaningWeekdays ?? null,
    linen_frequency: category?.linenFrequency ?? null,
    linen_weekdays: category?.linenWeekdays ?? null,
    guest_cleaning_preference: room.roomOperationalStateRecords[0]?.guestCleaningPreference ?? "DAILY",
  }, date);
}

async function roomInput(request: Request) {
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const string = (key: string) => typeof body?.[key] === "string" ? body[key].trim() : "";
  const list = (key: string) => Array.isArray(body?.[key]) && body[key].every((value) => typeof value === "string" && value.trim().length > 0 && value.trim().length <= 180) ? (body[key] as string[]).map((value) => value.trim()) : null;
  const activeLocale = locale(typeof body?.locale === "string" ? body.locale : null);
  const number = string("number"), name = string("name"), categoryId = string("categoryId") || null, floorId = string("floorId") || null;
  const roomChecks = list("roomChecks"), arrivalChecks = list("arrivalChecks");
  if (!number || number.length > 40 || isPseudoRoomNumber(number) || name.length > 180 || roomChecks === null || arrivalChecks === null) return { error: "INVALID_FIELDS" as const };
  const nameFields = activeLocale === "de" ? { nameEn: name || null, nameDe: name || null, nameIt: null } : activeLocale === "it" ? { nameEn: name || null, nameDe: null, nameIt: name || null } : { nameEn: name || null, nameDe: null, nameIt: null };
  const checklist = activeLocale === "de" ? { roomChecksEn: roomChecks, roomChecksDe: roomChecks, roomChecksIt: [], arrivalChecksEn: arrivalChecks, arrivalChecksDe: arrivalChecks, arrivalChecksIt: [] } : activeLocale === "it" ? { roomChecksEn: roomChecks, roomChecksDe: [], roomChecksIt: roomChecks, arrivalChecksEn: arrivalChecks, arrivalChecksDe: [], arrivalChecksIt: arrivalChecks } : { roomChecksEn: roomChecks, roomChecksDe: [], roomChecksIt: [], arrivalChecksEn: arrivalChecks, arrivalChecksDe: [], arrivalChecksIt: [] };
  return { number, room: { number, categoryId, floorId, ...nameFields }, checklist };
}
