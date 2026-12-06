import { recordAuditLog } from "../../../../lib/audit/audit-service";
import { housekeepingAccess } from "../../../../lib/housekeeping/access";
import { getSessionUserId } from "../../../../lib/auth/session";
import { prisma } from "../../../../lib/prisma";

async function actor() {
  const id = await getSessionUserId();
  if (!id) return null;
  const user = await prisma.user.findFirst({ where: { id, isActive: true, isDeleted: false }, select: { id: true, hotelTenantId: true, role: true } });
  if (!user) return null;
  return (await housekeepingAccess({ id: user.id, hotel_tenant_id: user.hotelTenantId, role: user.role })).admin ? user : null;
}

export async function GET() {
  const user = await actor();
  if (!user) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
  const hotel = await prisma.hotelTenant.findUnique({ where: { id: user.hotelTenantId }, select: { carryOverUnfinishedDepartures: true } });
  return Response.json({ enabled: hotel?.carryOverUnfinishedDepartures ?? true }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
  const user = await actor();
  if (!user) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
  const body = await request.json().catch(() => null) as { enabled?: unknown } | null;
  if (typeof body?.enabled !== "boolean") return Response.json({ error: "INVALID_FIELDS" }, { status: 400 });
  const enabled = body.enabled;
  await prisma.$transaction(async (tx) => {
    await tx.hotelTenant.update({ where: { id: user.hotelTenantId }, data: { carryOverUnfinishedDepartures: enabled } });
    await recordAuditLog(tx, { module: "housekeeping", hotelTenantId: user.hotelTenantId, actorId: user.id, action: "UPDATE", entityType: "HOTEL", entityId: user.hotelTenantId, changes: { carryOverUnfinishedDepartures: enabled } });
  });
  return Response.json({ enabled });
}
