// Our imported rates (TAG_HP) are half board. Competitor scrape prices are usually B&B or room only.
// The hotel can set how much half board adds per person; for 2 adults that amount × 2 is added to the
// public competitor price so the AI compares like with like.

export const DEFAULT_HALF_BOARD_PER_PERSON = 45;
export const BOARD_ADULTS = 2;

export function halfBoardForTwo(perPerson: number | null | undefined) {
  if (perPerson == null || !Number.isFinite(perPerson) || perPerson < 0) return 0;
  return Math.round(perPerson * BOARD_ADULTS * 100) / 100;
}

// Public competitor price + half-board supplement for 2 adults → comparable to our HP rate.
export function competitorHpEquivalent(publicPrice: number | null | undefined, perPerson: number | null | undefined) {
  if (publicPrice == null || !Number.isFinite(publicPrice)) return null;
  return Math.round((publicPrice + halfBoardForTwo(perPerson)) * 100) / 100;
}

// Our HP rate minus the supplement → comparable to a public B&B / room-only price.
export function ourRateWithoutHp(hpPrice: number | null | undefined, perPerson: number | null | undefined) {
  if (hpPrice == null || !Number.isFinite(hpPrice)) return null;
  return Math.round((hpPrice - halfBoardForTwo(perPerson)) * 100) / 100;
}

export function normalizeHalfBoardPerPerson(value: unknown, fallback = DEFAULT_HALF_BOARD_PER_PERSON) {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(String(value).trim().replace(",", "."));
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 500) return null;
  return Math.round(parsed * 100) / 100;
}
