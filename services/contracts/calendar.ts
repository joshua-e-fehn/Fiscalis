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

export type HolidayRegion = "EU" | "UK" | "US";

const EU_CURRENCIES = new Set([
  "EUR", "CHF", "SEK", "DKK", "PLN", "CZK", "HUF", "RON", "BGN", "NOK",
]);

/** Map ISO 4217 currency to its primary settlement holiday calendar. */
export function holidayRegionForCurrency(
  currency?: string,
): HolidayRegion | undefined {
  if (!currency) return undefined;
  const code = currency.toUpperCase();
  if (code === "GBP") return "UK";
  if (code === "USD") return "US";
  if (EU_CURRENCIES.has(code)) return "EU";
  return undefined;
}

/** Meeus/Jones/Butcher Gregorian Easter Sunday. */
export function easterSunday(year: number): CivilDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { year, month, day };
}

function nthWeekdayOfMonth(
  year: number,
  month: number,
  weekday: number,
  nth: number,
): number {
  const firstDow = dayOfWeek({ year, month, day: 1 });
  const offset = (weekday - firstDow + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  return toEpochDays({ year, month, day });
}

function lastWeekdayOfMonth(
  year: number,
  month: number,
  weekday: number,
): number {
  const lastDay = daysInMonth(year, month);
  const lastDow = dayOfWeek({ year, month, day: lastDay });
  const offset = (lastDow - weekday + 7) % 7;
  return toEpochDays({ year, month, day: lastDay - offset });
}

function usObserved(year: number, month: number, day: number): number {
  const e = toEpochDays({ year, month, day });
  const dow = dayOfWeekFromEpoch(e);
  if (dow === 6) return e - 1; // Sat -> Fri
  if (dow === 0) return e + 1; // Sun -> Mon
  return e;
}

function ukObserved(year: number, month: number, day: number): number {
  const e = toEpochDays({ year, month, day });
  const dow = dayOfWeekFromEpoch(e);
  if (dow === 6) return e + 2; // Sat -> Mon
  if (dow === 0) return e + 1; // Sun -> Mon
  return e;
}

const holidayCache = new Map<string, ReadonlySet<number>>();

/**
 * Epoch-day set of bank holidays for `year` and `region`:
 *  - `EU`: ECB TARGET2 pan-Eurozone SEPA holidays (Jan 1, Good Friday, Easter Monday,
 *          May 1, Dec 25, Dec 26) + major pan-EU banking holidays (Ascension, Whit Monday,
 *          Aug 15, Oct 3, Nov 1).
 *  - `UK`: England & Wales / BACS bank holidays (New Year, Good Friday, Easter Monday,
 *          Early May, Spring, Summer, Christmas & Boxing Day observed).
 *  - `US`: Federal Reserve / ACH holidays (New Year, MLK, Presidents', Memorial,
 *          Juneteenth, Independence, Labor, Columbus, Veterans, Thanksgiving, Christmas).
 */
export function bankHolidaysForYear(
  year: number,
  region: HolidayRegion,
): ReadonlySet<number> {
  const key = `${region}:${year}`;
  const cached = holidayCache.get(key);
  if (cached) return cached;

  const set = new Set<number>();
  const easter = toEpochDays(easterSunday(year));

  if (region === "EU") {
    // ECB TARGET2 SEPA settlement holidays (all 20 Eurozone countries)
    set.add(toEpochDays({ year, month: 1, day: 1 })); // New Year's Day
    set.add(easter - 2); // Good Friday
    set.add(easter + 1); // Easter Monday
    set.add(toEpochDays({ year, month: 5, day: 1 })); // Labour Day
    set.add(toEpochDays({ year, month: 12, day: 25 })); // Christmas Day
    set.add(toEpochDays({ year, month: 12, day: 26 })); // Boxing / St. Stephen's Day
    // Major EU national bank holidays (DE/FR/IT/ES/AT/BE/NL)
    set.add(easter + 39); // Ascension Day
    set.add(easter + 50); // Whit Monday
    set.add(toEpochDays({ year, month: 8, day: 15 })); // Assumption Day
    set.add(toEpochDays({ year, month: 10, day: 3 })); // German Unity Day
    set.add(toEpochDays({ year, month: 11, day: 1 })); // All Saints' Day
  } else if (region === "UK") {
    set.add(ukObserved(year, 1, 1)); // New Year's Day
    set.add(easter - 2); // Good Friday
    set.add(easter + 1); // Easter Monday
    set.add(nthWeekdayOfMonth(year, 5, 1, 1)); // Early May Bank Holiday
    set.add(lastWeekdayOfMonth(year, 5, 1)); // Spring Bank Holiday
    set.add(lastWeekdayOfMonth(year, 8, 1)); // Summer Bank Holiday
    // Christmas & Boxing Day (handle weekend collisions: Sat+Sun -> Mon+Tue)
    const xmas = toEpochDays({ year, month: 12, day: 25 });
    const boxing = toEpochDays({ year, month: 12, day: 26 });
    const xmasDow = dayOfWeekFromEpoch(xmas);
    if (xmasDow === 6) {
      set.add(xmas + 2); // Mon Dec 27
      set.add(xmas + 3); // Tue Dec 28
    } else if (xmasDow === 0) {
      set.add(xmas + 1); // Mon Dec 26
      set.add(xmas + 2); // Tue Dec 27
    } else if (xmasDow === 5) {
      set.add(xmas); // Fri Dec 25
      set.add(boxing + 2); // Mon Dec 28
    } else {
      set.add(xmas);
      set.add(boxing);
    }
  } else if (region === "US") {
    set.add(usObserved(year, 1, 1)); // New Year's Day
    set.add(nthWeekdayOfMonth(year, 1, 1, 3)); // MLK Day
    set.add(nthWeekdayOfMonth(year, 2, 1, 3)); // Presidents' Day
    set.add(lastWeekdayOfMonth(year, 5, 1)); // Memorial Day
    set.add(usObserved(year, 6, 19)); // Juneteenth
    set.add(usObserved(year, 7, 4)); // Independence Day
    set.add(nthWeekdayOfMonth(year, 9, 1, 1)); // Labor Day
    set.add(nthWeekdayOfMonth(year, 10, 1, 2)); // Columbus Day
    set.add(usObserved(year, 11, 11)); // Veterans Day
    set.add(nthWeekdayOfMonth(year, 11, 4, 4)); // Thanksgiving
    set.add(usObserved(year, 12, 25)); // Christmas Day
  }

  holidayCache.set(key, set);
  return set;
}

export function isBankHoliday(d: CivilDate, region?: HolidayRegion): boolean {
  if (!region) return false;
  return bankHolidaysForYear(d.year, region).has(toEpochDays(d));
}

function isNonBusinessEpochDay(
  epochDays: number,
  region?: HolidayRegion,
): boolean {
  const dow = dayOfWeekFromEpoch(epochDays);
  if (dow === 0 || dow === 6) return true;
  if (!region) return false;
  const year = fromEpochDays(epochDays).year;
  return bankHolidaysForYear(year, region).has(epochDays);
}

/** Roll weekends (and optional regional EU/UK/US bank holidays) forward to next business day. */
export function rollToBusinessDay(
  d: CivilDate,
  region?: HolidayRegion,
): CivilDate {
  let e = toEpochDays(d);
  // Bounded guard (at most 7 consecutive non-business days)
  for (let i = 0; i < 7 && isNonBusinessEpochDay(e, region); i++) {
    e++;
  }
  return fromEpochDays(e);
}

/**
 * Signed distance in business days between `actual` and `expected`.
 * Weekend and regional bank-holiday settlement shifts have distance 0.
 */
export function businessDayDistance(
  actual: CivilDate,
  expected: CivilDate,
  region?: HolidayRegion,
): number {
  const rolledExpected = rollToBusinessDay(expected, region);
  const start = toEpochDays(rolledExpected);
  const end = toEpochDays(actual);
  const rawDays = end - start;
  if (rawDays === 0) return 0;

  const sign = rawDays > 0 ? 1 : -1;
  const lo = sign > 0 ? start : end;
  const hi = sign > 0 ? end : start;
  const totalDays = hi - lo;

  if (!region) {
    const fullWeeks = Math.floor(totalDays / 7);
    let biz = fullWeeks * 5;
    const rem = totalDays - fullWeeks * 7;
    for (let i = 1; i <= rem; i++) {
      const dow = dayOfWeekFromEpoch(lo + fullWeeks * 7 + i);
      if (dow !== 0 && dow !== 6) biz++;
    }
    return sign * biz;
  }

  // With regional bank holidays: O(totalDays) for short spans, O(1) approx for very long spans
  if (totalDays > 45) {
    return sign * Math.round((totalDays * 5) / 7);
  }
  let biz = 0;
  for (let e = lo + 1; e <= hi; e++) {
    if (!isNonBusinessEpochDay(e, region)) biz++;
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
