import { NextResponse } from "next/server";
import { accessibleModules } from "../../../lib/auth/module-access";
import { getSessionUserId } from "../../../lib/auth/session";
import { prisma } from "../../../lib/prisma";
import { checkInDates, daysAheadList, medianPrices, scrapeDatesForHorizon } from "../../../lib/competitors/scrape";
import { RATE_DAYS, importedRateDates } from "../../../lib/revenue/own-rates";
import { listForecastNarrative } from "../../../lib/revenue/narratives";
import { hasTrustedOrigin } from "../../../lib/security/request-origin";

async function actor() {
  const id = await getSessionUserId();
  if (!id) return null;
  const user = await prisma.user.findFirst({
    where: { id, isActive: true, isDeleted: false, hotelTenant: { isActive: true, subscriptionStatus: { in: ["ACTIVE", "COMPED"] } } },
    select: { id: true, hotelTenantId: true, role: true },
  });
  if (!user) return null;
  const modules = await accessibleModules({ id: user.id, hotel_tenant_id: user.hotelTenantId, role: user.role });
  if (!modules.includes("competitors")) return null;
  return user;
}

function amount(value: unknown) {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function distance(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return amount((value as { distKm?: unknown }).distKm);
}

type DailyRow = { date: string; minPrice: number | null; maxPrice: number | null; adr: number | null; soldOut: boolean };

// Per-day prices saved by the last scrape (today onwards). ADR = bookable quoted price; sold-out nights are marked.
function dailyPrices(mentions: unknown, horizonDays = 14, allowed: Set<string> | null = null): DailyRow[] {
  if (!Array.isArray(mentions)) return [];
  const today = new Date().toISOString().slice(0, 10);
  return mentions.flatMap((entry): DailyRow[] => {
    if (!entry || typeof entry !== "object") return [];
    const item = entry as { date?: unknown; price?: unknown; minPrice?: unknown; maxPrice?: unknown; soldOut?: unknown };
    if (typeof item.date !== "string" || item.date < today) return [];
    if (allowed && !allowed.has(item.date)) return [];
    if (item.soldOut === true) return [{ date: item.date, minPrice: null, maxPrice: null, adr: null, soldOut: true }];
    const price = amount(item.minPrice ?? item.price);
    if (price === null) return [];
    return [{ date: item.date, minPrice: price, maxPrice: amount(item.maxPrice ?? item.price) ?? price, adr: price, soldOut: false }];
  }).sort((a, b) => a.date.localeCompare(b.date)).slice(0, Math.max(14, horizonDays));
}

export async function GET() {
  const current = await actor();
  if (!current) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });

  const settings = await prisma.competitorSettings.findUnique({
    where: { hotelTenantId: current.hotelTenantId },
    select: { locationCode: true, priceHorizonDays: true },
  });
  if (!settings?.locationCode) {
    const narrative = await listForecastNarrative(prisma, current.hotelTenantId);
    return NextResponse.json({ hotels: [], summary: narrative.competitor });
  }

  const rows = await prisma.competitor.findMany({
    where: { hotelTenantId: current.hotelTenantId, locationKey: String(settings.locationCode) },
    orderBy: [{ bestValueRank: "asc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      rating: true,
      reviewCount: true,
      minPrice: true,
      maxPrice: true,
      adr: true,
      accommodationType: true,
      url: true,
      mentions: true,
      rawPayload: true,
      lastFetchedAt: true,
    },
  });

  const narrative = await listForecastNarrative(prisma, current.hotelTenantId);
  const horizon = settings.priceHorizonDays ?? 14;
  const horizonDates = checkInDates(new Date(), daysAheadList(horizon)).map((stay) => stay.date);
  const windowEnd = horizonDates[Math.min(horizonDates.length, RATE_DAYS) - 1];
  const ownDates = horizonDates.length && windowEnd ? await importedRateDates(prisma, current.hotelTenantId, horizonDates[0], windowEnd) : [];
  const allowed = new Set(scrapeDatesForHorizon(horizonDates, ownDates, RATE_DAYS));
  // Our own hotel is not a competitor, so it is left out of this list.
  return NextResponse.json({
    summary: narrative.competitor,
    hotels: rows.filter((row) => !row.name.startsWith("[OWN HOTEL] ")).map((row) => {
      const stars = Number(row.accommodationType);
      const daily = dailyPrices(row.mentions, horizon, allowed);
      const bookable = daily.flatMap((day) => (day.adr == null ? [] : [day.adr]));
      // Min / max = lowest and highest bookable night; ADR = median of those nights.
      return {
        id: row.id,
        name: row.name,
        own: false,
        rating: row.rating,
        reviewCount: row.reviewCount,
        minPrice: bookable.length ? Math.min(...bookable) : amount(row.minPrice),
        maxPrice: bookable.length ? Math.max(...bookable) : amount(row.maxPrice),
        adr: medianPrices(bookable) ?? amount(row.adr),
        url: row.url ?? "",
        stars: Number.isInteger(stars) && stars > 0 ? Math.min(stars, 5) : null,
        distanceKm: distance(row.rawPayload),
        daily,
        fetchedAt: row.lastFetchedAt.toISOString(),
      };
    }),
  });
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function optionalNumber(value: unknown) {
  if (value === "" || value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(String(value).trim().replace(",", "."));
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return parsed;
}

export async function POST(request: Request) {
  if (!hasTrustedOrigin(request)) return NextResponse.json({ error: "FORBIDDEN_ORIGIN" }, { status: 403 });
  const current = await actor();
  if (!current) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const name = text(body?.name);
  const url = text(body?.url);
  const adr = optionalNumber(body?.adr);
  const distanceKm = optionalNumber(body?.distanceKm);
  if (!name || adr === undefined || distanceKm === undefined) return NextResponse.json({ error: "INVALID_FIELDS" }, { status: 400 });

  const settings = await prisma.competitorSettings.findUnique({
    where: { hotelTenantId: current.hotelTenantId },
    select: { locationCode: true },
  });
  if (!settings?.locationCode) return NextResponse.json({ error: "MISSING_LOCATION_ID" }, { status: 400 });

  const created = await prisma.competitor.create({
    data: {
      hotelTenantId: current.hotelTenantId,
      locationKey: String(settings.locationCode),
      externalKey: `manual-${crypto.randomUUID()}`,
      name,
      url: url || null,
      adr,
      rawPayload: { distKm: distanceKm, manual: true },
      lastFetchedAt: new Date(),
    },
    select: { id: true },
  });
  return NextResponse.json({ id: created.id });
}
