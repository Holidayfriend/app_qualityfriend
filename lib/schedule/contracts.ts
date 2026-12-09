import "server-only";

import { recordAuditLog } from "../audit/audit-service";
import { prisma } from "../prisma";
import type { ScheduleActor } from "./access";
import { parseContractDays, parseContractHours } from "./contract-fields";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function saveScheduleContracts(actor: ScheduleActor, rows: unknown) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 500) return { error: "INVALID_CONTRACT" as const };
  const unique = new Map<string, { userId: string; days: number | null; hours: number | null }>();
  for (const item of rows) {
    if (!item || typeof item !== "object") return { error: "INVALID_CONTRACT" as const };
    const row = item as { userId?: unknown; days?: unknown; hours?: unknown };
    if (typeof row.userId !== "string" || !UUID.test(row.userId)) return { error: "INVALID_CONTRACT" as const };
    const days = parseContractDays(row.days);
    const hours = parseContractHours(row.hours);
    if (days === "invalid" || hours === "invalid") return { error: "INVALID_CONTRACT" as const };
    unique.set(row.userId, { userId: row.userId, days, hours });
  }
  const pending = [...unique.values()];
  const users = await prisma.user.findMany({
    where: { hotelTenantId: actor.hotel_tenant_id, id: { in: pending.map((row) => row.userId) }, isActive: true, isDeleted: false, isEmployee: true },
    select: { id: true },
  });
  if (users.length !== pending.length) return { error: "INVALID_CONTRACT" as const };

  await prisma.$transaction(async (tx) => {
    for (const row of pending) {
      await tx.user.updateMany({
        where: { id: row.userId, hotelTenantId: actor.hotel_tenant_id, isActive: true, isDeleted: false, isEmployee: true },
        data: {
          contractDaysPerWeek: row.days,
          contractHoursPerWeek: row.hours == null ? null : row.hours.toFixed(2),
        },
      });
    }
    await recordAuditLog(tx, {
      module: "schedule",
      hotelTenantId: actor.hotel_tenant_id,
      actorId: actor.id,
      action: "UPDATE",
      entityType: "USER",
      entityId: actor.id,
      changes: { after: { title: `${pending.length} schedule contracts` } },
    });
  });
  return { contracts: pending };
}
