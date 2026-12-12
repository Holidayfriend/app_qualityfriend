import type { PrismaClient } from "../../app/generated/prisma/client";
import { PSEUDO_ROOM_NUMBERS } from "../housekeeping/pseudo-rooms";

export const OWN_HOTEL_PREFIX = "[OWN HOTEL] ";

function num(value: unknown) {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

// A night the hotel is selling: it has its own imported rate. No rate means the hotel is closed.
export function stayIsOpen(own: number | null | undefined) {
  return typeof own === "number" && Number.isFinite(own) && own > 0;
}

// When this hotel has own rates, nights without one are closed and drop out of the window.
// A hotel with no imported rates keeps every date, so a missing file is not treated as a closure.
export function openDatesInWindow(dates: string[], ownByDate: ReadonlyMap<string, number | null>) {
  const hasOwn = [...ownByDate.values()].some((price) => stayIsOpen(price));
  if (!hasOwn) return dates;
  return dates.filter((date) => stayIsOpen(ownByDate.get(date)));
}

export function mean(values: Array<number | null | undefined>) {
  const amounts = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (!amounts.length) return null;
  return round2(amounts.reduce((sum, value) => sum + value, 0) / amounts.length);
}

// Middle value (average of the two middle ones for an even count). Outliers do not pull it the way a mean does.
export function median(values: Array<number | null | undefined>) {
  const amounts = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value)).sort((a, b) => a - b);
  if (!amounts.length) return null;
  const middle = Math.floor(amounts.length / 2);
  return round2(amounts.length % 2 ? amounts[middle] : (amounts[middle - 1] + amounts[middle]) / 2);
}

// A competitor's saved per-date prices (written by "Update prices") -> bookable price per date.
// Uses minPrice / price only. Does not average with the struck-through max. Skips sold-out nights.
export function dailyFromMentions(mentions: unknown, dates: Set<string>) {
  const result = new Map<string, number>();
  if (!Array.isArray(mentions)) return result;
  for (const entry of mentions) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as { date?: unknown; price?: unknown; minPrice?: unknown; soldOut?: unknown };
    if (typeof item.date !== "string" || !dates.has(item.date)) continue;
    if (item.soldOut === true) continue;
    const price = num(item.minPrice ?? item.price);
    if (price !== null && price > 0) result.set(item.date, price);
  }
  return result;
}

// Stay dates where the scrape marked the hotel sold out (searched that night, no bookable quote).
export function soldOutFromMentions(mentions: unknown, dates: Set<string>) {
  const result = new Set<string>();
  if (!Array.isArray(mentions)) return result;
  for (const entry of mentions) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as { date?: unknown; soldOut?: unknown };
    if (typeof item.date === "string" && dates.has(item.date) && item.soldOut === true) result.add(item.date);
  }
  return result;
}

// Our price for one night: the average over the room categories, weighted by how many rooms each has.
export function weightedPrice(items: Array<{ price: number | null; weight: number }>) {
  const priced = items.filter((item): item is { price: number; weight: number } => item.price !== null);
  if (!priced.length) return null;
  const weights = priced.map((item) => (item.weight > 0 ? item.weight : 1));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return round2(priced.reduce((sum, item, index) => sum + item.price * weights[index], 0) / total);
}

// Competitor level for one date: only hotels with a real bookable price that night.
// Days with no scrape price stay empty (no fill from another night's ADR). Sold-out is counted separately.
export function competitorsOnDate(
  competitors: Array<{ days: Map<string, number>; soldOut?: Set<string> }>,
  date: string,
) {
  const actual: number[] = [];
  let soldOut = 0;
  for (const competitor of competitors) {
    const price = competitor.days.get(date);
    if (price !== undefined) actual.push(price);
    else if (competitor.soldOut?.has(date)) soldOut += 1;
  }
  return {
    avg: median(actual),
    low: actual.length ? Math.min(...actual) : null,
    high: actual.length ? Math.max(...actual) : null,
    count: actual.length,
    priced: actual.length,
    soldOut,
  };
}

export type DayMarket = {
  own: number | null;
  competitorAvg: number | null;
  competitorLow: number | null;
  competitorHigh: number | null;
  // Hotels in the average, and how many of them had a real price on that date.
  competitorCount: number;
  competitorPriced: number;
  competitorSoldOut: number;
};

export type MarketPrices = {
  hasOwn: boolean;
  hasCompetitors: boolean;
  days: Map<string, DayMarket>;
  // Our average price per room category over the dates (EZ has no 2-person price, so its 1-person price is used).
  categories: Map<string, number>;
  // Our imported price per category and date (same figures as the My prices page).
  categoryDaily: Map<string, Array<{ date: string; price: number }>>;
  competitorAverage: number | null;
  competitors: Array<{ name: string; distanceKm: number | null; rating: number | null; reviewCount: number | null; averageRate: number | null; daysWithPrice: number; daysSoldOut: number }>;
};

// Our imported prices (own_room_rates) and the competitors' per-date prices for the given dates.
export async function loadMarketPrices(prisma: PrismaClient, hotelTenantId: string, dates: string[]): Promise<MarketPrices> {
  const dateSet = new Set(dates);
  const first = new Date(`${dates[0]}T00:00:00.000Z`);
  const last = new Date(`${dates[dates.length - 1]}T00:00:00.000Z`);
  const [settings, rates, roomCounts] = await Promise.all([
    prisma.competitorSettings.findUnique({ where: { hotelTenantId }, select: { locationCode: true } }),
    prisma.ownRoomRate.findMany({
      where: { hotelTenantId, rateDate: { gte: first, lte: last } },
      select: { categoryId: true, rateDate: true, roomPrice2Adults: true, pricePerPerson1: true },
    }),
    prisma.room.groupBy({ by: ["categoryId"], where: { hotelTenantId, isActive: true, archivedAt: null, number: { notIn: [...PSEUDO_ROOM_NUMBERS] } }, _count: { _all: true } }),
  ]);
  const rooms = new Map(roomCounts.flatMap((row) => (row.categoryId ? [[row.categoryId, row._count._all] as const] : [])));

  const rows = settings?.locationCode == null ? [] : await prisma.competitor.findMany({
    where: { hotelTenantId, locationKey: String(settings.locationCode) },
    select: { name: true, mentions: true, rating: true, reviewCount: true, rawPayload: true },
  });
  const competitors = rows.filter((row) => !row.name.startsWith(OWN_HOTEL_PREFIX)).map((row) => ({
    name: row.name,
    rating: row.rating,
    reviewCount: row.reviewCount,
    distanceKm: row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload) ? num((row.rawPayload as { distKm?: unknown }).distKm) : null,
    days: dailyFromMentions(row.mentions, dateSet),
    soldOut: soldOutFromMentions(row.mentions, dateSet),
  }));

  const ownByDate = new Map<string, Array<{ price: number | null; weight: number }>>();
  const byCategory = new Map<string, Array<{ date: string; price: number }>>();
  for (const rate of rates) {
    const date = rate.rateDate.toISOString().slice(0, 10);
    const room2 = num(rate.roomPrice2Adults);
    const list = ownByDate.get(date) ?? [];
    list.push({ price: room2, weight: rooms.get(rate.categoryId) ?? 1 });
    ownByDate.set(date, list);
    const single = num(rate.pricePerPerson1);
    const price = room2 ?? single;
    if (price !== null) byCategory.set(rate.categoryId, [...(byCategory.get(rate.categoryId) ?? []), { date, price }]);
  }
  for (const list of byCategory.values()) list.sort((a, b) => a.date.localeCompare(b.date));

  const days = new Map<string, DayMarket>();
  for (const date of dates) {
    const market = competitorsOnDate(competitors, date);
    days.set(date, {
      own: weightedPrice(ownByDate.get(date) ?? []),
      competitorAvg: market.avg,
      competitorLow: market.low,
      competitorHigh: market.high,
      competitorCount: market.count,
      competitorPriced: market.priced,
      competitorSoldOut: market.soldOut,
    });
  }
  const hasOwn = [...days.values()].some((day) => stayIsOpen(day.own));
  const openDates = new Set(openDatesInWindow(dates, new Map([...days.entries()].map(([date, day]) => [date, day.own]))));
  const openValues = [...days.entries()].filter(([date]) => openDates.has(date)).map(([, day]) => day);
  return {
    hasOwn,
    hasCompetitors: openValues.some((day) => day.competitorCount > 0 || day.competitorSoldOut > 0),
    days,
    categories: new Map([...byCategory.entries()].flatMap(([id, list]) => { const average = mean(list.map((item) => item.price)); return average === null ? [] : [[id, average] as const]; })),
    categoryDaily: byCategory,
    // Market level = median of each open day's competitor median. Closed nights are left out.
    competitorAverage: median(openValues.map((day) => day.competitorAvg)),
    competitors: competitors.map((competitor) => {
      const priced = [...competitor.days.entries()].filter(([date]) => openDates.has(date)).map(([, price]) => price);
      const soldOut = [...competitor.soldOut].filter((date) => openDates.has(date));
      return {
        name: competitor.name,
        distanceKm: competitor.distanceKm,
        rating: competitor.rating,
        reviewCount: competitor.reviewCount,
        averageRate: median(priced),
        daysWithPrice: priced.length,
        daysSoldOut: soldOut.length,
      };
    }).filter((competitor) => competitor.daysWithPrice > 0 || competitor.daysSoldOut > 0),
  };
}
