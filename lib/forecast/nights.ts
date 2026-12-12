import type { PrismaClient } from "../../app/generated/prisma/client";
import { forecastMonths } from "../budget/horizon";
import { occupancyPercent } from "../housekeeping/dashboard-summary";
import { isPseudoRoomNumber, PSEUDO_ROOM_NUMBERS } from "../housekeeping/pseudo-rooms";
import { addDaysIso } from "../schedule/week";

const bookedStatuses = new Set(["reserved", "roomfixed", "departed", "occupied"]);
const MAX_NIGHTS = 400;

export type ForecastStay = {
  id: string;
  roomNumber: string;
  arrival: string;
  departure: string;
  status: string;
  reservationDate: string | null;
};

export type LastYearOnTheBooks = {
  date: string;
  roomsAvailable: number;
  roomsBooked: number;
  occupancyPercent: number;
};

export type ForecastNight = {
  date: string;
  roomsAvailable: number;
  roomsBooked: number;
  occupancyPercent: number;
  lastYear: LastYearOnTheBooks | null;
};

export type NightlyForecast = {
  asOf: string;
  lastYearAsOf: string;
  from: string;
  to: string;
  nights: ForecastNight[];
};

function isoDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function shiftIsoYear(iso: string, years: number) {
  const [year, month, day] = iso.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year + years, month, 0)).getUTCDate();
  return new Date(Date.UTC(year + years, month - 1, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

function monthEndIso(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** Today through the last day of the 12th forecast month (current month plus the next 11). */
export function nightlyForecastRange(todayIso: string) {
  const months = forecastMonths(todayIso);
  const last = months[months.length - 1];
  return { from: todayIso, to: monthEndIso(last.year, last.month) };
}

export function eachNight(from: string, to: string) {
  const dates: string[] = [];
  for (let cursor = from; cursor <= to && dates.length < MAX_NIGHTS; cursor = addDaysIso(cursor, 1)) dates.push(cursor);
  return dates;
}

export function parseForecastRange(from: string | null, to: string | null, todayIso: string) {
  const fallback = nightlyForecastRange(todayIso);
  const start = from ?? fallback.from;
  const end = to ?? fallback.to;
  if (!isoDate(start) || !isoDate(end) || start > end) return null;
  const nights = eachNight(start, end);
  if (nights.length === 0 || (end !== nights[nights.length - 1] && nights.length >= MAX_NIGHTS)) return null;
  return { from: start, to: end };
}

function bookedOn(stays: ForecastStay[], night: string, bookedBy: string | null) {
  const rooms = new Set<string>();
  for (const stay of stays) {
    if (!bookedStatuses.has(stay.status.trim().toLowerCase())) continue;
    if (stay.arrival > night || stay.departure <= night) continue;
    if (bookedBy != null && (stay.reservationDate == null || stay.reservationDate > bookedBy)) continue;
    rooms.add(stay.roomNumber.trim() || stay.id);
  }
  return rooms.size;
}

function nightCovered(stays: ForecastStay[], night: string) {
  return stays.some((stay) => stay.arrival <= night && stay.departure > night);
}

export function buildNightlyForecast(input: {
  from: string;
  to: string;
  asOf: string;
  roomsAvailable: number;
  stays: ForecastStay[];
}): NightlyForecast {
  const lastYearAsOf = shiftIsoYear(input.asOf, -1);
  const roomsAvailable = Math.max(0, input.roomsAvailable);
  const nights = eachNight(input.from, input.to).map((date) => {
    const roomsBooked = bookedOn(input.stays, date, null);
    const lastYearDate = shiftIsoYear(date, -1);
    const lastYearBooked = nightCovered(input.stays, lastYearDate) ? bookedOn(input.stays, lastYearDate, lastYearAsOf) : null;
    const lastYear = lastYearBooked == null
      ? null
      : {
          date: lastYearDate,
          roomsAvailable,
          roomsBooked: lastYearBooked,
          occupancyPercent: occupancyPercent(lastYearBooked, roomsAvailable),
        };
    return {
      date,
      roomsAvailable,
      roomsBooked,
      occupancyPercent: occupancyPercent(roomsBooked, roomsAvailable),
      lastYear,
    };
  });
  return { asOf: input.asOf, lastYearAsOf, from: input.from, to: input.to, nights };
}

function utcDay(iso: string) {
  return new Date(`${iso}T00:00:00.000Z`);
}

function isoDay(value: Date) {
  return value.toISOString().slice(0, 10);
}

export async function listNightlyForecast(prisma: PrismaClient, hotelTenantId: string, todayIso: string, range?: { from: string; to: string }) {
  const window = range ?? nightlyForecastRange(todayIso);
  const lastFrom = shiftIsoYear(window.from, -1);
  const lastTo = shiftIsoYear(window.to, -1);
  const [roomsAvailable, stays] = await Promise.all([
    prisma.room.count({ where: { hotelTenantId, isActive: true, archivedAt: null, number: { notIn: [...PSEUDO_ROOM_NUMBERS] } } }),
    prisma.forecastReservationRoom.findMany({
      where: {
        hotelTenantId,
        OR: [
          { arrivalDate: { lt: utcDay(addDaysIso(window.to, 1)) }, departureDate: { gt: utcDay(window.from) } },
          { arrivalDate: { lt: utcDay(addDaysIso(lastTo, 1)) }, departureDate: { gt: utcDay(lastFrom) } },
        ],
      },
      select: {
        id: true,
        roomNumber: true,
        arrivalDate: true,
        departureDate: true,
        status: true,
        reservation: { select: { reservationDate: true } },
      },
    }),
  ]);
  return buildNightlyForecast({
    from: window.from,
    to: window.to,
    asOf: todayIso,
    roomsAvailable,
    stays: stays.filter((stay) => !isPseudoRoomNumber(stay.roomNumber)).map((stay) => ({
      id: stay.id,
      roomNumber: stay.roomNumber,
      arrival: isoDay(stay.arrivalDate),
      departure: isoDay(stay.departureDate),
      status: stay.status,
      reservationDate: stay.reservation.reservationDate ? isoDay(stay.reservation.reservationDate) : null,
    })),
  });
}
