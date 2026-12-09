import assert from "node:assert/strict";
import test from "node:test";
import { buildNightlyForecast, nightlyForecastRange, parseForecastRange, shiftIsoYear, type ForecastStay } from "../lib/forecast/nights";

const stays: ForecastStay[] = [
  { id: "a", roomNumber: "101", arrival: "2026-12-09", departure: "2026-12-11", status: "reserved", reservationDate: "2026-01-01" },
  { id: "b", roomNumber: "101", arrival: "2026-12-09", departure: "2026-12-10", status: "reserved", reservationDate: "2026-01-02" },
  { id: "c", roomNumber: "102", arrival: "2026-12-09", departure: "2026-12-10", status: "cancelled", reservationDate: "2026-01-01" },
  { id: "d", roomNumber: "201", arrival: "2025-12-09", departure: "2025-12-10", status: "departed", reservationDate: "2025-11-01" },
  { id: "e", roomNumber: "202", arrival: "2025-12-09", departure: "2025-12-10", status: "reserved", reservationDate: "2025-12-20" },
];

test("forecast export is one row per night with on-the-books last year", () => {
  const forecast = buildNightlyForecast({ from: "2026-12-09", to: "2026-12-10", asOf: "2026-12-09", roomsAvailable: 10, stays });
  assert.equal(forecast.lastYearAsOf, "2025-12-09");
  assert.deepEqual(forecast.nights, [
    {
      date: "2026-12-09",
      roomsAvailable: 10,
      roomsBooked: 1,
      occupancyPercent: 10,
      lastYear: { date: "2025-12-09", roomsAvailable: 10, roomsBooked: 1, occupancyPercent: 10 },
    },
    {
      date: "2026-12-10",
      roomsAvailable: 10,
      roomsBooked: 1,
      occupancyPercent: 10,
      lastYear: null,
    },
  ]);
});

test("default range is today through the end of the 12th month", () => {
  assert.deepEqual(nightlyForecastRange("2026-12-09"), { from: "2026-12-09", to: "2027-11-30" });
  assert.equal(shiftIsoYear("2024-02-29", -1), "2023-02-28");
  assert.equal(parseForecastRange(null, null, "2026-12-09")?.to, "2027-11-30");
  assert.equal(parseForecastRange("2026-12-01", "2026-11-01", "2026-12-09"), null);
});
