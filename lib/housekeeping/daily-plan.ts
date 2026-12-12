import { randomUUID } from "node:crypto"; // Node helper to create a unique UUID for new rows
import { Prisma, type PrismaClient } from "../../app/generated/prisma/client"; // Type of the Prisma client passed in from the script
import { activeHousekeeperIds } from "./active-housekeepers";
import { loadAwayUserIds } from "./away-staff";
import { PSEUDO_ROOM_NUMBERS } from "./pseudo-rooms";

/**
 * Stay selection and upserts stay as SQL: Postgres DISTINCT ON, FOR UPDATE, and
 * ON CONFLICT ... WHERE / CASE cannot be expressed with Prisma findMany/upsert.
 * They run through Prisma $queryRaw/$executeRaw in one transaction — same pattern
 * as the housekeeping API routes — not a separate pg Pool.
 */

// Shape of one stay row returned by the DISTINCT ON query below
type StayRow = { stay_id: string; room_id: string; arrival_date: string; departure_date: string; normal_minutes: number | null; express_minutes: number | null; departure_minutes: number | null; cleaning_frequency: string | null; cleaning_weekdays: number[] | null; linen_frequency: string | null; linen_weekdays: number[] | null; assigned_to_id: string | null; guest_cleaning_preference?: string | null };

const isoDay = /^\d{4}-\d{2}-\d{2}$/;
const excludedRoomNumbers = Prisma.join(PSEUDO_ROOM_NUMBERS.map((number) => Prisma.sql`${number}`));

export function workDateOrToday(raw: string | null | undefined, today: string) {
  if (typeof raw === "string" && isoDay.test(raw)) {
    const parsed = new Date(`${raw}T00:00:00.000Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === raw) return raw;
  }
  return today;
}

export function addIsoDays(date: string, days: number) {
  const parsed = new Date(`${workDateOrToday(date, date)}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

// Convert "now" into YYYY-MM-DD in a hotel time zone (e.g. Europe/Rome), not the server clock
export function hotelLocalDate(timeZone: string, now = new Date()) {
  // Ask Intl for year/month/day parts in that time zone (en-CA = YYYY-MM-DD order)
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  // Turn [{type:'year',value:'2026'}, ...] into { year: '2026', month: '09', day: '16' }
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`; // e.g. "2026-09-16"
}

// How many calendar days between two YYYY-MM-DD dates (0 = same day)
function dayDifference(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

// ISO weekday: Monday=1 ... Sunday=7 (JS getUTCDay is Sunday=0)
function isoWeekday(date: string) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

// Decide cleaning type + minutes for one stay on one work date
export function cleaningPlan(stay: Pick<StayRow, "arrival_date" | "departure_date" | "normal_minutes" | "express_minutes" | "departure_minutes" | "cleaning_frequency" | "cleaning_weekdays" | "guest_cleaning_preference">, date: string) {
  // Checkout day → departure clean (longer). Fall back to normal minutes if departure minutes are missing.
  if (date === stay.departure_date) return { type: "DEPARTURE", minutes: stay.departure_minutes ?? stay.normal_minutes ?? 0 } as const;
  const stayDay = dayDifference(stay.arrival_date, date); // completed nights; arrival is zero
  if (stayDay <= 0 || date > stay.departure_date || stay.guest_cleaning_preference === "NONE") return { type: "NONE", minutes: 0 } as const;
  // Guest "every second day" replaces the category rhythm: regular clean on mornings 1, 3, 5… and no clean on the mornings in between.
  if (stay.guest_cleaning_preference === "EVERY_SECOND_DAY") {
    return stayDay % 2 === 1
      ? { type: "REGULAR", minutes: stay.normal_minutes ?? 0 } as const
      : { type: "NONE", minutes: 0 } as const;
  }
  // Regular (full) clean when the category schedule says so; otherwise express (short) clean
  const regular = stay.cleaning_frequency === "DAILY" // every day
    || stay.cleaning_frequency === "EVERY_SECOND_DAY" && stayDay % 2 === 0 // regular after nights 2, 4, 6, ...
    || stay.cleaning_frequency === "WEEKLY" && stayDay % 7 === 0 // regular after nights 7, 14, 21, ...
    || stay.cleaning_frequency === "ON_REQUEST" && (stay.cleaning_weekdays ?? []).includes(isoWeekday(date)); // only listed weekdays
  return regular
    ? { type: "REGULAR", minutes: stay.normal_minutes ?? 0 } as const
    : { type: "EXPRESS", minutes: stay.express_minutes ?? 0 } as const;
}

export function expectedCleaningFlags(stay: Parameters<typeof cleaningPlan>[0] & Pick<StayRow, "linen_frequency" | "linen_weekdays">, date: string) {
  const plan = cleaningPlan(stay, date);
  return {
    type: plan.type,
    isExpress: plan.type === "EXPRESS",
    linenChange: linenDueToday(stay, date),
    noService: plan.type === "NONE" && stay.guest_cleaning_preference === "NONE" && stay.arrival_date < date,
  };
}

export function linenDueToday(stay: Pick<StayRow, "arrival_date" | "departure_date" | "linen_frequency" | "linen_weekdays" | "guest_cleaning_preference">, date: string) {
  const stayDay = dayDifference(stay.arrival_date, date);
  if (stayDay <= 0 || date >= stay.departure_date || stay.guest_cleaning_preference === "NONE" || stay.guest_cleaning_preference === "EVERY_SECOND_DAY" && stayDay % 2 === 0) return false;
  return stay.linen_frequency === "DAILY"
    || stay.linen_frequency === "EVERY_SECOND_DAY" && stayDay % 2 === 0
    || stay.linen_frequency === "WEEKLY" && stayDay % 7 === 0
    || stay.linen_frequency === "ON_REQUEST" && (stay.linen_weekdays ?? []).includes(isoWeekday(date));
}

// Keep the permanent link when a cleaner was saved, but hand today's work only to someone who is still an active housekeeper and is not on vacation or time off that day.
export function permanentCleaner(assignedToId: string | null, activeIds: ReadonlySet<string>, awayIds: ReadonlySet<string> = new Set()) {
  const available = Boolean(assignedToId && activeIds.has(assignedToId) && !awayIds.has(assignedToId));
  return {
    assignedToId: available ? assignedToId : null,
    origin: assignedToId ? "PERMANENT" as const : "TODAY_ONLY" as const,
  };
}

// A past departure that is still not clean or inspected comes back as a departure clean.
// A guest already in the house keeps the normal stay rhythm. An arrival on the same day is pinned to the top.
export function carryOverDecision(input: {
  enabled: boolean;
  cleanliness: string | null;
  previousDepartureDate: string | null;
  workDate: string;
  todayArrival: string | null;
  todayDeparture: string | null;
}) {
  const none = { carry: false, pinToTop: false } as const;
  if (!input.enabled) return none;
  const previous = input.previousDepartureDate?.slice(0, 10) ?? "";
  if (!previous || previous >= input.workDate) return none;
  const cleanliness = input.cleanliness ?? "UNKNOWN";
  if (cleanliness === "CLEAN" || cleanliness === "INSPECTED") return none;
  const arrivedBefore = Boolean(input.todayArrival && input.todayArrival < input.workDate);
  const stillInHouse = Boolean(input.todayDeparture && input.todayDeparture > input.workDate);
  if (arrivedBefore && stillInHouse) return none;
  if (input.todayDeparture === input.workDate && arrivedBefore) return none;
  return { carry: true, pinToTop: input.todayArrival === input.workDate } as const;
}

// The dropdown belongs to the current stay. Departure day puts it back to Daily for the next guest.
// A same-day arrival does not keep the leaving guest's value; the stay query already picks the departure.
export function preferenceOnWorkDate(preference: string | null | undefined, departureDate: string, workDate: string) {
  if (workDate === departureDate) return "DAILY";
  return preference ?? "DAILY";
}

type CarryRow = { stay_id: string; room_id: string; departure_date: string; minutes: number; cleanliness: string | null; assigned_to_id: string | null };

// Keep leftover departure cleans that ASA no longer lists. Do not change cleanliness: dirty stays dirty, cleaning stays cleaning.
async function applyUnfinishedDepartureCarry(
  tx: Prisma.TransactionClient,
  hotelTenantId: string,
  workDate: string,
  stays: StayRow[],
  housekeepers: ReadonlySet<string>,
  away: ReadonlySet<string>,
  enabled: boolean,
  countedRooms: ReadonlySet<string>,
) {
  const todayByRoom = new Map(stays.map((stay) => [stay.room_id, stay]));
  const keep: string[] = [];
  let added = 0;
  if (enabled) {
    const rows = await tx.$queryRaw<CarryRow[]>`
      SELECT DISTINCT ON (s.room_id)
        s.id AS stay_id, s.room_id, s.departure_date::text AS departure_date,
        COALESCE(c.departure_minutes, c.normal_minutes, 0) AS minutes,
        COALESCE(o.cleanliness::text, 'UNKNOWN') AS cleanliness,
        p.assigned_to_id
      FROM reservation_room_stays s
      JOIN reservations v ON v.id=s.reservation_id AND v.hotel_tenant_id=s.hotel_tenant_id
      JOIN rooms r ON r.id=s.room_id AND r.hotel_tenant_id=s.hotel_tenant_id
      LEFT JOIN room_categories c ON c.id=r.category_id AND c.hotel_tenant_id=r.hotel_tenant_id
      LEFT JOIN room_operational_states o ON o.room_id=r.id AND o.hotel_tenant_id=r.hotel_tenant_id
      LEFT JOIN housekeeping_permanent_room_assignments p ON p.room_id=r.id AND p.hotel_tenant_id=r.hotel_tenant_id
      WHERE s.hotel_tenant_id=${hotelTenantId}::uuid
        AND s.departure_date < ${workDate}::date
        AND v.status NOT IN ('CANCELLED','NO_SHOW')
        AND r.is_active=true AND r.archived_at IS NULL
        AND r.number NOT IN (${excludedRoomNumbers})
        AND COALESCE(o.cleanliness::text, 'UNKNOWN') NOT IN ('CLEAN','INSPECTED')
      ORDER BY s.room_id, s.departure_date DESC, s.arrival_date DESC, s.id`;
    for (const row of rows) {
      const today = todayByRoom.get(row.room_id);
      const decision = carryOverDecision({
        enabled: true,
        cleanliness: row.cleanliness,
        previousDepartureDate: row.departure_date,
        workDate,
        todayArrival: today?.arrival_date ?? null,
        todayDeparture: today?.departure_date ?? null,
      });
      if (!decision.carry) continue;
      keep.push(row.room_id);
      const cleaner = permanentCleaner(row.assigned_to_id, housekeepers, away);
      const minutes = Number(row.minutes) || 0;
      await tx.$executeRaw`
        INSERT INTO housekeeping_room_assignments
          (id,hotel_tenant_id,work_date,room_id,assigned_to_id,reservation_stay_id,cleaning_type,assignment_origin,planned_minutes,carried_over,updated_at)
        VALUES (
          ${randomUUID()}::uuid, ${hotelTenantId}::uuid, ${workDate}::date, ${row.room_id}::uuid,
          ${cleaner.assignedToId}::uuid, ${row.stay_id}::uuid,
          'DEPARTURE'::"HousekeepingCleaningType",
          ${cleaner.origin}::"HousekeepingAssignmentOrigin",
          ${minutes}, true, NOW()
        )
        ON CONFLICT (hotel_tenant_id,work_date,room_id) DO UPDATE SET
          reservation_stay_id=EXCLUDED.reservation_stay_id,
          cleaning_type='DEPARTURE'::"HousekeepingCleaningType",
          planned_minutes=EXCLUDED.planned_minutes,
          carried_over=true,
          assigned_to_id=CASE
            WHEN housekeeping_room_assignments.assignment_origin='PERMANENT' THEN EXCLUDED.assigned_to_id
            ELSE housekeeping_room_assignments.assigned_to_id
          END,
          updated_at=NOW()`;
      if (!countedRooms.has(row.room_id)) added++;
    }
  }
  await deleteStaleCarryOvers(tx, hotelTenantId, workDate, keep);
  return added;
}

async function deleteStaleCarryOvers(tx: Prisma.TransactionClient, hotelTenantId: string, workDate: string, keepRoomIds: string[]) {
  const keep = keepRoomIds.length ? Prisma.sql`AND a.room_id NOT IN (${Prisma.join(keepRoomIds.map((id) => Prisma.sql`${id}::uuid`))})` : Prisma.empty;
  await tx.$executeRaw`
    DELETE FROM housekeeping_room_assignments a
    WHERE a.hotel_tenant_id=${hotelTenantId}::uuid AND a.work_date=${workDate}::date AND a.carried_over=true
      ${keep}
      AND NOT EXISTS (
        SELECT 1 FROM reservation_room_stays s
        JOIN reservations v ON v.id=s.reservation_id AND v.hotel_tenant_id=s.hotel_tenant_id
        WHERE s.room_id=a.room_id AND s.hotel_tenant_id=a.hotel_tenant_id
          AND ${workDate}::date BETWEEN s.arrival_date AND s.departure_date
          AND v.source_present=true AND v.status NOT IN ('CANCELLED','NO_SHOW')
      )`;
}

// Build/refresh one hotel's housekeeping plan for one local calendar day (idempotent)
export async function generateHotelDailyPlan(prisma: PrismaClient, hotelTenantId: string, workDate: string) {
  const runId = randomUUID(); // id for the housekeeping_daily_runs row we are about to write
  try {
    const [housekeepers, away] = await Promise.all([
      activeHousekeeperIds(prisma, hotelTenantId),
      loadAwayUserIds(prisma, hotelTenantId, workDate),
    ]);
    // All reads/writes below succeed together or roll back together. 120s max for a large hotel.
    return await prisma.$transaction(async (tx) => {
      // Lock this hotel+date run row so two cron starts cannot generate the same day at once
      await tx.$queryRaw<{ status: string }[]>`
        SELECT status FROM housekeeping_daily_runs
        WHERE hotel_tenant_id=${hotelTenantId}::uuid AND work_date=${workDate}::date
        FOR UPDATE`;
      // Create a RUNNING row, or reuse today's row if the command is retried
      await tx.$executeRaw`
        INSERT INTO housekeeping_daily_runs (id,hotel_tenant_id,work_date,status,started_at)
        VALUES (${runId}::uuid,${hotelTenantId}::uuid,${workDate}::date,'RUNNING',NOW())
        ON CONFLICT (hotel_tenant_id,work_date) DO UPDATE
        SET status='RUNNING', started_at=NOW(), finished_at=NULL, error_summary=NULL`;

      // Room/arrival checks belong to this work_date. Clear today's ticks so the new plan starts unchecked.
      // Older days stay in the table as history.
      await tx.$executeRaw`
        DELETE FROM housekeeping_checklist_completions
        WHERE hotel_tenant_id=${hotelTenantId}::uuid AND work_date=${workDate}::date`;

      // Clear daily guest-service flags on every run, including rooms without a current stay.
      // Urgency is independent of the automatically calculated Express cleaning type.
      await tx.roomOperationalState.updateMany({
        where: { hotelTenantId },
        data: {
          breakfastInRoom: false,
          isUrgent: false,
          doNotDisturb: false,
          noService: false,
          doNotDisturbUntil: null,
          noServiceUntil: null,
          isExpress: false,
          linenChange: false,
        },
      });

      // One stay per room: departure takes precedence over a same-day arrival.
      // Joins reservation (skip cancelled/no-show), room, category minutes/frequency, permanent cleaner.
      const stays = await tx.$queryRaw<StayRow[]>`
        SELECT DISTINCT ON (s.room_id)
          s.id AS stay_id, s.room_id, s.arrival_date::text, s.departure_date::text,
          c.normal_minutes, c.express_minutes, c.departure_minutes, c.cleaning_frequency, c.cleaning_weekdays,
          c.linen_frequency, c.linen_weekdays,
          p.assigned_to_id, o.guest_cleaning_preference
        FROM reservation_room_stays s
        JOIN reservations v ON v.id=s.reservation_id AND v.hotel_tenant_id=s.hotel_tenant_id
        JOIN rooms r ON r.id=s.room_id AND r.hotel_tenant_id=s.hotel_tenant_id
        LEFT JOIN room_categories c ON c.id=r.category_id AND c.hotel_tenant_id=r.hotel_tenant_id
        LEFT JOIN housekeeping_permanent_room_assignments p ON p.room_id=r.id AND p.hotel_tenant_id=r.hotel_tenant_id
        LEFT JOIN room_operational_states o ON o.room_id=r.id AND o.hotel_tenant_id=r.hotel_tenant_id
        WHERE s.hotel_tenant_id=${hotelTenantId}::uuid
          AND ${workDate}::date BETWEEN s.arrival_date AND s.departure_date
          AND v.source_present=true
          AND v.status NOT IN ('CANCELLED','NO_SHOW')
          AND r.is_active=true AND r.archived_at IS NULL
          AND r.number NOT IN (${excludedRoomNumbers})
        ORDER BY s.room_id, (s.departure_date=${workDate}::date) DESC, s.arrival_date DESC, s.id`;

      let roomsGenerated = 0;
      const countedRooms = new Set<string>();
      for (const stay of stays) {
        const plan = cleaningPlan(stay, workDate); // REGULAR / EXPRESS / DEPARTURE / NONE + planned minutes
        const linenChange = linenDueToday(stay, workDate);
        const preference = preferenceOnWorkDate(stay.guest_cleaning_preference, stay.departure_date, workDate);
        if (preference !== (stay.guest_cleaning_preference ?? "DAILY")) {
          await tx.roomOperationalState.updateMany({
            where: { hotelTenantId, roomId: stay.room_id },
            data: { guestCleaningPreference: preference },
          });
        }
        // Insert today's room assignment, or update stay/type/minutes if it already exists.
        // If origin is PERMANENT, also refresh the cleaner; if TODAY_ONLY, keep the person already assigned.
        // A saved cleaner who is no longer an active housekeeper, or who is on vacation or time off today, stays on the permanent row, but today's room is left open.
        const cleaner = permanentCleaner(stay.assigned_to_id, housekeepers, away);
        await tx.$executeRaw`
          INSERT INTO housekeeping_room_assignments
            (id,hotel_tenant_id,work_date,room_id,assigned_to_id,reservation_stay_id,cleaning_type,assignment_origin,planned_minutes,updated_at)
          VALUES (
            ${randomUUID()}::uuid, ${hotelTenantId}::uuid, ${workDate}::date, ${stay.room_id}::uuid,
            ${cleaner.assignedToId}::uuid, ${stay.stay_id}::uuid,
            ${plan.type}::"HousekeepingCleaningType",
            ${cleaner.origin}::"HousekeepingAssignmentOrigin",
            ${plan.minutes}, NOW()
          )
          ON CONFLICT (hotel_tenant_id,work_date,room_id) DO UPDATE SET
            reservation_stay_id=EXCLUDED.reservation_stay_id,
            cleaning_type=EXCLUDED.cleaning_type,
            planned_minutes=EXCLUDED.planned_minutes,
            carried_over=false,
            assigned_to_id=CASE
              WHEN housekeeping_room_assignments.assignment_origin='PERMANENT' THEN EXCLUDED.assigned_to_id
              ELSE housekeeping_room_assignments.assigned_to_id
            END,
            updated_at=NOW()`;

        if (plan.type === "NONE") {
          // Preserve responsibility without inventing cleaning work or changing cleanliness.
          await tx.roomOperationalState.updateMany({
            where: { hotelTenantId, roomId: stay.room_id },
            data: { noService: stay.guest_cleaning_preference === "NONE" && stay.arrival_date < workDate },
          });
          continue;
        }
        roomsGenerated++;
        countedRooms.add(stay.room_id);

        // Every daily run: occupied rooms become DIRTY. Express = dirty + ⚡ (is_express), regular = dirty only.
        await tx.$executeRaw`
          INSERT INTO room_operational_states (id,hotel_tenant_id,room_id,cleanliness,is_express,linen_change,updated_at)
          VALUES (${randomUUID()}::uuid,${hotelTenantId}::uuid,${stay.room_id}::uuid,'DIRTY',${plan.type === "EXPRESS"},${linenChange},NOW())
          ON CONFLICT (hotel_tenant_id,room_id) DO UPDATE
          SET cleanliness='DIRTY', is_express=EXCLUDED.is_express, linen_change=EXCLUDED.linen_change, updated_at=NOW()`;
      }

      const [setting] = await tx.$queryRaw<Array<{ carry_over_unfinished_departures: boolean }>>`
        SELECT carry_over_unfinished_departures FROM hotel_tenants WHERE id=${hotelTenantId}::uuid`;
      roomsGenerated += await applyUnfinishedDepartureCarry(tx, hotelTenantId, workDate, stays, housekeepers, away, setting?.carry_over_unfinished_departures !== false, countedRooms);

      // Permanent extra jobs (not rooms): default assignee + minutes + a description snapshot
      const extras = await tx.$queryRaw<{ extra_job_id: string; assigned_to_id: string; minutes: number; description: string }[]>`
        SELECT p.extra_job_id, p.assigned_to_id, e.minutes,
          COALESCE(NULLIF(e.description_en,''), NULLIF(e.description_de,''), e.description_it, '') AS description
        FROM housekeeping_permanent_extra_job_assignments p
        JOIN extra_jobs e ON e.id=p.extra_job_id AND e.hotel_tenant_id=p.hotel_tenant_id
        WHERE p.hotel_tenant_id=${hotelTenantId}::uuid`;

      let extrasGenerated = 0;
      for (const extra of extras) {
        if (!housekeepers.has(extra.assigned_to_id) || away.has(extra.assigned_to_id)) continue;
        extrasGenerated++;
        // Copy each permanent extra onto today's plan; update minutes/description if the row already exists
        await tx.$executeRaw`
          INSERT INTO housekeeping_extra_job_assignments
            (id,hotel_tenant_id,work_date,extra_job_id,assigned_to_id,planned_minutes,assignment_origin,description_snapshot,updated_at)
          VALUES (
            ${randomUUID()}::uuid, ${hotelTenantId}::uuid, ${workDate}::date,
            ${extra.extra_job_id}::uuid, ${extra.assigned_to_id}::uuid, ${extra.minutes},
            'PERMANENT', ${extra.description}, NOW()
          )
          ON CONFLICT (hotel_tenant_id,work_date,extra_job_id,assigned_to_id) DO UPDATE SET
            planned_minutes=EXCLUDED.planned_minutes,
            description_snapshot=EXCLUDED.description_snapshot,
            updated_at=NOW()`;
      }

      // Drop open work already copied to someone who is no longer an active housekeeper.
      // Finished rows stay so the report still shows work that was actually done.
      await clearInactiveAssignments(tx, hotelTenantId, workDate, [...housekeepers]);
      // Open work already copied onto someone who is now on vacation or time off goes back to unassigned.
      // Finished rows stay so the report still shows work that was actually done. The permanent link is unchanged.
      await clearAwayAssignments(tx, hotelTenantId, workDate, [...away]);

      // Mark this hotel+date run finished and store how many rooms/extras were generated
      await tx.$executeRaw`
        UPDATE housekeeping_daily_runs
        SET status='SUCCEEDED', rooms_generated=${roomsGenerated}, extras_generated=${extrasGenerated}, finished_at=NOW()
        WHERE hotel_tenant_id=${hotelTenantId}::uuid AND work_date=${workDate}::date`;

      return { rooms: roomsGenerated, extras: extrasGenerated }; // logged as JSON by the CLI script
    }, { timeout: 120_000 });
  } catch (error) {
    await recordFailure(prisma, hotelTenantId, workDate, error); // write FAILED outside the rolled-back transaction
    throw error; // let the script print the error and exit non-zero
  }
}

async function clearAwayAssignments(tx: Pick<PrismaClient, "$executeRaw">, hotelTenantId: string, workDate: string, awayIds: string[]) {
  if (awayIds.length === 0) return;
  const ids = Prisma.join(awayIds.map((id) => Prisma.sql`${id}::uuid`));
  await tx.$executeRaw`
    UPDATE housekeeping_room_assignments
    SET assigned_to_id=NULL, updated_at=NOW()
    WHERE hotel_tenant_id=${hotelTenantId}::uuid AND work_date=${workDate}::date AND completed_at IS NULL
      AND assigned_to_id IN (${ids})`;
  await tx.$executeRaw`
    DELETE FROM housekeeping_extra_job_assignments
    WHERE hotel_tenant_id=${hotelTenantId}::uuid AND work_date=${workDate}::date AND completed_at IS NULL
      AND assigned_to_id IN (${ids})`;
}

async function clearInactiveAssignments(tx: Pick<PrismaClient, "$executeRaw">, hotelTenantId: string, workDate: string, activeIds: string[]) {
  if (activeIds.length === 0) {
    await tx.$executeRaw`
      DELETE FROM housekeeping_extra_job_assignments
      WHERE hotel_tenant_id=${hotelTenantId}::uuid AND work_date=${workDate}::date AND completed_at IS NULL`;
    await tx.$executeRaw`
      UPDATE housekeeping_room_assignments
      SET assigned_to_id=NULL, updated_at=NOW()
      WHERE hotel_tenant_id=${hotelTenantId}::uuid AND work_date=${workDate}::date AND completed_at IS NULL AND assigned_to_id IS NOT NULL`;
    return;
  }
  const ids = Prisma.join(activeIds.map((id) => Prisma.sql`${id}::uuid`));
  await tx.$executeRaw`
    DELETE FROM housekeeping_extra_job_assignments
    WHERE hotel_tenant_id=${hotelTenantId}::uuid AND work_date=${workDate}::date AND completed_at IS NULL
      AND assigned_to_id NOT IN (${ids})`;
  await tx.$executeRaw`
    UPDATE housekeeping_room_assignments
    SET assigned_to_id=NULL, updated_at=NOW()
    WHERE hotel_tenant_id=${hotelTenantId}::uuid AND work_date=${workDate}::date AND completed_at IS NULL
      AND assigned_to_id IS NOT NULL AND assigned_to_id NOT IN (${ids})`;
}

// Persist a FAILED daily-run row after the transaction rolled back (so cron/logs can see it)
async function recordFailure(prisma: PrismaClient, hotelTenantId: string, workDate: string, error: unknown) {
  const message = error instanceof Error ? error.message.slice(0, 2000) : "Daily plan generation failed"; // cap length for the column
  await prisma.$executeRaw`
    INSERT INTO housekeeping_daily_runs (id,hotel_tenant_id,work_date,status,error_summary,finished_at)
    VALUES (${randomUUID()}::uuid,${hotelTenantId}::uuid,${workDate}::date,'FAILED',${message},NOW())
    ON CONFLICT (hotel_tenant_id,work_date) DO UPDATE
    SET status='FAILED', error_summary=EXCLUDED.error_summary, finished_at=NOW()`;
}
