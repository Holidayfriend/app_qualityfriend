import { accessibleModules } from "../../../../lib/auth/module-access";
import { getSessionUserId } from "../../../../lib/auth/session";
import { listNightlyForecast, parseForecastRange } from "../../../../lib/forecast/nights";
import { hotelLocalIso } from "../../../../lib/hotel/clock";
import { prisma } from "../../../../lib/prisma";

export const runtime = "nodejs";

const json = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  const id = await getSessionUserId();
  if (!id) return json({ error: "UNAUTHENTICATED" }, 401);
  const user = await prisma.user.findFirst({
    where: { id, isActive: true, isDeleted: false, hotelTenant: { isActive: true, subscriptionStatus: { in: ["ACTIVE", "COMPED"] } } },
    select: { id: true, hotelTenantId: true, role: true, hotelTenant: { select: { timeZone: true } } },
  });
  if (!user) return json({ error: "UNAUTHENTICATED" }, 401);
  const modules = await accessibleModules({ id: user.id, hotel_tenant_id: user.hotelTenantId, role: user.role });
  if (!modules.includes("revenue")) return json({ error: "FORBIDDEN" }, 403);

  const today = hotelLocalIso(user.hotelTenant.timeZone);
  const url = new URL(request.url);
  const range = parseForecastRange(url.searchParams.get("from"), url.searchParams.get("to"), today);
  if (!range) return json({ error: "INVALID_RANGE" }, 400);
  return json(await listNightlyForecast(prisma, user.hotelTenantId, today, range));
}
