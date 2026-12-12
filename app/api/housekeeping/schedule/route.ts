import { extraJobDescription } from "../../../../lib/housekeeping/extra-job-fields";
import { Prisma } from "../../../../app/generated/prisma/client";
import { hotelTimeZone } from "../../../../lib/hotel/clock";
import { housekeepingAccess } from "../../../../lib/housekeeping/access";
import { getSessionUserId } from "../../../../lib/auth/session";
import { prisma } from "../../../../lib/prisma";
import { cleaningPlan } from "../../../../lib/housekeeping/daily-plan";
import { loadAwayUserIds } from "../../../../lib/housekeeping/away-staff";
import { PSEUDO_ROOM_NUMBERS } from "../../../../lib/housekeeping/pseudo-rooms";

type Locale = "en" | "de" | "it";
type AssignmentRow = { id: string; assigned_to_id: string | null; item_id: string; planned_minutes: number; completed_at: Date | null };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const locale = (value: string | null): Locale => value === "de" || value === "it" ? value : "en";
function hotelDate(timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts();
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}
const asDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
const excludedRoomNumbers = Prisma.join(PSEUDO_ROOM_NUMBERS.map((number) => Prisma.sql`${number}`));

async function actor() {
  const id = await getSessionUserId();
  if (!id) return null;
  const user = await prisma.user.findFirst({ where: { id, isActive: true, isDeleted: false }, select: { id: true, hotelTenantId: true, role: true, hotelTenant: { select: { timeZone: true } } } });
  return user && (await housekeepingAccess({ id: user.id, hotel_tenant_id: user.hotelTenantId, role: user.role })).admin ? user : null;
}

async function housekeepingUsers(hotelTenantId: string) {
  const users = await prisma.user.findMany({ where: { hotelTenantId, isActive: true, isDeleted: false }, orderBy: [{ firstName: "asc" }, { lastName: "asc" }], select: { id: true, firstName: true, lastName: true, role: true } });
  const access = await Promise.all(users.map(async (user) => ({ user, allowed: user.role !== "ADMIN" && (await housekeepingAccess({ id: user.id, hotel_tenant_id: hotelTenantId, role: user.role })).housekeeper })));
  return access.filter((entry) => entry.allowed).map((entry) => entry.user);
}

export async function GET(request: Request) {
  const user = await actor();
  if (!user) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
  const activeLocale = locale(new URL(request.url).searchParams.get("locale"));
  const timeZone = hotelTimeZone(user.hotelTenant.timeZone);
  let date: string;
  try { date = hotelDate(timeZone); } catch { return Response.json({ error: "INVALID_HOTEL_TIME_ZONE" }, { status: 500 }); }
  const day = asDate(date);
  const [eligibleUsers, rooms, extras, roomAssignments, extraAssignments, away] = await Promise.all([
    housekeepingUsers(user.hotelTenantId),
    prisma.room.findMany({
      where: { hotelTenantId: user.hotelTenantId, isActive: true, archivedAt: null, number: { notIn: [...PSEUDO_ROOM_NUMBERS] }, OR: [
        { reservationRoomStayRecords: { some: { arrivalDate: { lte: day }, departureDate: { gte: day }, reservation: { sourcePresent: true, status: { notIn: ["CANCELLED", "NO_SHOW"] } } } } },
        { housekeepingScheduleAssignmentRecords: { some: { workDate: day, carriedOver: true } } },
      ] },
      orderBy: { number: "asc" }, select: { id: true, number: true, category: { select: { normalMinutes: true } }, floor: { select: { id: true, code: true, nameEn: true, nameDe: true, nameIt: true, sortOrder: true } },
        roomOperationalStateRecords: { take: 1, select: { cleanliness: true } },
        housekeepingScheduleAssignmentRecords: { where: { workDate: day }, take: 1, select: { carriedOver: true, plannedMinutes: true, cleaningType: true } },
        reservationRoomStayRecords: { where: { arrivalDate: { lte: day }, departureDate: { gte: day }, reservation: { sourcePresent: true, status: { notIn: ["CANCELLED", "NO_SHOW"] } } }, select: { id: true, arrivalDate: true }, take: 2 },
      },
    }),
    prisma.extraJob.findMany({ where: { hotelTenantId: user.hotelTenantId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    prisma.$queryRaw<AssignmentRow[]>`SELECT a.id,a.assigned_to_id,a.room_id AS item_id,a.planned_minutes,a.completed_at FROM housekeeping_room_assignments a JOIN rooms r ON r.id=a.room_id AND r.hotel_tenant_id=a.hotel_tenant_id WHERE a.hotel_tenant_id=${user.hotelTenantId}::uuid AND a.work_date=${date}::date AND r.is_active=true AND r.archived_at IS NULL AND r.number NOT IN (${excludedRoomNumbers})`,
    prisma.$queryRaw<AssignmentRow[]>`SELECT id,assigned_to_id,item_id,planned_minutes,completed_at FROM (SELECT id,assigned_to_id,extra_job_id AS item_id,planned_minutes,completed_at FROM housekeeping_extra_job_assignments WHERE hotel_tenant_id=${user.hotelTenantId}::uuid AND work_date=${date}::date) assignments`,
    loadAwayUserIds(prisma, user.hotelTenantId, date),
  ]);
  const activeIds = new Set(eligibleUsers.map((employee) => employee.id));
  const visibleRoomAssignments = roomAssignments.map((assignment) => assignment.assigned_to_id && activeIds.has(assignment.assigned_to_id) && !away.has(assignment.assigned_to_id) ? assignment : { ...assignment, assigned_to_id: null });
  const visibleExtraAssignments = extraAssignments.filter((assignment) => assignment.assigned_to_id && activeIds.has(assignment.assigned_to_id) && !away.has(assignment.assigned_to_id));
  const employeeWorkload = eligibleUsers.map((employee) => {
    const assignedRooms = visibleRoomAssignments.filter((assignment) => assignment.assigned_to_id === employee.id);
    const assignedExtras = visibleExtraAssignments.filter((assignment) => assignment.assigned_to_id === employee.id);
    return { id: employee.id, name: `${employee.firstName} ${employee.lastName}`.trim(), role: employee.role, capacityMinutes: 480,
      assignedMinutes: [...assignedRooms, ...assignedExtras].reduce((sum, assignment) => sum + assignment.planned_minutes, 0),
      completedMinutes: [...assignedRooms, ...assignedExtras].filter((assignment) => assignment.completed_at).reduce((sum, assignment) => sum + assignment.planned_minutes, 0),
      roomIds: assignedRooms.map((assignment) => assignment.item_id), extraJobIds: assignedExtras.map((assignment) => assignment.item_id) };
  });
  return Response.json({ date, timeZone, employees: employeeWorkload,
    floors: [...new Map(rooms.filter((room) => room.floor).map((room) => [room.floor!.id, room.floor!])).values()].sort((a, b) => a.sortOrder - b.sortOrder).map((floor) => ({ id: floor.id, code: floor.code, name: (activeLocale === "de" ? floor.nameDe || floor.nameEn : activeLocale === "it" ? floor.nameIt || floor.nameEn : floor.nameEn) || floor.code,
      rooms: rooms.filter((room) => room.floor?.id === floor.id).flatMap((room) => {
        const todayAssignment = room.housekeepingScheduleAssignmentRecords[0];
        const cleanliness = room.roomOperationalStateRecords[0]?.cleanliness;
        const inHouse = room.reservationRoomStayRecords.some((stay) => stay.arrivalDate.getTime() < day.getTime());
        const carriedOver = Boolean(todayAssignment?.carriedOver) && cleanliness !== "CLEAN" && cleanliness !== "INSPECTED" && !inHouse;
        const hasStay = room.reservationRoomStayRecords.some((stay) => stay.arrivalDate.getTime() <= day.getTime());
        if (!hasStay && !carriedOver) return [];
        const arrival = room.reservationRoomStayRecords.some((stay) => stay.arrivalDate.getTime() === day.getTime());
        return [{ id: room.id, number: room.number, plannedMinutes: todayAssignment?.plannedMinutes ?? room.category?.normalMinutes ?? 0, carriedOver, arrival, assignedToId: visibleRoomAssignments.find((assignment) => assignment.item_id === room.id)?.assigned_to_id ?? null }];
      }).sort((a, b) => (a.carriedOver && a.arrival ? 0 : 1) - (b.carriedOver && b.arrival ? 0 : 1) || a.number.localeCompare(b.number, undefined, { numeric: true })) })),
    extras: extras.map((extra) => ({ id: extra.id, description: extraJobDescription(extra, activeLocale), minutes: extra.minutes, assignedToIds: visibleExtraAssignments.filter((assignment) => assignment.item_id === extra.id).map((assignment) => assignment.assigned_to_id) })),
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
  const user = await actor();
  if (!user) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
  const body = await request.json().catch(() => null) as { employeeId?: unknown; itemId?: unknown; itemType?: unknown; mode?: unknown; assigned?: unknown } | null;
  const employeeId = typeof body?.employeeId === "string" ? body.employeeId : "", itemId = typeof body?.itemId === "string" ? body.itemId : "";
  const itemType = body?.itemType === "room" || body?.itemType === "extra" ? body.itemType : null;
  const mode = body?.mode === "PERMANENT" || body?.mode === "TODAY_ONLY" ? body.mode : null;
  if (!uuid.test(employeeId) || !uuid.test(itemId) || !itemType || !mode || typeof body?.assigned !== "boolean") return Response.json({ error: "INVALID_FIELDS" }, { status: 400 });
  if (!(await housekeepingUsers(user.hotelTenantId)).some((employee) => employee.id === employeeId)) return Response.json({ error: "INVALID_EMPLOYEE" }, { status: 400 });
  let date: string;
  try { date = hotelDate(hotelTimeZone(user.hotelTenant.timeZone)); } catch { return Response.json({ error: "INVALID_HOTEL_TIME_ZONE" }, { status: 500 }); }
  if (body.assigned && (await loadAwayUserIds(prisma, user.hotelTenantId, date)).has(employeeId)) return Response.json({ error: "EMPLOYEE_AWAY" }, { status: 409 });
  const day = asDate(date);
  try {
    if (itemType === "room") {
      const room = await prisma.room.findFirst({ where: { id: itemId, hotelTenantId: user.hotelTenantId, isActive: true, archivedAt: null, number: { notIn: [...PSEUDO_ROOM_NUMBERS] } }, select: { id: true, roomOperationalStateRecords: { take: 1, select: { guestCleaningPreference: true } }, category: { select: { normalMinutes: true, expressMinutes: true, departureMinutes: true, cleaningFrequency: true, cleaningWeekdays: true } }, housekeepingScheduleAssignmentRecords: { where: { workDate: day, carriedOver: true }, take: 1, select: { reservationStayId: true, plannedMinutes: true } }, reservationRoomStayRecords: { where: { arrivalDate: { lte: day }, departureDate: { gte: day }, reservation: { sourcePresent: true, status: { notIn: ["CANCELLED", "NO_SHOW"] } } }, orderBy: { arrivalDate: "desc" }, select: { id: true, arrivalDate: true, departureDate: true } } } });
      const stay = room?.reservationRoomStayRecords.find(stay => stay.departureDate.getTime() === day.getTime()) ?? room?.reservationRoomStayRecords[0];
      const carried = room?.housekeepingScheduleAssignmentRecords[0];
      if (!room || (!stay && !carried?.reservationStayId)) return Response.json({ error: "INVALID_ASSIGNMENT_ITEM" }, { status: 400 });
      const category = room.category;
      const plan = carried
        ? { type: "DEPARTURE" as const, minutes: carried.plannedMinutes }
        : cleaningPlan({ guest_cleaning_preference: room.roomOperationalStateRecords[0]?.guestCleaningPreference, arrival_date: stay!.arrivalDate.toISOString().slice(0, 10), departure_date: stay!.departureDate.toISOString().slice(0, 10), normal_minutes: category?.normalMinutes ?? null, express_minutes: category?.expressMinutes ?? null, departure_minutes: category?.departureMinutes ?? null, cleaning_frequency: category?.cleaningFrequency ?? null, cleaning_weekdays: category?.cleaningWeekdays ?? [] }, date);
      const stayId = carried?.reservationStayId ?? stay!.id;
      await prisma.$transaction(async (tx) => {
        if (body.assigned) {
          if (mode === "PERMANENT") await tx.$executeRaw`INSERT INTO housekeeping_permanent_room_assignments (id,hotel_tenant_id,room_id,assigned_to_id,updated_at) VALUES (${crypto.randomUUID()}::uuid,${user.hotelTenantId}::uuid,${itemId}::uuid,${employeeId}::uuid,NOW()) ON CONFLICT (hotel_tenant_id,room_id) DO UPDATE SET assigned_to_id=EXCLUDED.assigned_to_id,updated_at=NOW()`;
          await tx.$executeRaw`INSERT INTO housekeeping_room_assignments (id,hotel_tenant_id,work_date,room_id,assigned_to_id,reservation_stay_id,cleaning_type,assignment_origin,planned_minutes,updated_at) VALUES (${crypto.randomUUID()}::uuid,${user.hotelTenantId}::uuid,${date}::date,${itemId}::uuid,${employeeId}::uuid,${stayId}::uuid,${plan.type}::"HousekeepingCleaningType",${mode}::"HousekeepingAssignmentOrigin",${plan.minutes},NOW()) ON CONFLICT (hotel_tenant_id,work_date,room_id) DO UPDATE SET assigned_to_id=EXCLUDED.assigned_to_id,assignment_origin=EXCLUDED.assignment_origin,reservation_stay_id=EXCLUDED.reservation_stay_id,cleaning_type=EXCLUDED.cleaning_type,planned_minutes=EXCLUDED.planned_minutes,updated_at=NOW()`;
        } else {
          if (mode === "PERMANENT") await tx.$executeRaw`DELETE FROM housekeeping_permanent_room_assignments WHERE hotel_tenant_id=${user.hotelTenantId}::uuid AND room_id=${itemId}::uuid AND assigned_to_id=${employeeId}::uuid`;
          await tx.$executeRaw`UPDATE housekeeping_room_assignments SET assigned_to_id=NULL,assignment_origin='TODAY_ONLY',updated_at=NOW() WHERE hotel_tenant_id=${user.hotelTenantId}::uuid AND work_date=${date}::date AND room_id=${itemId}::uuid AND assigned_to_id=${employeeId}::uuid AND completed_at IS NULL`;
        }
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } else {
      const extra = await prisma.extraJob.findFirst({ where: { id: itemId, hotelTenantId: user.hotelTenantId }, select: { id: true, minutes: true, descriptionEn: true, descriptionDe: true, descriptionIt: true } });
      if (!extra) return Response.json({ error: "INVALID_ASSIGNMENT_ITEM" }, { status: 400 });
      const description = extra.descriptionEn || extra.descriptionDe || extra.descriptionIt;
      await prisma.$transaction(async (tx) => {
        if (body.assigned) {
          if (mode === "PERMANENT") await tx.$executeRaw`INSERT INTO housekeeping_permanent_extra_job_assignments (id,hotel_tenant_id,extra_job_id,assigned_to_id,updated_at) VALUES (${crypto.randomUUID()}::uuid,${user.hotelTenantId}::uuid,${itemId}::uuid,${employeeId}::uuid,NOW()) ON CONFLICT (hotel_tenant_id,extra_job_id,assigned_to_id) DO NOTHING`;
          await tx.$executeRaw`INSERT INTO housekeeping_extra_job_assignments (id,hotel_tenant_id,work_date,extra_job_id,assigned_to_id,planned_minutes,assignment_origin,description_snapshot,updated_at) VALUES (${crypto.randomUUID()}::uuid,${user.hotelTenantId}::uuid,${date}::date,${itemId}::uuid,${employeeId}::uuid,${extra.minutes},${mode}::"HousekeepingAssignmentOrigin",${description},NOW()) ON CONFLICT (hotel_tenant_id,work_date,extra_job_id,assigned_to_id) DO UPDATE SET assignment_origin=EXCLUDED.assignment_origin,planned_minutes=EXCLUDED.planned_minutes,description_snapshot=EXCLUDED.description_snapshot,updated_at=NOW()`;
        } else {
          if (mode === "PERMANENT") await tx.$executeRaw`DELETE FROM housekeeping_permanent_extra_job_assignments WHERE hotel_tenant_id=${user.hotelTenantId}::uuid AND extra_job_id=${itemId}::uuid AND assigned_to_id=${employeeId}::uuid`;
          await tx.$executeRaw`DELETE FROM housekeeping_extra_job_assignments WHERE hotel_tenant_id=${user.hotelTenantId}::uuid AND work_date=${date}::date AND extra_job_id=${itemId}::uuid AND assigned_to_id=${employeeId}::uuid AND completed_at IS NULL`;
        }
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    }
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return Response.json({ error: "ROOM_ALREADY_ASSIGNED" }, { status: 409 });
    throw error;
  }
  return Response.json({ success: true });
}
