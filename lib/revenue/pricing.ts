// Per-night recommended HP rate from facts that differ by date.
// Replaces the AI copying a fixed number (e.g. 380) on every low day.

export const AI_BAND = 0.05;
export const RAISE_FROM_OCCUPANCY = 60;

function clamp(value: number, low: number, high: number) {
  return Math.min(high, Math.max(low, value));
}

export function leadTimeDays(todayIso: string, stayIso: string) {
  const today = Date.parse(`${todayIso}T00:00:00.000Z`);
  const stay = Date.parse(`${stayIso}T00:00:00.000Z`);
  if (!Number.isFinite(today) || !Number.isFinite(stay)) return 0;
  return Math.max(0, Math.round((stay - today) / 86_400_000));
}

// Fri / Sat / Sun in UTC for hotel-local ISO dates stored as YYYY-MM-DD.
export function isWeekendStay(iso: string) {
  const day = new Date(`${iso}T00:00:00.000Z`).getUTCDay();
  return day === 5 || day === 6 || day === 0;
}

export type BaselineInput = {
  occupancy: number;
  current: number | null;
  competitorComparable: number | null;
  pickupPoints: number | null;
  leadDays: number;
  weekend: boolean;
  promotion: boolean;
  soldOutCompetitors: number;
};

// - occupancy: raise from ~60 %, stronger when fuller; small cut only when soft and far out
// - competitor (HP-equivalent): gentle pull, never forces a cut on busy / weekend nights
// - pickup: rooms booked in the last 7 days for this stay date
// - lead time: cuts farther out are smaller; last-minute soft nights do not get deep discounts
// - promotion: no extra cut on marked campaign nights
export function baselineRate(input: BaselineInput) {
  const { occupancy, current, competitorComparable, pickupPoints, leadDays, weekend, promotion, soldOutCompetitors } = input;
  if (current == null || current <= 0) return null;

  let occupancyMove = 0;
  if (occupancy >= 85) occupancyMove = 0.1;
  else if (occupancy >= 70) occupancyMove = 0.06;
  else if (occupancy >= RAISE_FROM_OCCUPANCY) occupancyMove = 0.03;
  else if (occupancy >= 45) occupancyMove = 0;
  else if (occupancy >= 25) occupancyMove = -0.02;
  else occupancyMove = -0.04;

  if (weekend && occupancy >= 50) occupancyMove = Math.max(occupancyMove, 0.05);
  if (weekend && occupancy >= RAISE_FROM_OCCUPANCY) occupancyMove = Math.max(occupancyMove, 0.08);

  let competitorMove = 0;
  if (competitorComparable != null && competitorComparable > 0) {
    competitorMove = clamp(((competitorComparable - current) / current) * 0.2, -0.04, 0.04);
    if ((occupancy >= RAISE_FROM_OCCUPANCY || weekend) && competitorMove < 0) competitorMove = 0;
    if (occupancy <= 30 && competitorMove > 0) competitorMove = 0;
  }

  const pickupMove = pickupPoints == null ? 0 : clamp(pickupPoints * 0.004, 0, 0.05);
  const soldOutMove = soldOutCompetitors > 0 ? Math.min(0.03, soldOutCompetitors * 0.01) : 0;

  // Far from arrival: avoid cutting margin for a soft book that will not come from −14 €.
  let leadCutScale = 1;
  if (occupancy < RAISE_FROM_OCCUPANCY && leadDays >= 10) leadCutScale = 0.35;
  else if (occupancy < RAISE_FROM_OCCUPANCY && leadDays >= 5) leadCutScale = 0.6;

  let move = occupancyMove + competitorMove + pickupMove + soldOutMove;
  if (move < 0) move *= leadCutScale;
  if (promotion && move < 0) move = 0;

  move = clamp(move, -0.08, 0.12);
  return Math.max(1, Math.round(current * (1 + move)));
}

// AI may fine-tune within ±5 % of the calculated rate, and never outside −8 % / +12 % of current.
export function boundedRate(aiRate: number | null, baseline: number | null, current: number | null = null) {
  if (baseline == null) return null;
  if (aiRate == null) return baseline;
  let rate = clamp(aiRate, baseline * (1 - AI_BAND), baseline * (1 + AI_BAND));
  if (current != null && current > 0) rate = clamp(rate, current * 0.92, current * 1.12);
  return Math.round(rate);
}
