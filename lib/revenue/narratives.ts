import { randomUUID } from "node:crypto";
import type { PrismaClient } from "../../app/generated/prisma/client";
import { completeHotelChatJson } from "../ai/complete";
import { weekDates } from "./daily-recommendations";
import { loadMarketPrices, stayIsOpen } from "./market-prices";

export type NarrativeText = { en: string; de: string; it: string };

const emptyText: NarrativeText = { en: "", de: "", it: "" };

function paragraph(value: unknown) {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length >= 20 && text.length <= 1200 ? text : "";
}

function languageSource(parsed: Record<string, unknown> | null) {
  if (!parsed) return null;
  for (const key of ["summary", "texts", "narrative", "result"]) {
    const nested = parsed[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) return nested as Record<string, unknown>;
  }
  return parsed;
}

function languageText(source: Record<string, unknown> | null, keys: string[]) {
  if (!source) return "";
  for (const key of keys) {
    const text = paragraph(source[key]);
    if (text) return text;
  }
  return "";
}

function sameText(left: string, right: string) {
  return left.length > 0 && left.toLowerCase() === right.toLowerCase();
}

function looksLikeDump(text: string) {
  return text.split(";").length - 1 >= 2 || text.split(",").length - 1 > 5 || text.length > 600 || /^date\s+\d{4}/i.test(text);
}

export function narrativeFromAi(parsed: Record<string, unknown> | null, fallback: NarrativeText): NarrativeText {
  const source = languageSource(parsed);
  let en = languageText(source, ["en", "english", "EN"]);
  let de = languageText(source, ["de", "german", "DE"]);
  let it = languageText(source, ["it", "italian", "IT"]);
  if (looksLikeDump(en)) en = "";
  if (looksLikeDump(de)) de = "";
  if (looksLikeDump(it)) it = "";
  if (sameText(de, en)) de = "";
  if (sameText(it, en) || sameText(it, de)) it = "";
  return {
    en: en || fallback.en,
    de: de || fallback.de,
    it: it || fallback.it,
  };
}

function collectNumbers(value: unknown, into = new Set<number>()) {
  if (typeof value === "number" && Number.isFinite(value)) into.add(Math.round(value));
  else if (Array.isArray(value)) value.forEach((item) => collectNumbers(item, into));
  else if (value && typeof value === "object") Object.values(value).forEach((item) => collectNumbers(item, into));
  return into;
}

// Numbers written in a text that are not in the facts we sent (1-3 are allowed for "2 adults", "1 night").
export function unsupportedNumbers(text: string, facts: unknown) {
  const allowed = collectNumbers(facts);
  const found = text.match(/\d+(?:[.,]\d+)?/g) ?? [];
  return found.filter((raw) => {
    const value = Math.round(Number.parseFloat(raw.replace(",", ".")));
    return !(value >= 1 && value <= 3) && !allowed.has(value);
  });
}

// Keeps the AI text only when every number in it comes from the facts; otherwise the plain sentence built from the data is used.
export function checkedNarrative(text: NarrativeText, fallback: NarrativeText, facts: unknown): NarrativeText {
  return {
    en: unsupportedNumbers(text.en, facts).length ? fallback.en : text.en,
    de: unsupportedNumbers(text.de, facts).length ? fallback.de : text.de,
    it: unsupportedNumbers(text.it, facts).length ? fallback.it : text.it,
  };
}

function money(value: unknown) {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : null;
}

function average(values: Array<number | null>) {
  const amounts = values.filter((value): value is number => value != null);
  if (!amounts.length) return null;
  return Math.round(amounts.reduce((sum, value) => sum + value, 0) / amounts.length);
}

function priceFallback(days: number, occupancy: number | null, current: number | null, recommended: number | null, competitor: number | null): NarrativeText {
  const occ = occupancy == null ? "–" : `${occupancy}%`;
  const currentText = current == null ? "–" : `${current}€`;
  const recommendedText = recommended == null ? "–" : `${recommended}€`;
  const competitorText = competitor == null ? "–" : `${competitor}€`;
  return {
    en: `Across the ${days} open days in this window, average occupancy is ${occ}. The current average HP rate is ${currentText}, the recommended average rate is ${recommendedText} and the competitor public median is ${competitorText}.`,
    de: `In den ${days} geöffneten Tagen dieses Zeitraums liegt die durchschnittliche Auslastung bei ${occ}. Der aktuelle HP-Durchschnittspreis ist ${currentText}, der empfohlene ${recommendedText} und der öffentliche Mitbewerber-Median ${competitorText}.`,
    it: `Nei ${days} giorni aperti di questo periodo l'occupazione media è ${occ}. Il prezzo medio HP attuale è ${currentText}, quello consigliato ${recommendedText} e la mediana pubblica dei concorrenti ${competitorText}.`,
  };
}

function competitorFallback(own: number | null, competitorAvg: number | null, count: number): NarrativeText {
  const ownText = own == null ? "–" : `${own}€`;
  const avgText = competitorAvg == null ? "–" : `${competitorAvg}€`;
  return {
    en: `Your HP rate is ${ownText}. The public median ADR of ${count} competitors is ${avgText} (mostly B&B / room only, not half board).`,
    de: `Ihr HP-Preis ist ${ownText}. Der öffentliche Median-ADR von ${count} Mitbewerbern ist ${avgText} (meist Frühstück / nur Zimmer, nicht Halbpension).`,
    it: `Il vostro prezzo HP è ${ownText}. L'ADR mediano pubblico di ${count} concorrenti è ${avgText} (di solito B&B / solo camera, non mezza pensione).`,
  };
}

async function ask(prisma: PrismaClient, hotelTenantId: string, facts: unknown, fallback: NarrativeText) {
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = await completeHotelChatJson(prisma, hotelTenantId, [
      {
        role: "system",
        content: "Write one short hotel-manager summary in English, German, and Italian. Use only the numbers and names in the facts. Write normal sentences. Do not repeat field names, do not list every date, and do not add events, weather, rankings, or any figure that is not in the facts. German and Italian must be real translations, never a copy of the English. Return JSON only: {\"en\":\"...\",\"de\":\"...\",\"it\":\"...\"}. Each value is one or two sentences, at most 500 characters.",
      },
      { role: "user", content: JSON.stringify(facts) },
    ], { temperature: 0.2, timeoutMs: 60_000 });
  } catch (error) {
    console.error(JSON.stringify({ hotelTenantId, error: error instanceof Error ? error.message : String(error) }));
  }
  return checkedNarrative(narrativeFromAi(parsed, fallback), fallback, facts);
}

export async function generateForecastNarratives(prisma: PrismaClient, hotelTenantId: string, startIso: string) {
  const dates = weekDates(startIso);
  const rows = await prisma.revenueDailyRecommendation.findMany({
    where: { hotelTenantId, stayDate: { gte: new Date(`${dates[0]}T00:00:00.000Z`), lte: new Date(`${dates[dates.length - 1]}T00:00:00.000Z`) } },
    orderBy: { stayDate: "asc" },
    select: { stayDate: true, occupancyPercent: true, currentRate: true, recommendedRate: true, competitorAvg: true, status: true },
  });
  const days = rows.flatMap((row) => {
    const current = money(row.currentRate);
    if (!stayIsOpen(current)) return [];
    return [{
      date: row.stayDate.toISOString().slice(0, 10),
      occupancy: row.occupancyPercent,
      current,
      recommended: money(row.recommendedRate),
      competitorAvg: money(row.competitorAvg),
      status: row.status,
    }];
  });
  const market = await loadMarketPrices(prisma, hotelTenantId, dates);
  const others = market.competitors.map((hotel) => ({
    name: hotel.name,
    adr: money(hotel.averageRate),
    rating: hotel.rating,
    reviewCount: hotel.reviewCount,
    distanceKm: hotel.distanceKm,
    daysWithPrice: hotel.daysWithPrice,
  }));
  const occupancies = days.map((day) => day.occupancy);
  const competitorMedian = money(market.competitorAverage) ?? average(days.map((day) => day.competitorAvg));
  const priceFacts = {
    days: days.length,
    "average occupancy percent": average(occupancies),
    "lowest occupancy percent": occupancies.length ? Math.min(...occupancies) : null,
    "highest occupancy percent": occupancies.length ? Math.max(...occupancies) : null,
    "average current HP rate EUR": average(days.map((day) => day.current)),
    "average recommended rate EUR": average(days.map((day) => day.recommended)),
    "competitor public median EUR": competitorMedian,
    "our board": "half board (HP)",
    "competitor board": "public scrape, mostly B&B or room only",
    "days that need an urgent change": days.filter((day) => day.status === "URGENT").length,
    "days that need an adjustment": days.filter((day) => day.status === "ADJUST").length,
    "days already at the right rate": days.filter((day) => day.status === "OPTIMAL").length,
  };
  const price = await ask(prisma, hotelTenantId, { task: "Summarize the price recommendation for these open days only. Nights with no own rate are closed and are already left out of every average and of the day count. Our rates are half board; competitor figures are the public median.", ...priceFacts }, priceFallback(days.length, priceFacts["average occupancy percent"], priceFacts["average current HP rate EUR"], priceFacts["average recommended rate EUR"], competitorMedian));
  const closest = [...others].sort((left, right) => (left.distanceKm ?? 999) - (right.distanceKm ?? 999)).slice(0, 6);
  const ownRate = priceFacts["average current HP rate EUR"];
  const competitor = await ask(prisma, hotelTenantId, {
    task: "In two sentences, compare our half-board (HP) average room price for the open days in this window with the public median of these competitors for 2 adults. Closed nights with no own rate are already left out. Say that competitor prices are mostly B&B or room only. Name at most three hotels. Do not list every hotel.",
    ourAverageHpRateEUR: ownRate,
    competitorCount: others.length,
    competitorPublicMedianEUR: competitorMedian,
    nearestCompetitors: closest.map((hotel) => ({ name: hotel.name, publicMedianRateEUR: hotel.adr, distanceKm: hotel.distanceKm, rating: hotel.rating, daysWithPrice: hotel.daysWithPrice })),
  }, competitorFallback(ownRate, competitorMedian, others.length));
  const generatedAt = new Date();
  await prisma.forecastNarrative.upsert({
    where: { hotelTenantId },
    create: {
      id: randomUUID(),
      hotelTenantId,
      priceEn: price.en,
      priceDe: price.de,
      priceIt: price.it,
      competitorEn: competitor.en,
      competitorDe: competitor.de,
      competitorIt: competitor.it,
      generatedAt,
    },
    update: {
      priceEn: price.en,
      priceDe: price.de,
      priceIt: price.it,
      competitorEn: competitor.en,
      competitorDe: competitor.de,
      competitorIt: competitor.it,
      generatedAt,
    },
  });
  return { price: Boolean(price.en), competitor: Boolean(competitor.en) };
}

export async function listForecastNarrative(prisma: PrismaClient, hotelTenantId: string) {
  const row = await prisma.forecastNarrative.findUnique({ where: { hotelTenantId } });
  if (!row) return { generatedAt: null, price: emptyText, competitor: emptyText };
  return {
    generatedAt: row.generatedAt.toISOString(),
    price: { en: row.priceEn, de: row.priceDe, it: row.priceIt },
    competitor: { en: row.competitorEn, de: row.competitorDe, it: row.competitorIt },
  };
}
