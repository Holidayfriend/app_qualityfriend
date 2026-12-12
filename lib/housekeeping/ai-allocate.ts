import { randomUUID } from "node:crypto";
import type { PrismaClient } from "../../app/generated/prisma/client";
import { hotelTimeZone } from "../hotel/clock";
import { cleaningPlan, hotelLocalDate } from "./daily-plan";
import { loadAwayUserIds } from "./away-staff";
import { completeHotelChatJson } from "../ai/complete";
import { PSEUDO_ROOM_NUMBERS } from "./pseudo-rooms";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function asDate(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

function shiftDate(value: string, days: number) {
  const next = asDate(value);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

function dateOnly(value: Date) {
  return value.toISOString().slice(0, 10);
}

function isBirthdayOn(dateOfBirth: Date | null, day: string) {
  if (!dateOfBirth) return false;
  return dateOfBirth.getUTCMonth() + 1 === Number(day.slice(5, 7)) && dateOfBirth.getUTCDate() === Number(day.slice(8, 10));
}

function normalize(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9äöüßàèéìòù]+/gi, " ").replace(/\s+/g, " ").trim();
}

export async function housekeepingUsers(prisma: PrismaClient, hotelTenantId: string) {
  const users = await prisma.user.findMany({
    where: { hotelTenantId, isActive: true, isDeleted: false },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    select: { id: true, firstName: true, lastName: true, role: true },
  });
  const overrides = await prisma.roleModulePermission.findMany({
    where: { hotelTenantId, moduleKey: "housekeeper" },
    select: { role: true, canView: true },
  });
  const byRole = new Map(overrides.map((row) => [row.role, row.canView]));
  const defaultHousekeeper: Record<string, boolean> = { EMPLOYEE: true, TEAM_LEAD: false, MANAGEMENT: false, ADMIN: false };
  return users
    .filter((user) => user.role !== "ADMIN" && (byRole.get(user.role) ?? defaultHousekeeper[user.role] ?? false))
    .map((user) => ({ id: user.id, name: `${user.firstName} ${user.lastName}`.trim() }));
}

type ExtraCatalog = { id: string; descriptionEn: string; descriptionDe: string; descriptionIt: string; minutes: number };

function extraLabels(job: ExtraCatalog) {
  return [job.descriptionEn, job.descriptionDe, job.descriptionIt].map(normalize).filter(Boolean);
}

function matchExtra(catalog: ExtraCatalog[], extraId: unknown, description: unknown) {
  if (typeof extraId === "string" && uuid.test(extraId)) {
    return catalog.find((job) => job.id === extraId) ?? null;
  }
  const needle = typeof description === "string" ? normalize(description) : "";
  if (!needle) return null;
  return catalog.find((job) => extraLabels(job).includes(needle)) ?? null;
}

function stayKind(arrival: string, departure: string, day: string) {
  if (arrival === day) return "arrival";
  if (departure === day) return "departure";
  return "stay";
}

async function collectFacts(prisma: PrismaClient, hotelTenantId: string, date: string) {
  const day = asDate(date);
  const yesterday = shiftDate(date, -1);
  const tomorrow = shiftDate(date, 1);
  const [staff, extras, weather, stays, assignments, extraAssignments, states, away] = await Promise.all([
    housekeepingUsers(prisma, hotelTenantId),
    prisma.extraJob.findMany({ where: { hotelTenantId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    prisma.hotelWeather.findUnique({
      where: { hotelTenantId },
      select: { cityName: true, temperatureC: true, conditionKey: true, icon: true, rainFromHour: true, windKmh: true, uvIndex: true },
    }),
    prisma.reservationRoomStay.findMany({
      where: {
        hotelTenantId,
        room: { isActive: true, archivedAt: null, number: { notIn: [...PSEUDO_ROOM_NUMBERS] } },
        reservation: { sourcePresent: true, status: { notIn: ["CANCELLED", "NO_SHOW"] } },
        OR: [
          { arrivalDate: { lte: day }, departureDate: { gte: day } },
          { arrivalDate: asDate(yesterday) },
          { departureDate: asDate(yesterday) },
          { arrivalDate: asDate(tomorrow) },
          { departureDate: asDate(tomorrow) },
        ],
      },
      select: {
        id: true,
        roomId: true,
        arrivalDate: true,
        departureDate: true,
        serviceRemarks: true,
        sourceFromRoomNumber: true,
        sourceToRoomNumber: true,
        adultCount: true,
        childCount: true,
        room: { select: { number: true, floor: { select: { nameEn: true, code: true } }, category: { select: { normalMinutes: true, expressMinutes: true, departureMinutes: true, cleaningFrequency: true, cleaningWeekdays: true } } } },
        reservationGuestRecords: { select: { name: true, dateOfBirth: true, vip: true } },
      },
      take: 220,
    }),
    prisma.housekeepingRoomAssignment.findMany({
      where: { hotelTenantId, workDate: day, room: { isActive: true, archivedAt: null, number: { notIn: [...PSEUDO_ROOM_NUMBERS] } } },
      select: { roomId: true, assignedToId: true, plannedMinutes: true, completedAt: true, reservationStayId: true, carriedOver: true, cleaningType: true, room: { select: { number: true, floor: { select: { nameEn: true, code: true } } } } },
    }),
    prisma.housekeepingExtraJobAssignment.findMany({
      where: { hotelTenantId, workDate: day },
      select: { extraJobId: true, assignedToId: true, plannedMinutes: true },
    }),
    prisma.roomOperationalState.findMany({
      where: { hotelTenantId, room: { isActive: true, archivedAt: null, number: { notIn: [...PSEUDO_ROOM_NUMBERS] } } },
      select: { roomId: true, cleanliness: true, breakfastInRoom: true, doNotDisturb: true, noService: true, isExpress: true, guestCleaningPreference: true },
    }),
    loadAwayUserIds(prisma, hotelTenantId, date),
  ]);
  const employees = staff.filter((employee) => !away.has(employee.id));
  const stateByRoom = new Map(states.map((row) => [row.roomId, row]));
  const assignmentByRoom = new Map(assignments.map((row) => [row.roomId, row]));
  const todayStays = stays.filter((stay) => dateOnly(stay.arrivalDate) <= date && dateOnly(stay.departureDate) >= date);
  const rooms = todayStays.map((stay) => {
    const arrival = dateOnly(stay.arrivalDate);
    const departure = dateOnly(stay.departureDate);
    const category = stay.room.category;
    const plan = cleaningPlan({
      guest_cleaning_preference: stateByRoom.get(stay.roomId)?.guestCleaningPreference,
      arrival_date: arrival,
      departure_date: departure,
      normal_minutes: category?.normalMinutes ?? null,
      express_minutes: category?.expressMinutes ?? null,
      departure_minutes: category?.departureMinutes ?? null,
      cleaning_frequency: category?.cleaningFrequency ?? null,
      cleaning_weekdays: category?.cleaningWeekdays ?? [],
    }, date);
    const state = stateByRoom.get(stay.roomId);
    const assignment = assignmentByRoom.get(stay.roomId);
    const inHouse = arrival < date && departure >= date;
    const carriedOver = Boolean(assignment?.carriedOver) && state?.cleanliness !== "CLEAN" && state?.cleanliness !== "INSPECTED" && !inHouse;
    const guests = stay.reservationGuestRecords;
    return {
      stayId: carriedOver && assignment?.reservationStayId ? assignment.reservationStayId : stay.id,
      roomId: stay.roomId,
      number: stay.room.number,
      floor: stay.room.floor?.nameEn || stay.room.floor?.code || "",
      kind: carriedOver ? "departure" as const : stayKind(arrival, departure, date),
      minutes: carriedOver ? assignment!.plannedMinutes : plan.minutes,
      cleaningType: carriedOver ? "DEPARTURE" as const : plan.type,
      carriedOver,
      arrivalToday: arrival === date,
      note: (stay.serviceRemarks || "").slice(0, 220) || null,
      fromRoom: stay.sourceFromRoomNumber,
      toRoom: stay.sourceToRoomNumber,
      vip: guests.some((guest) => guest.vip === true),
      birthdayToday: guests.filter((guest) => isBirthdayOn(guest.dateOfBirth, date)).map((guest) => guest.name),
      guests: guests.map((guest) => guest.name).slice(0, 4),
      dnd: state?.doNotDisturb ?? false,
      noService: state?.noService ?? false,
      breakfastInRoom: state?.breakfastInRoom ?? false,
      cleanliness: state?.cleanliness ?? "UNKNOWN",
      assignedToId: assignment?.assignedToId && !away.has(assignment.assignedToId) ? assignment.assignedToId : null,
      completed: Boolean(assignment?.completedAt),
    };
  }).filter((room) => room.cleaningType !== "NONE");
  const seenRooms = new Set(rooms.map((room) => room.roomId));
  for (const assignment of assignments) {
    const stateClean = stateByRoom.get(assignment.roomId)?.cleanliness;
    if (!assignment.carriedOver || stateClean === "CLEAN" || stateClean === "INSPECTED" || !assignment.reservationStayId || seenRooms.has(assignment.roomId)) continue;
    const state = stateByRoom.get(assignment.roomId);
    seenRooms.add(assignment.roomId);
    rooms.push({
      stayId: assignment.reservationStayId,
      roomId: assignment.roomId,
      number: assignment.room.number,
      floor: assignment.room.floor?.nameEn || assignment.room.floor?.code || "",
      kind: "departure",
      minutes: assignment.plannedMinutes,
      cleaningType: "DEPARTURE",
      carriedOver: true,
      arrivalToday: false,
      note: null,
      fromRoom: null,
      toRoom: null,
      vip: false,
      birthdayToday: [],
      guests: [],
      dnd: state?.doNotDisturb ?? false,
      noService: state?.noService ?? false,
      breakfastInRoom: state?.breakfastInRoom ?? false,
      cleanliness: state?.cleanliness ?? "UNKNOWN",
      assignedToId: assignment.assignedToId && !away.has(assignment.assignedToId) ? assignment.assignedToId : null,
      completed: Boolean(assignment.completedAt),
    });
  }
  rooms.sort((a, b) => Number(b.carriedOver && b.arrivalToday) - Number(a.carriedOver && a.arrivalToday));
  const nearby = (target: string) => stays.filter((stay) => dateOnly(stay.arrivalDate) === target || dateOnly(stay.departureDate) === target).slice(0, 40).map((stay) => ({
    room: stay.room.number,
    arrival: dateOnly(stay.arrivalDate),
    departure: dateOnly(stay.departureDate),
    vip: stay.reservationGuestRecords.some((guest) => guest.vip === true),
    birthday: stay.reservationGuestRecords.some((guest) => isBirthdayOn(guest.dateOfBirth, date)),
    note: (stay.serviceRemarks || "").slice(0, 120) || null,
  }));
  const load = Object.fromEntries(employees.map((employee) => {
    const roomMinutes = assignments.filter((row) => row.assignedToId === employee.id).reduce((sum, row) => sum + row.plannedMinutes, 0);
    const extraMinutes = extraAssignments.filter((row) => row.assignedToId === employee.id).reduce((sum, row) => sum + row.plannedMinutes, 0);
    return [employee.id, roomMinutes + extraMinutes];
  }));
  return {
    date,
    yesterday,
    tomorrow,
    weather: weather ? { city: weather.cityName, temperatureC: weather.temperatureC, condition: weather.conditionKey, icon: weather.icon, rainFromHour: weather.rainFromHour, windKmh: weather.windKmh, uvIndex: weather.uvIndex } : null,
    employees: employees.map((employee) => ({ id: employee.id, name: employee.name, assignedMinutes: load[employee.id] ?? 0, capacityMinutes: 480 })),
    extraCatalog: extras.map((job) => ({ id: job.id, descriptionEn: job.descriptionEn, descriptionDe: job.descriptionDe, descriptionIt: job.descriptionIt, minutes: job.minutes })),
    extrasAlreadyAssigned: extraAssignments.map((row) => ({ extraJobId: row.extraJobId, employeeId: row.assignedToId })),
    rooms,
    yesterdayReservations: nearby(yesterday),
    tomorrowReservations: nearby(tomorrow),
  };
}

type Plan = {
  rooms: Array<{ roomId: string; employeeId: string }>;
  extras: Array<{ extraId?: string; description?: string; descriptionEn?: string; descriptionDe?: string; descriptionIt?: string; minutes?: number; employeeIds: string[]; reason?: string }>;
};

function parsePlan(raw: Record<string, unknown> | null): Plan {
  const rooms = Array.isArray(raw?.rooms) ? raw.rooms : [];
  const extras = Array.isArray(raw?.extras) ? raw.extras : [];
  return {
    rooms: rooms.flatMap((row) => {
      if (!row || typeof row !== "object") return [];
      const data = row as Record<string, unknown>;
      const roomId = typeof data.roomId === "string" ? data.roomId : "";
      const employeeId = typeof data.employeeId === "string" ? data.employeeId : "";
      if (!uuid.test(roomId) || !uuid.test(employeeId)) return [];
      return [{ roomId, employeeId }];
    }),
    extras: extras.slice(0, 8).flatMap((row) => {
      if (!row || typeof row !== "object") return [];
      const data = row as Record<string, unknown>;
      const employeeIds = Array.isArray(data.employeeIds) ? data.employeeIds.filter((id): id is string => typeof id === "string" && uuid.test(id)) : [];
      const extraId = typeof data.extraId === "string" ? data.extraId : undefined;
      const description = typeof data.description === "string" ? data.description.trim().slice(0, 180) : undefined;
      if (!employeeIds.length || (!extraId && !description)) return [];
      return [{
        extraId,
        description,
        descriptionEn: typeof data.descriptionEn === "string" ? data.descriptionEn.trim().slice(0, 180) : description,
        descriptionDe: typeof data.descriptionDe === "string" ? data.descriptionDe.trim().slice(0, 180) : description,
        descriptionIt: typeof data.descriptionIt === "string" ? data.descriptionIt.trim().slice(0, 180) : description,
        minutes: typeof data.minutes === "number" ? data.minutes : undefined,
        employeeIds: employeeIds.slice(0, 3),
        reason: typeof data.reason === "string" ? data.reason.slice(0, 160) : undefined,
      }];
    }),
  };
}

function fallbackPlan(facts: Awaited<ReturnType<typeof collectFacts>>): Plan {
  const employees = [...facts.employees].sort((left, right) => left.assignedMinutes - right.assignedMinutes);
  if (!employees.length) return { rooms: [], extras: [] };
  const rooms: Plan["rooms"] = [];
  const load = employees.map((employee) => employee.assignedMinutes);
  const openRooms = facts.rooms.filter((item) => !item.noService && !item.completed && !item.assignedToId)
    .sort((a, b) => Number(b.carriedOver && b.arrivalToday) - Number(a.carriedOver && a.arrivalToday));
  for (const room of openRooms) {
    let index = 0;
    for (let i = 1; i < load.length; i++) if (load[i] < load[index]) index = i;
    rooms.push({ roomId: room.roomId, employeeId: employees[index].id });
    load[index] += room.minutes;
  }
  const extras: Plan["extras"] = [];
  const pick = (test: (label: string) => boolean) => facts.extraCatalog.find((job) => extraLabels(job).some(test));
  const least = employees[0]?.id;
  const wet = facts.weather && /rain|snow|drizzle|thunderstorm/i.test(facts.weather.condition);
  if (wet) {
    const windows = pick((label) => /fenster|window|finestre|balkon|balcon/.test(label));
    if (windows && least) extras.push({ extraId: windows.id, employeeIds: [least], reason: "Weather" });
  }
  const birthdayRooms = facts.rooms.filter((room) => room.birthdayToday.length);
  if (birthdayRooms.length) {
    const existing = pick((label) => /birthday|geburtstag|compleanno/.test(label));
    const employeeId = birthdayRooms[0].assignedToId || rooms.find((row) => row.roomId === birthdayRooms[0].roomId)?.employeeId || least;
    if (employeeId) {
      extras.push(existing
        ? { extraId: existing.id, employeeIds: [employeeId], reason: "Guest birthday" }
        : { description: `Birthday amenities room ${birthdayRooms[0].number}`, minutes: 15, employeeIds: [employeeId], reason: "Guest birthday" });
    }
  }
  const vipArrival = facts.rooms.find((room) => room.vip && room.kind === "arrival");
  if (vipArrival) {
    const existing = pick((label) => /\bvip\b/.test(label));
    const employeeId = vipArrival.assignedToId || rooms.find((row) => row.roomId === vipArrival.roomId)?.employeeId || least;
    if (employeeId) {
      extras.push(existing
        ? { extraId: existing.id, employeeIds: [employeeId], reason: "VIP arrival" }
        : { description: `VIP welcome room ${vipArrival.number}`, minutes: 15, employeeIds: [employeeId], reason: "VIP arrival" });
    }
  }
  return { rooms, extras };
}

async function assignRoomToday(prisma: PrismaClient, hotelTenantId: string, date: string, roomId: string, employeeId: string, stay: { id: string; minutes: number; cleaningType: string }) {
  await prisma.$executeRaw`INSERT INTO housekeeping_room_assignments (id,hotel_tenant_id,work_date,room_id,assigned_to_id,reservation_stay_id,cleaning_type,assignment_origin,planned_minutes,updated_at) VALUES (${randomUUID()}::uuid,${hotelTenantId}::uuid,${date}::date,${roomId}::uuid,${employeeId}::uuid,${stay.id}::uuid,${stay.cleaningType}::"HousekeepingCleaningType",'TODAY_ONLY'::"HousekeepingAssignmentOrigin",${stay.minutes},NOW()) ON CONFLICT (hotel_tenant_id,work_date,room_id) DO UPDATE SET assigned_to_id=EXCLUDED.assigned_to_id,assignment_origin='TODAY_ONLY',reservation_stay_id=EXCLUDED.reservation_stay_id,cleaning_type=EXCLUDED.cleaning_type,planned_minutes=EXCLUDED.planned_minutes,updated_at=NOW() WHERE housekeeping_room_assignments.completed_at IS NULL`;
}

async function assignExtraToday(prisma: PrismaClient, hotelTenantId: string, date: string, extra: ExtraCatalog, employeeId: string) {
  const description = extra.descriptionEn || extra.descriptionDe || extra.descriptionIt;
  await prisma.$executeRaw`INSERT INTO housekeeping_extra_job_assignments (id,hotel_tenant_id,work_date,extra_job_id,assigned_to_id,planned_minutes,assignment_origin,description_snapshot,updated_at) VALUES (${randomUUID()}::uuid,${hotelTenantId}::uuid,${date}::date,${extra.id}::uuid,${employeeId}::uuid,${extra.minutes},'TODAY_ONLY'::"HousekeepingAssignmentOrigin",${description},NOW()) ON CONFLICT (hotel_tenant_id,work_date,extra_job_id,assigned_to_id) DO UPDATE SET assignment_origin='TODAY_ONLY',planned_minutes=EXCLUDED.planned_minutes,description_snapshot=EXCLUDED.description_snapshot,updated_at=NOW() WHERE housekeeping_extra_job_assignments.completed_at IS NULL`;
}

export async function runHousekeepingAiAllocation(prisma: PrismaClient, hotelTenantId: string, timeZone: string) {
  const date = hotelLocalDate(hotelTimeZone(timeZone));
  const facts = await collectFacts(prisma, hotelTenantId, date);
  const employeeIds = new Set(facts.employees.map((employee) => employee.id));
  const roomById = new Map(facts.rooms.map((room) => [room.roomId, room]));
  let plan = fallbackPlan(facts);
  let usedModel = false;
  try {
    const parsed = await completeHotelChatJson(prisma, hotelTenantId, [
      {
        role: "system",
        content: "You allocate hotel housekeeping work for today. Use only the JSON facts. Never invent rooms, employees, or extra job ids. Extra jobs are always for today only (not permanent). Prefer extraCatalog ids. Create a new extra only when nothing in the catalog matches. Return JSON only.",
      },
      {
        role: "user",
        content: `Assign rooms and extra jobs for ${facts.date}.
Rules:
- Only use employee ids from employees.
- Only assign rooms from rooms; skip noService and completed.
- Rooms with carriedOver true are unfinished departure cleans. Their minutes are departure minutes. Assign every one. If arrivalToday is also true, assign that room before the others.
- Keep existing assignedToId unless the load is very uneven or a VIP/birthday/departure needs a stronger cleaner.
- Balance toward 480 minutes.
- Use weather, VIP, birthdays, reservation notes, yesterday and tomorrow arrivals/departures, DND, breakfast-in-room, and room moves (fromRoom/toRoom) to decide extras.
- If extraCatalog already has the task, set extras[].extraId to that catalog id and do not create a new job.
- If no catalog extra matches (birthday setup, VIP amenity, pet hair, allergy, special note, etc.), omit extraId and set description, descriptionEn, descriptionDe, descriptionIt, minutes 10-60. The server will create that extra job and assign it today only.
- Max 8 extras. Do not duplicate extrasAlreadyAssigned unless more people are needed.
Return JSON:
{"rooms":[{"roomId":"...","employeeId":"..."}],"extras":[{"extraId":"...","employeeIds":["..."],"reason":"..."},{"description":"Birthday amenities room 12","descriptionEn":"...","descriptionDe":"...","descriptionIt":"...","minutes":15,"employeeIds":["..."],"reason":"birthday"}]}

Facts:
${JSON.stringify(facts).slice(0, 24000)}`,
      },
    ], { temperature: 0.1, timeoutMs: 90_000 });
    const fromModel = parsePlan(parsed);
    if (fromModel.rooms.length || fromModel.extras.length) plan = fromModel;
    usedModel = Boolean(fromModel.rooms.length || fromModel.extras.length);
  } catch {
    plan = fallbackPlan(facts);
  }

  let roomsAssigned = 0;
  let extrasAssigned = 0;
  let extrasCreated = 0;
  const catalog = [...facts.extraCatalog];

  for (const row of plan.rooms) {
    if (!employeeIds.has(row.employeeId)) continue;
    const room = roomById.get(row.roomId);
    if (!room || room.noService || room.completed) continue;
    await assignRoomToday(prisma, hotelTenantId, date, room.roomId, row.employeeId, {
      id: room.stayId,
      minutes: room.minutes,
      cleaningType: room.cleaningType,
    });
    roomsAssigned += 1;
  }

  const already = new Set(facts.extrasAlreadyAssigned.map((row) => `${row.extraJobId}:${row.employeeId}`));
  for (const item of plan.extras) {
    let extra = matchExtra(catalog, item.extraId, item.description || item.descriptionEn);
    if (!extra) {
      const descriptionEn = item.descriptionEn || item.description;
      if (!descriptionEn) continue;
      const minutes = Math.max(10, Math.min(60, Math.round(item.minutes || 20)));
      extra = await prisma.extraJob.create({
        data: {
          hotelTenantId,
          descriptionEn,
          descriptionDe: item.descriptionDe || descriptionEn,
          descriptionIt: item.descriptionIt || descriptionEn,
          minutes,
        },
      });
      catalog.push(extra);
      extrasCreated += 1;
    }
    for (const employeeId of item.employeeIds) {
      if (!employeeIds.has(employeeId)) continue;
      const key = `${extra.id}:${employeeId}`;
      if (already.has(key)) continue;
      await assignExtraToday(prisma, hotelTenantId, date, extra, employeeId);
      already.add(key);
      extrasAssigned += 1;
    }
  }

  return { date, roomsAssigned, extrasAssigned, extrasCreated, usedModel };
}
