import { LocationLookupError } from "./location";

const SEARCH_URL = "https://api.dataforseo.com/v3/business_data/google/hotel_searches";
export const DEFAULT_HORIZON_DAYS = 14;
export const MAX_HORIZON_DAYS = 90;
export const ADULTS = 2;
export const NIGHTS = 1;
export const RADIUS_KM = 6;

export function daysAheadList(horizonDays = DEFAULT_HORIZON_DAYS) {
  const days = Math.min(MAX_HORIZON_DAYS, Math.max(1, Math.trunc(horizonDays)));
  return Array.from({ length: days }, (_, day) => day);
}

/** @deprecated use daysAheadList — kept so older imports keep working */
export const DAYS_AHEAD = daysAheadList(DEFAULT_HORIZON_DAYS);

export type SearchHotel = {
  key: string;
  title: string;
  own: boolean;
  stars: number | null;
  rating: number | null;
  reviewCount: number | null;
  latitude: number | null;
  longitude: number | null;
  distanceKm: number | null;
  image: string | null;
  minPrice: number | null;
  maxPrice: number | null;
  adr: number | null;
  prices: Record<string, number>;
  daily: DailyPrice[];
  soldOutDates: string[];
  raw: Record<string, unknown>;
};

export type DailyPrice = { date: string; min: number; max: number; adr: number };

export function dailyMentions(daily: DailyPrice[], soldOutDates: string[] = []) {
  // price / minPrice / adr are the bookable offer for that night; maxPrice may be the struck-through list price.
  const priced = daily.map((day) => ({ date: day.date, price: day.min, minPrice: day.min, maxPrice: day.max, adr: day.min, soldOut: false }));
  const sold = soldOutDates.map((date) => ({ date, soldOut: true as const }));
  return [...priced, ...sold].sort((a, b) => a.date.localeCompare(b.date));
}

type HotelItem = {
  title?: string;
  hotel_identifier?: string;
  stars?: number | null;
  location?: { latitude?: number; longitude?: number };
  reviews?: { value?: number; votes_count?: number };
  overview_images?: string[];
  prices?: { price?: number; price_without_discount?: number | null };
};

type DayRange = { min: number; max: number };

export function competitorNameKey(name: string) {
  return name.replace(/^\[OWN HOTEL\]\s*/i, "").trim().toLowerCase();
}

export function matchStoredCompetitor<T extends { key: string; title: string }>(row: { externalKey: string; name: string }, found: T[]) {
  return found.find((item) => item.key === row.externalKey) ?? found.find((item) => competitorNameKey(item.title) === competitorNameKey(row.name)) ?? null;
}

// Middle value of the prices (average of the two middle ones for an even count).
// Used for a hotel's ADR over several nights and for the market level. Not (min+max)/2 of one night.
export function medianPrices(values: Array<number | null | undefined>) {
  const amounts = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value)).sort((a, b) => a - b);
  if (!amounts.length) return null;
  const middle = Math.floor(amounts.length / 2);
  return Math.round((amounts.length % 2 ? amounts[middle] : (amounts[middle - 1] + amounts[middle]) / 2) * 100) / 100;
}

// Kept for older call sites that only have a min/max pair (e.g. Xotelo). Prefer medianPrices with nightly prices.
export function averageAdr(minPrice: number | null, maxPrice: number | null) {
  return medianPrices([minPrice, maxPrice]);
}

type TaskMeta = { date: string };

export function searchKeywords(hotel: { city: string; streetAddress: string; hotelName: string }) {
  const city = hotel.city.trim();
  const street = hotel.streetAddress.trim();
  const name = hotel.hotelName.trim();
  return [`hotels in ${city}`, `hotels in ${street}`, `hotels near ${name} ${city}`];
}

export function distanceKm(lat1: number, lng1: number, lat2: number, lng2: number) {
  const radius = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return radius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function checkInDates(now: Date, daysAhead: number[] = daysAheadList(), nights = NIGHTS) {
  return daysAhead.map((days) => {
    const checkIn = isoDate(now, days);
    return { checkIn, checkOut: isoDate(now, days + nights), date: checkIn };
  });
}

function addIsoDays(iso: string, days: number) {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

// Nights inside the own-rate window with no rate are closed and are not searched.
// A hotel with no imported rates keeps the full horizon. Nights past the rate window are still searched.
export function scrapeDatesForHorizon(horizonDates: string[], ownRateDates: string[], rateWindowDays = DEFAULT_HORIZON_DAYS) {
  if (!ownRateDates.length || !horizonDates.length) return horizonDates;
  const own = new Set(ownRateDates);
  const window = new Set(horizonDates.slice(0, Math.min(horizonDates.length, Math.max(1, rateWindowDays))));
  return horizonDates.filter((date) => !window.has(date) || own.has(date));
}

export function staysForDates(dates: string[], nights = NIGHTS) {
  return dates.map((checkIn) => ({ checkIn, checkOut: addIsoDays(checkIn, nights), date: checkIn }));
}

export function selectHotels(
  batches: Array<{ date: string; items: HotelItem[] }>,
  origin: { latitude: number; longitude: number },
  hotelName: string,
  mustInclude: string[],
  radiusKm = RADIUS_KM,
  _stayDate?: string,
  minStars: number | null = null,
) {
  const merged = new Map<string, { item: HotelItem; prices: Record<string, number>; ranges: Record<string, DayRange> }>();
  // Dates where the search returned hotels; a listed hotel with no price that day is sold out.
  const answeredDates = new Set<string>();
  for (const batch of batches) {
    if (batch.items.length) answeredDates.add(batch.date);
    for (const item of batch.items) {
      const title = item.title?.trim();
      if (!title) continue;
      const key = (item.hotel_identifier || title).slice(0, 120);
      const current = merged.get(key) ?? { item: { ...item, title }, prices: {}, ranges: {} };
      for (const amount of quotedPrices(item.prices)) current.ranges[batch.date] = widen(current.ranges[batch.date], amount);
      if (current.ranges[batch.date]) current.prices[batch.date] = current.ranges[batch.date].min;
      merged.set(key, current);
    }
  }

  const needles = mustInclude.map((name) => name.trim().toLowerCase()).filter(Boolean);
  const hotels = [...merged.entries()].flatMap(([key, entry]) => {
    const latitude = numberOrNull(entry.item.location?.latitude);
    const longitude = numberOrNull(entry.item.location?.longitude);
    const distance = latitude !== null && longitude !== null ? distanceKm(origin.latitude, origin.longitude, latitude, longitude) : null;
    if (distance !== null && distance > radiusKm) return [];
    const own = isOwnHotel(entry.item.title ?? "", hotelName);
    const nameKey = competitorNameKey(entry.item.title ?? "");
    const must = needles.some((needle) => nameKey.includes(needle));
    const stars = numberOrNull(entry.item.stars);
    // Must-include and own hotel always keep; optional star floor only drops other scrape noise.
    if (!own && !must && minStars != null && minStars > 0 && (stars == null || stars < minStars)) return [];
    // Per night: bookable price is the quoted offer (the lower figure). Struck-through list price is only kept as max.
    const daily = Object.entries(entry.ranges)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, span]) => ({ date, min: span.min, max: span.max, adr: span.min }));
    const bookable = daily.map((day) => day.adr);
    const minPrice = bookable.length ? Math.min(...bookable) : null;
    const maxPrice = bookable.length ? Math.max(...bookable) : null;
    const soldOutDates = [...answeredDates].filter((date) => !entry.ranges[date]).sort();
    const title = own ? `[OWN HOTEL] ${entry.item.title}` : entry.item.title ?? "";
    return [{
      key,
      title,
      own,
      stars,
      rating: numberOrNull(entry.item.reviews?.value),
      reviewCount: numberOrNull(entry.item.reviews?.votes_count),
      latitude,
      longitude,
      distanceKm: distance,
      image: entry.item.overview_images?.find((image) => typeof image === "string" && image.trim()) ?? null,
      minPrice,
      maxPrice,
      // Hotel ADR = median of the bookable nightly prices (not (min+max)/2 of one night).
      adr: medianPrices(bookable),
      prices: entry.prices,
      daily,
      soldOutDates,
      raw: { ...entry.item, title, distKm: distance, priceList: entry.prices, own, soldOutDates },
    } satisfies SearchHotel];
  });

  hotels.sort((a, b) => (a.distanceKm ?? 9999) - (b.distanceKm ?? 9999));

  const mustHave = mustInclude.map((name) => ({
    name,
    found: hotels.some((hotel) => competitorNameKey(hotel.title).includes(name.trim().toLowerCase())),
  }));
  // Only hotels the user typed under "Must include" are kept when scraping (curated comp set).
  const selected = hotels.filter((hotel) => needles.some((needle) => competitorNameKey(hotel.title).includes(needle)));
  return { hotels, selected, mustHave };
}

export async function searchCompetitorHotels(input: {
  locationCode: number;
  latitude: number;
  longitude: number;
  city: string;
  streetAddress: string;
  hotelName: string;
  mustInclude: string[];
  horizonDays?: number;
  stayDates?: string[];
  minStars?: number | null;
  now?: Date;
  sleep?: (ms: number) => Promise<void>;
}) {
  const login = process.env.DATAFORSEO_LOGIN?.trim();
  const password = process.env.DATAFORSEO_PASSWORD?.trim();
  if (!login || !password) throw new LocationLookupError("CREDENTIALS_MISSING");

  const now = input.now ?? new Date();
  const dates = input.stayDates?.length
    ? staysForDates(input.stayDates)
    : checkInDates(now, daysAheadList(input.horizonDays ?? DEFAULT_HORIZON_DAYS));
  const keywords = searchKeywords(input);
  const tasks = keywords.flatMap((keyword) => dates.map((stay) => ({
    task: {
      keyword,
      location_code: input.locationCode,
      language_code: "en",
      check_in: stay.checkIn,
      check_out: stay.checkOut,
      adults: ADULTS,
      currency: "EUR",
      priority: 2,
    },
    meta: { date: stay.date } satisfies TaskMeta,
  })));

  const pending = new Map<string, TaskMeta>();
  for (let index = 0; index < tasks.length; index += 50) {
    const chunk = tasks.slice(index, index + 50);
    const posted = await dataForSeo<{ tasks?: Array<{ id?: string; status_code?: number }> }>("POST", `${SEARCH_URL}/task_post`, chunk.map((item) => item.task), login, password);
    for (const [taskIndex, task] of (posted.tasks ?? []).entries()) {
      if (task.status_code === 20100 && task.id) pending.set(task.id, chunk[taskIndex].meta);
    }
  }
  if (!pending.size) throw new LocationLookupError("LOCATION_LOOKUP_FAILED");

  const sleep = input.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const batches: Array<{ date: string; items: HotelItem[] }> = [];
  for (let round = 0; round < 36 && pending.size; round += 1) {
    await sleep(10_000);
    await Promise.all([...pending].map(async ([id, meta]) => {
      const result = await dataForSeo<{ tasks?: Array<{ status_code?: number; result?: Array<{ items?: HotelItem[] }> }> }>("GET", `${SEARCH_URL}/task_get/${id}`, undefined, login, password);
      const task = result.tasks?.[0];
      const code = task?.status_code ?? 0;
      if (code === 20000) {
        batches.push({ date: meta.date, items: task?.result?.[0]?.items ?? [] });
        pending.delete(id);
      } else if (code >= 40000 && code !== 40601 && code !== 40602) {
        pending.delete(id);
      }
    }));
  }

  const today = checkInDates(now, [0])[0]?.date;
  return selectHotels(batches, input, input.hotelName, input.mustInclude, RADIUS_KM, today, input.minStars ?? null);
}

function quotedPrices(prices: HotelItem["prices"]) {
  return [prices?.price, prices?.price_without_discount].filter((amount): amount is number => typeof amount === "number" && amount > 0);
}

function widen(current: DayRange | undefined, amount: number): DayRange {
  if (!current) return { min: amount, max: amount };
  return { min: Math.min(current.min, amount), max: Math.max(current.max, amount) };
}

function isoDate(now: Date, days: number) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days)).toISOString().slice(0, 10);
}

function numberOrNull(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isOwnHotel(title: string, hotelName: string) {
  const needle = hotelName.toLowerCase().replace(/^hotel\s+/, "").trim();
  return needle.length >= 4 && title.toLowerCase().includes(needle);
}

async function dataForSeo<T>(method: string, url: string, body: unknown, login: string, password: string): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: {
      Accept: "application/json",
      Authorization: `Basic ${Buffer.from(`${login}:${password}`).toString("base64")}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (response.status === 401 || response.status === 403) throw new LocationLookupError("CREDENTIALS_MISSING");
  if (!response.ok) throw new LocationLookupError("LOCATION_LOOKUP_FAILED");
  const payload = await response.json() as T & { status_code?: number };
  if (payload.status_code === 40100 || payload.status_code === 40200) throw new LocationLookupError("CREDENTIALS_MISSING");
  return payload;
}
