export const FORECAST_MONTHS = 12;

export type ForecastMonth = { year: number; month: number };
export type SeasonKind = "winter" | "summer";

// Current month plus the following months, crossing into the next calendar year.
export function forecastMonths(todayIso: string, count = FORECAST_MONTHS): ForecastMonth[] {
  const startYear = Number(todayIso.slice(0, 4));
  const startMonth = Number(todayIso.slice(5, 7));
  return Array.from({ length: count }, (_, index) => {
    const cursor = startMonth - 1 + index;
    return { year: startYear + Math.floor(cursor / 12), month: (cursor % 12) + 1 };
  });
}

// Alpine year: winter runs November–April and crosses New Year. Summer is May–October.
export function seasonOf(year: number, month: number): { kind: SeasonKind; label: string } {
  if (month >= 5 && month <= 10) return { kind: "summer", label: String(year) };
  const startYear = month >= 11 ? year : year - 1;
  return { kind: "winter", label: `${startYear}/${String(startYear + 1).slice(2)}` };
}
