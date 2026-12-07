/**
 * Pure civil-calendar helpers for contract cadence inference.
 * All date arithmetic runs in UTC to avoid local DST shifts.
 */

const DAY_MS = 86_400_000;

export interface CivilDate {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

export function parseIsoDate(iso: string): CivilDate | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.slice(0, 10));
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const maxDay = daysInMonth(year, month);
  if (day > maxDay) return null;
  return { year, month, day };
}

export function formatIsoDate(d: CivilDate): string {
  const y = String(d.year).padStart(4, "0");
  const m = String(d.month).padStart(2, "0");
  const day = String(d.day).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function toEpochDays(d: CivilDate): number {
  return Math.floor(Date.UTC(d.year, d.month - 1, d.day) / DAY_MS);
}

export function fromEpochDays(epochDays: number): CivilDate {
  const dt = new Date(epochDays * DAY_MS);
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  };
}

export function daysBetween(a: CivilDate, b: CivilDate): number {
  return toEpochDays(b) - toEpochDays(a);
}

export function addDays(d: CivilDate, days: number): CivilDate {
  return fromEpochDays(toEpochDays(d) + days);
}

/** Add `months` to `anchor`, clamping day to the target month's last day (29/30/31 safe). */
export function addMonthsClamped(anchor: CivilDate, months: number): CivilDate {
  const totalMonths = anchor.year * 12 + (anchor.month - 1) + months;
  const year = Math.floor(totalMonths / 12);
  const month = ((totalMonths % 12) + 12) % 12 + 1;
  const day = Math.min(anchor.day, daysInMonth(year, month));
  return { year, month, day };
}

/** 0 = Sunday .. 6 = Saturday (O(1) from epoch days; 1970-01-01 was Thursday = 4) */
export function dayOfWeek(d: CivilDate): number {
  const e = toEpochDays(d);
  return (((e + 4) % 7) + 7) % 7;
}

function dayOfWeekFromEpoch(epochDays: number): number {
  return (((epochDays + 4) % 7) + 7) % 7;
}

/** Roll Saturday/Sunday forward to Monday (standard SEPA/ACH settlement roll). */
export function rollToBusinessDay(d: CivilDate): CivilDate {
  const dow = dayOfWeek(d);
  if (dow === 6) return addDays(d, 2);
  if (dow === 0) return addDays(d, 1);
  return d;
}

/**
 * Signed distance in business days between `actual` and `expected` (O(1)).
 * Weekend settlement shifts (expected Sat/Sun, actual Mon) have distance 0.
 */
export function businessDayDistance(actual: CivilDate, expected: CivilDate): number {
  const rolledExpected = rollToBusinessDay(expected);
  const start = toEpochDays(rolledExpected);
  const end = toEpochDays(actual);
  const rawDays = end - start;
  if (rawDays === 0) return 0;

  const sign = rawDays > 0 ? 1 : -1;
  const lo = sign > 0 ? start : end;
  const hi = sign > 0 ? end : start;
  const totalDays = hi - lo;
  const fullWeeks = Math.floor(totalDays / 7);
  let biz = fullWeeks * 5;
  const rem = totalDays - fullWeeks * 7;
  for (let i = 1; i <= rem; i++) {
    const dow = dayOfWeekFromEpoch(lo + fullWeeks * 7 + i);
    if (dow !== 0 && dow !== 6) biz++;
  }
  return sign * biz;
}

/**
 * Circular mean resultant length R̄ ∈ [0, 1] for day-of-month concentration.
 * True monthly contracts cluster near one day of month (R̄ ≥ 0.80);
 * random frequent visits (e.g. groceries) spread around the circle (R̄ ≈ 0.1–0.4).
 */
export function dayOfMonthCircularConcentration(dates: CivilDate[]): number {
  if (dates.length === 0) return 0;
  let sumCos = 0;
  let sumSin = 0;
  for (const d of dates) {
    const dim = daysInMonth(d.year, d.month);
    const angle = (2 * Math.PI * (d.day - 1)) / dim;
    sumCos += Math.cos(angle);
    sumSin += Math.sin(angle);
  }
  return Math.hypot(sumCos, sumSin) / dates.length;
}
