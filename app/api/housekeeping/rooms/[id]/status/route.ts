import { randomUUID } from "node:crypto";
import { Prisma } from "../../../../../../app/generated/prisma/client";
import { recordAuditLog } from "../../../../../../lib/audit/audit-service";
import { hotelTimeZone } from "../../../../../../lib/hotel/clock";
import { housekeepingAccess } from "../../../../../../lib/housekeeping/access";
import { canMutateRoomState } from "../../../../../../lib/housekeeping/room-access-policy";
import { assignmentCompletionForCleanliness, noServiceAfterSave } from "../../../../../../lib/housekeeping/room-flags";
import { getSessionUserId } from "../../../../../../lib/auth/session";
import { PSEUDO_ROOM_NUMBERS } from "../../../../../../lib/housekeeping/pseudo-rooms";
import { prisma } from "../../../../../../lib/prisma";

type Context = { params: Promise<{ id: string }> };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const cleanliness = { unassigned: "UNKNOWN", dirty: "DIRTY", cleaning: "CLEANING", clean: "CLEAN", inspected: "INSPECTED", inspectionInProgress: "CLEANING", noCleaningDesired: "DIRTY" } as const;

function hotelDate(timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts();
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

async function actor() {
  const id = await getSessionUserId();
  if (!id) return null;
  const user = await prisma.user.findFirst({ where: { id, isActive: true, isDeleted: false }, select: { id: true, hotelTenantId: true, role: true, hotelTenant: { select: { timeZone: true } } } });
  if (!user) return null;
  const access = await housekeepingAccess({ id: user.id, hotel_tenant_id: user.hotelTenantId, role: user.role });
  return access.board ? { user, access } : null;
}

export async function PATCH(request: Request, context: Context) {
  const current = await actor();
  const { id: roomId } = await context.params;
  if (!current) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
  const { user, access } = current;
  if (!uuid.test(roomId)) return Response.json({ error: "INVALID_ROOM_ID" }, { status: 400 });
  const body = await request.json().catch(() => null) as { status?: unknown; breakfastInRoom?: unknown; doNotDisturb?: unknown; noService?: unknown; isUrgent?: unknown; guestCleaningPreference?: unknown } | null;
  const hasStatus = body?.status !== undefined;
  const status = typeof body?.status === "string" && body.status in cleanliness ? body.status as keyof typeof cleanliness : null;
  const changesGuestCleaningPreference = body !== null && Object.hasOwn(body, "guestCleaningPreference");
  if ((hasStatus && !status) || typeof body?.breakfastInRoom !== "boolean" || typeof body?.doNotDisturb !== "boolean" || typeof body?.noService !== "boolean" || (body?.isUrgent !== undefined && typeof body.isUrgent !== "boolean")) return Response.json({ error: "INVALID_FIELDS" }, { status: 400 });
  if (!canMutateRoomState({ isAdmin: access.admin, status, changesGuestCleaningPreference })) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
  if (changesGuestCleaningPreference && (typeof body?.guestCleaningPreference !== "string" || !["DAILY", "EVERY_SECOND_DAY", "AS_NEEDED", "NONE"].includes(body.guestCleaningPreference))) return Response.json({ error: "INVALID_FIELDS" }, { status: 400 });
  let workDate: string;
  try { workDate = hotelDate(hotelTimeZone(user.hotelTenant.timeZone)); } catch { return Response.json({ error: "INVALID_HOTEL_TIME_ZONE" }, { status: 500 }); }
  const room = await prisma.room.findFirst({
    where: { id: roomId, hotelTenantId: user.hotelTenantId, isActive: true, archivedAt: null, number: { notIn: [...PSEUDO_ROOM_NUMBERS] } },
    select: { id: true, number: true, roomOperationalStateRecords: { take: 1, select: { cleanliness: true, guestCleaningPreference: true } } },
  });
  if (!room) return Response.json({ error: "NOT_FOUND" }, { status: 404 });
  const target = status ? cleanliness[status] : room.roomOperationalStateRecords[0]?.cleanliness ?? "UNKNOWN";
  const previousPreference = room.roomOperationalStateRecords[0]?.guestCleaningPreference;
  const noService = noServiceAfterSave({
    status,
    checkbox: body.noService,
    previousPreference,
    nextPreference: typeof body.guestCleaningPreference === "string" ? body.guestCleaningPreference : null,
  });
  await prisma.$transaction(async (tx) => {
    const before = await tx.roomOperationalState.findFirst({ where: { hotelTenantId: user.hotelTenantId, roomId: room.id }, select: { cleanliness: true, breakfastInRoom: true, doNotDisturb: true, noService: true, isUrgent: true, guestCleaningPreference: true } });
    await tx.$executeRaw`INSERT INTO room_operational_states (id,hotel_tenant_id,room_id,cleanliness,breakfast_in_room,do_not_disturb,no_service,is_urgent,guest_cleaning_preference,last_cleaned_at,updated_at)
      VALUES (${randomUUID()}::uuid,${user.hotelTenantId}::uuid,${room.id}::uuid,${target}::"RoomCleanliness",${body.breakfastInRoom},${body.doNotDisturb},${noService},${body.isUrgent ?? false},${body.guestCleaningPreference ?? "DAILY"},${target === "CLEAN" ? new Date() : null},NOW())
      ON CONFLICT (hotel_tenant_id,room_id) DO UPDATE SET cleanliness=EXCLUDED.cleanliness,breakfast_in_room=EXCLUDED.breakfast_in_room,do_not_disturb=EXCLUDED.do_not_disturb,no_service=EXCLUDED.no_service,is_urgent=COALESCE(${body.isUrgent ?? null}::boolean,room_operational_states.is_urgent),
      guest_cleaning_preference=COALESCE(${body.guestCleaningPreference ?? null}::text,room_operational_states.guest_cleaning_preference),
      last_cleaned_at=CASE WHEN EXCLUDED.cleanliness='CLEAN' THEN NOW() ELSE room_operational_states.last_cleaned_at END,updated_at=NOW()`;
    const completion = assignmentCompletionForCleanliness(target);
    if (completion === "finished") await tx.$executeRaw`UPDATE housekeeping_room_assignments SET completed_at=COALESCE(completed_at,NOW()),updated_at=NOW()
      WHERE hotel_tenant_id=${user.hotelTenantId}::uuid AND room_id=${room.id}::uuid AND work_date=${workDate}::date AND completed_at IS NULL`;
    else if (completion === "open") await tx.$executeRaw`UPDATE housekeeping_room_assignments SET completed_at=NULL,updated_at=NOW()
      WHERE hotel_tenant_id=${user.hotelTenantId}::uuid AND room_id=${room.id}::uuid AND work_date=${workDate}::date AND completed_at IS NOT NULL`;
    await recordAuditLog(tx, { module: "housekeeping", hotelTenantId: user.hotelTenantId, actorId: user.id, action: "STATUS_CHANGE", entityType: "ROOM", entityId: room.id, changes: { roomNumber: room.number, workDate, before, after: { cleanliness: target, breakfastInRoom: body.breakfastInRoom, doNotDisturb: body.doNotDisturb, noService, isUrgent: body.isUrgent ?? before?.isUrgent ?? false, guestCleaningPreference: body.guestCleaningPreference ?? before?.guestCleaningPreference ?? "DAILY" }, assignmentCompleted: completion === "finished" } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  return Response.json({ success: true, status });
}
