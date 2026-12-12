import { randomUUID } from "node:crypto";
import type { PrismaClient, ReservationStatus } from "../../app/generated/prisma/client";
import { completeHotelChatJson } from "../ai/complete";
import { hotelLocalIso } from "../hotel/clock";
import { occupancyPercent } from "../housekeeping/dashboard-summary";
import { PSEUDO_ROOM_NUMBERS } from "../housekeeping/pseudo-rooms";
import { addDaysIso } from "../schedule/week";
import { competitorHpEquivalent, DEFAULT_HALF_BOARD_PER_PERSON } from "./board";
import { OWN_HOTEL_PREFIX, loadMarketPrices, stayIsOpen } from "./market-prices";
import { baselineRate, boundedRate, isWeekendStay, leadTimeDays } from "./pricing";

export const REVENUE_WEEK_DAYS = 14;
export { OWN_HOTEL_PREFIX };

const closedReservationStatuses: ReservationStatus[] = ["CANCELLED", "NO_SHOW"];
const PICKUP_LOOKBACK_DAYS = 7;

export type RevenueStatus = "URGENT" | "ADJUST" | "OPTIMAL" | "CLOSED";

export type RevenueDayInput = {
  date: string;
  occupancy: number;
  // Our TAG_HP price for 2 adults (half board).
  current: number | null;
  // Public competitor median as scraped (mostly B&B / room only) — stored and shown in the UI.
  competitorAvg: number | null;
  // Same public median + half-board supplement for 2 adults — used for fair compare vs our HP rate.
  competitorComparable?: number | null;
  competitorLowest?: number | null;
  competitorHighest?: number | null;
  competitorCount?: number;
  competitorPricedThatNight?: number;
  competitorSoldOut?: number;
  halfBoardSupplementPerPerson?: number;
  promotion?: boolean;
  pickupPoints?: number | null;
  leadDays?: number;
  weekend?: boolean;
};

export function weekDates(startIso: string, days = REVENUE_WEEK_DAYS) {
  return Array.from({ length: days }, (_, index) => addDaysIso(startIso, index));
}

export function averageAmount(values: Array<number | null | undefined>) {
  const amounts = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (!amounts.length) return null;
  return Math.round((amounts.reduce((sum, value) => sum + value, 0) / amounts.length) * 100) / 100;
}

export function splitHotelRates(rows: Array<{ name: string; adr: number | null }>) {
  const own = rows.filter((row) => row.name.startsWith(OWN_HOTEL_PREFIX));
  const competitors = rows.filter((row) => !row.name.startsWith(OWN_HOTEL_PREFIX));
  return {
    current: averageAmount(own.map((row) => row.adr)),
    competitorAvg: averageAmount(competitors.map((row) => row.adr)),
  };
}

export function recommendationStatus(current: number | null, recommended: number | null, leadDays = 99): RevenueStatus {
  if (current == null || current <= 0) return "CLOSED";
  if (recommended == null) return "ADJUST";
  const delta = (recommended - current) / current;
  if (Math.abs(delta) < 0.02) return "OPTIMAL";
  // Today and tomorrow are too close to change, so a large gap is not marked urgent.
  if (delta >= 0.08 && leadDays > 1) return "URGENT";
  return "ADJUST";
}

export function fallbackRate(occupancy: number, current: number | null, competitorAvg: number | null) {
  return baselineRate({
    occupancy,
    current,
    competitorComparable: competitorAvg,
    pickupPoints: null,
    leadDays: 0,
    weekend: false,
    promotion: false,
    soldOutCompetitors: 0,
  });
}

function utcDay(iso: string) {
  return new Date(`${iso}T00:00:00.000Z`);
}

function isoDate(value: Date) {
  return value.toISOString().slice(0, 10);
}

function amount(value: unknown) {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function money(value: number | null) {
  return value == null ? null : Math.round(value * 100) / 100;
}

function rateForDate(parsed: Record<string, unknown> | null, date: string) {
  const rates = parsed && Array.isArray(parsed.rates) ? parsed.rates : [];
  const match = rates.find((item) => item && typeof item === "object" && (item as { date?: unknown }).date === date) as { rate?: unknown } | undefined;
  const rate = typeof match?.rate === "number" ? match.rate : Number(match?.rate);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  return Math.round(rate * 100) / 100;
}

function promotionSet(value: unknown) {
  if (!Array.isArray(value)) return new Set<string>();
  return new Set(value.filter((item): item is string => typeof item === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item)));
}

async function occupiedByDate(prisma: PrismaClient, hotelTenantId: string, dates: string[]) {
  const start = utcDay(dates[0]);
  const end = utcDay(dates[dates.length - 1]);
  const stays = await prisma.reservationRoomStay.findMany({
    where: {
      hotelTenantId,
      arrivalDate: { lte: end },
      departureDate: { gt: start },
      reservation: { sourcePresent: true, status: { notIn: closedReservationStatuses } },
      room: { isActive: true, archivedAt: null, number: { notIn: [...PSEUDO_ROOM_NUMBERS] } },
    },
    select: { roomId: true, arrivalDate: true, departureDate: true },
  });
  return new Map(dates.map((date) => {
    const day = utcDay(date).getTime();
    const rooms = new Set<string>();
    for (const stay of stays) {
      if (stay.arrivalDate.getTime() <= day && stay.departureDate.getTime() > day) rooms.add(stay.roomId);
    }
    return [date, rooms.size] as const;
  }));
}

// Rooms booked for each stay date as of a prior snapshot (~7 days ago) → today's occupied − then = pickup.
async function pickupByDate(prisma: PrismaClient, hotelTenantId: string, todayIso: string, dates: string[]) {
  const lookback = utcDay(addDaysIso(todayIso, -PICKUP_LOOKBACK_DAYS));
  const rows = await prisma.revenueDaySnapshot.findMany({
    where: {
      hotelTenantId,
      snapshotDate: lookback,
      stayDate: { gte: utcDay(dates[0]), lte: utcDay(dates[dates.length - 1]) },
    },
    select: { stayDate: true, occupiedRooms: true },
  });
  return new Map(rows.map((row) => [isoDate(row.stayDate), row.occupiedRooms] as const));
}

export async function loadHotelAdr(prisma: PrismaClient, hotelTenantId: string) {
  const settings = await prisma.competitorSettings.findUnique({
    where: { hotelTenantId },
    select: { locationCode: true },
  });
  if (!settings?.locationCode) return { current: null, competitorAvg: null };
  const rows = await prisma.competitor.findMany({
    where: { hotelTenantId, locationKey: String(settings.locationCode) },
    select: { name: true, adr: true },
  });
  return splitHotelRates(rows.map((row) => ({ name: row.name, adr: amount(row.adr) })));
}

async function recommendRates(prisma: PrismaClient, hotelTenantId: string, days: RevenueDayInput[]) {
  const priced = days.some((day) => day.current != null || day.competitorAvg != null);
  if (!priced) return { rates: new Map<string, number | null>(), ai: false };

  const baselines = new Map(days.map((day) => [
    day.date,
    baselineRate({
      occupancy: day.occupancy,
      current: day.current,
      competitorComparable: day.competitorComparable ?? day.competitorAvg,
      pickupPoints: day.pickupPoints ?? null,
      leadDays: day.leadDays ?? 0,
      weekend: day.weekend ?? false,
      promotion: day.promotion ?? false,
      soldOutCompetitors: day.competitorSoldOut ?? 0,
    }),
  ]));

  let parsed: Record<string, unknown> | null = null;
  let ai = false;
  try {
    parsed = await completeHotelChatJson(prisma, hotelTenantId, [
      {
        role: "system",
        content: "You fine-tune one nightly HP room rate in EUR for each stay date. Use only the facts given. Do not invent events, weather, or numbers. currentHp is this hotel's half-board room price for 2 adults. competitorPublicMedian is the scraped public median (usually B&B). competitorHpEquivalent adds halfBoardSupplementFor2Adults for a fair compare — never compare currentHp to competitorPublicMedian alone. calculatedBaseline already applies occupancy, weekend, lead time, pickup, sold-out competitors, and promotion rules; stay within about ±5% of calculatedBaseline and do not cut on promotion nights or busy weekends. Return JSON only: {\"rates\":[{\"date\":\"YYYY-MM-DD\",\"rate\":<positive number>}]}. Include every date once.",
      },
      {
        role: "user",
        content: JSON.stringify({
          days: days.map((day) => ({
            date: day.date,
            occupancyPercent: day.occupancy,
            currentHp: day.current,
            calculatedBaseline: baselines.get(day.date) ?? null,
            competitorPublicMedian: day.competitorAvg,
            competitorHpEquivalent: day.competitorComparable ?? null,
            halfBoardSupplementPerPerson: day.halfBoardSupplementPerPerson ?? DEFAULT_HALF_BOARD_PER_PERSON,
            halfBoardSupplementFor2Adults: (day.halfBoardSupplementPerPerson ?? DEFAULT_HALF_BOARD_PER_PERSON) * 2,
            competitorHotels: day.competitorPricedThatNight ?? day.competitorCount ?? 0,
            competitorSoldOut: day.competitorSoldOut ?? 0,
            competitorLowestPublic: day.competitorLowest ?? null,
            competitorHighestPublic: day.competitorHighest ?? null,
            pickupRoomsLast7Days: day.pickupPoints ?? null,
            leadTimeDays: day.leadDays ?? 0,
            weekendStay: day.weekend ?? false,
            promotionNight: day.promotion ?? false,
          })),
        }),
      },
    ], { temperature: 0.2, timeoutMs: 60_000 });
    ai = parsed != null;
  } catch (error) {
    console.error(JSON.stringify({ hotelTenantId, error: error instanceof Error ? error.message : String(error) }));
  }
  return {
    ai,
    rates: new Map(days.map((day) => [
      day.date,
      boundedRate(rateForDate(parsed, day.date), baselines.get(day.date) ?? null, day.current),
    ])),
  };
}

export async function generateHotelRevenueWeek(prisma: PrismaClient, hotelTenantId: string, startIso: string) {
  const dates = weekDates(startIso);
  const [capacity, occupied, market, legacy, settings, priorOccupied] = await Promise.all([
    prisma.room.count({ where: { hotelTenantId, isActive: true, archivedAt: null, number: { notIn: [...PSEUDO_ROOM_NUMBERS] } } }),
    occupiedByDate(prisma, hotelTenantId, dates),
    loadMarketPrices(prisma, hotelTenantId, dates),
    loadHotelAdr(prisma, hotelTenantId),
    prisma.competitorSettings.findUnique({
      where: { hotelTenantId },
      select: { halfBoardSupplementPerPerson: true, promotionDates: true },
    }),
    pickupByDate(prisma, hotelTenantId, startIso, dates),
  ]);
  const halfBoardPerPerson = settings?.halfBoardSupplementPerPerson == null
    ? DEFAULT_HALF_BOARD_PER_PERSON
    : Number(settings.halfBoardSupplementPerPerson);
  const promotions = promotionSet(settings?.promotionDates);

  // Real per-day prices: our imported HP rates and the competitors' public prices for that date.
  // competitorAvg stays the public median (UI); competitorComparable adds half board for fair AI compare.
  const days: RevenueDayInput[] = dates.map((date) => {
    const day = market.days.get(date);
    const publicMedian = market.hasCompetitors ? day?.competitorAvg ?? null : legacy.competitorAvg;
    const occupiedNow = occupied.get(date) ?? 0;
    const prior = priorOccupied.get(date);
    return {
      date,
      occupancy: occupancyPercent(occupiedNow, capacity),
      current: market.hasOwn ? day?.own ?? null : legacy.current,
      competitorAvg: publicMedian,
      competitorComparable: competitorHpEquivalent(publicMedian, halfBoardPerPerson),
      competitorLowest: market.hasCompetitors ? day?.competitorLow ?? null : null,
      competitorHighest: market.hasCompetitors ? day?.competitorHigh ?? null : null,
      competitorCount: market.hasCompetitors ? day?.competitorCount ?? 0 : 0,
      competitorPricedThatNight: market.hasCompetitors ? day?.competitorPriced ?? 0 : 0,
      competitorSoldOut: market.hasCompetitors ? day?.competitorSoldOut ?? 0 : 0,
      halfBoardSupplementPerPerson: halfBoardPerPerson,
      promotion: promotions.has(date),
      pickupPoints: prior == null ? null : Math.max(0, occupiedNow - prior),
      leadDays: leadTimeDays(startIso, date),
      weekend: isWeekendStay(date),
    };
  });
  const openDays = days.filter((day) => stayIsOpen(day.current));
  const recommended = await recommendRates(prisma, hotelTenantId, openDays);
  const generatedAt = new Date();
  const snapshotDate = utcDay(startIso);
  await prisma.$transaction([
    ...days.map((day) => {
      const closed = !stayIsOpen(day.current);
      const recommendedRate = closed ? null : money(recommended.rates.get(day.date) ?? null);
      const data = {
        occupancyPercent: day.occupancy,
        currentRate: money(day.current),
        recommendedRate,
        competitorAvg: closed ? null : money(day.competitorAvg),
        status: closed ? "CLOSED" as const : recommendationStatus(day.current, recommendedRate, day.leadDays ?? 0),
        generatedAt,
      };
      return prisma.revenueDailyRecommendation.upsert({
        where: { hotelTenantId_stayDate: { hotelTenantId, stayDate: utcDay(day.date) } },
        create: { id: randomUUID(), hotelTenantId, stayDate: utcDay(day.date), adopted: false, ...data },
        update: data,
      });
    }),
    ...days.map((day) => prisma.revenueDaySnapshot.upsert({
      where: {
        hotelTenantId_snapshotDate_stayDate: {
          hotelTenantId,
          snapshotDate,
          stayDate: utcDay(day.date),
        },
      },
      create: {
        id: randomUUID(),
        hotelTenantId,
        snapshotDate,
        stayDate: utcDay(day.date),
        occupiedRooms: occupied.get(day.date) ?? 0,
        capacity,
        ownRate: money(day.current),
        competitorMedian: stayIsOpen(day.current) ? money(day.competitorAvg) : null,
        competitorCount: stayIsOpen(day.current) ? day.competitorPricedThatNight ?? day.competitorCount ?? 0 : 0,
        competitorSoldOut: stayIsOpen(day.current) ? day.competitorSoldOut ?? 0 : 0,
      },
      update: {
        occupiedRooms: occupied.get(day.date) ?? 0,
        capacity,
        ownRate: money(day.current),
        competitorMedian: stayIsOpen(day.current) ? money(day.competitorAvg) : null,
        competitorCount: stayIsOpen(day.current) ? day.competitorPricedThatNight ?? day.competitorCount ?? 0 : 0,
        competitorSoldOut: stayIsOpen(day.current) ? day.competitorSoldOut ?? 0 : 0,
      },
    })),
  ]);
  return { hotelTenantId, startIso, days: days.length, ai: recommended.ai };
}

export async function generateAllHotelRevenueWeeks(prisma: PrismaClient, hotelTenantId?: string) {
  const hotels = await prisma.hotelTenant.findMany({
    where: { isActive: true, ...(hotelTenantId ? { id: hotelTenantId } : {}) },
    select: { id: true, timeZone: true },
  });
  const results: Array<Record<string, unknown>> = [];
  for (const hotel of hotels) {
    try {
      results.push({ ok: true, ...await generateHotelRevenueWeek(prisma, hotel.id, hotelLocalIso(hotel.timeZone)) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      results.push({ ok: false, hotelTenantId: hotel.id, error: message });
      console.error(JSON.stringify({ hotelTenantId: hotel.id, error: message }));
    }
  }
  return results;
}

export function publicRevenueStatus(status: RevenueStatus) {
  if (status === "URGENT") return "urgent";
  if (status === "OPTIMAL") return "optimal";
  if (status === "CLOSED") return "closed";
  return "adjust";
}

export async function listCurrentRevenueWeek(prisma: PrismaClient, hotelTenantId: string) {
  const hotel = await prisma.hotelTenant.findFirst({
    where: { id: hotelTenantId },
    select: { timeZone: true },
  });
  const today = hotelLocalIso(hotel?.timeZone);
  const dates = weekDates(today);
  const rows = await prisma.revenueDailyRecommendation.findMany({
    where: {
      hotelTenantId,
      stayDate: { gte: utcDay(dates[0]), lte: utcDay(dates[dates.length - 1]) },
    },
    orderBy: { stayDate: "asc" },
  });
  return {
    generatedAt: rows.reduce<string | null>((latest, row) => {
      const value = row.generatedAt.toISOString();
      return !latest || value > latest ? value : latest;
    }, null),
    rows: rows.map((row) => {
      const current = amount(row.currentRate);
      const closed = !stayIsOpen(current);
      const date = isoDate(row.stayDate);
      let status = closed ? "closed" as const : publicRevenueStatus(row.status);
      if (status === "urgent" && leadTimeDays(today, date) <= 1) status = "adjust";
      return {
        date,
        occupancy: closed ? null : row.occupancyPercent,
        current,
        recommended: closed ? null : amount(row.recommendedRate),
        competitorAvg: closed ? null : amount(row.competitorAvg),
        status,
        adopted: row.adopted,
      };
    }),
  };
}

export async function setRevenueRecommendationAdopted(prisma: PrismaClient, hotelTenantId: string, date: string, adopted: boolean) {
  const result = await prisma.revenueDailyRecommendation.updateMany({
    where: { hotelTenantId, stayDate: utcDay(date), currentRate: { not: null }, status: { not: "CLOSED" } },
    data: { adopted },
  });
  return result.count > 0;
}
