/**
 * Dividends of a stock or ETF book (ENG-378): what the positions paid in
 * the last twelve months, what they are expected to pay in the next
 * twelve, and the dividends coming up.
 *
 * - Received: the "dividend" rows of the subcategory's activity
 *   (services/portfolio/activity.ts; SnapTrade DIVIDEND, REI and
 *   STOCK_DIVIDEND). Bitpanda books a security's dividend into the fiat
 *   wallet without naming the security, and a DKB depot's income
 *   bookings are not read (securityTrades.ts reads trades only), so
 *   neither can count here.
 * - Expected: units × the annual rate per unit Yahoo reports
 *   (services/pricing/yahooFundMetadata.ts annualDividendRate), in EUR at
 *   today's rate. An estimate: rates change, and a fund's is its yield.
 * - Upcoming: the next ex-dividend and payment dates Yahoo knows, with
 *   units × the last dividend paid as the expected amount.
 *
 * Framework-free: the Convex metadata view (amounts in EUR), the app and
 * vitest import it.
 */

import { daysBetween, parseIsoDate } from "../contracts/calendar";
import { toBase, type FxRates } from "../finance/currency";
import { activityTotals, type ActivityRow } from "./activity";

/** The trailing window of the "received" figure, in days. */
export const TRAILING_DIVIDEND_DAYS = 365;

// ═══════════════════════════════════════════════════════════════
// Received
// ═══════════════════════════════════════════════════════════════

export interface TrailingDividends {
  /** Dividends received in the window, in the currency of `amountOf` */
  total: number;
  count: number;
  /** Dividend rows in the window with no rate into that currency: left out */
  notConverted: number;
}

/**
 * The dividends of `rows` dated within the TRAILING_DIVIDEND_DAYS up to
 * and including `todayIso`, summed by `amountOf` (activityTotals).
 * Rows without a readable date are left out.
 */
export function trailingDividends<T extends Pick<ActivityRow, "type" | "date">>(
  rows: readonly T[],
  todayIso: string,
  amountOf: (row: T) => number | null,
  windowDays: number = TRAILING_DIVIDEND_DAYS,
): TrailingDividends {
  const today = parseIsoDate(todayIso);
  const inWindow = rows.filter((row) => {
    if (row.type !== "dividend" || !row.date || !today) return false;
    const day = parseIsoDate(row.date);
    if (!day) return false;
    const age = daysBetween(day, today);
    return age >= 0 && age < windowDays;
  });
  const totals = activityTotals(inWindow, amountOf);
  return {
    total: totals.dividends,
    count: totals.dividendCount,
    notConverted: totals.notConverted,
  };
}

// ═══════════════════════════════════════════════════════════════
// Expected
// ═══════════════════════════════════════════════════════════════

/** What Yahoo says of a security's dividend (securityMetadata fields). */
export interface DividendFacts {
  /** Annual dividend per unit, in `currency`; 0: pays none */
  dividendRate?: number;
  lastDividendValue?: number;
  currency?: string;
}

/** A holding's expected dividends, in EUR. */
export interface HoldingDividends {
  /** Units × annual rate; absent when the rate or its currency is unknown */
  annualBase?: number;
  /** Units × the last dividend paid: the next payment's expected size */
  nextBase?: number;
}

/**
 * A holding's expected dividends in EUR at today's `rates`. A short or
 * empty position expects none; a figure whose currency has no rate is
 * left out, never taken as 0.
 */
export function holdingDividends(
  quantity: number,
  facts: DividendFacts,
  rates: FxRates,
): HoldingDividends {
  if (!(quantity > 0) || !facts.currency) return {};
  const inEur = (perUnit: number | undefined) => {
    if (perUnit === undefined || !(perUnit >= 0)) return undefined;
    const converted = toBase(quantity * perUnit, facts.currency, rates);
    return converted.ok ? converted.value : undefined;
  };
  const annualBase = inEur(facts.dividendRate);
  const nextBase = facts.dividendRate === 0 ? undefined : inEur(facts.lastDividendValue);
  return {
    ...(annualBase !== undefined ? { annualBase } : {}),
    ...(nextBase !== undefined ? { nextBase } : {}),
  };
}

export interface ForwardIncomeInput {
  /** The position's value, in the currency of `annual` */
  value: number;
  /** Expected dividends per year; null when unknown */
  annual: number | null;
}

export interface ForwardIncome {
  /** Expected dividends over the next twelve months */
  total: number;
  /** total / coveredValue: the book's forward yield; null without coverage */
  yield: number | null;
  /** Value of the positions with a known rate */
  coveredValue: number;
  /** coveredValue / the book's value, 0..1; null for an empty book */
  coverage: number | null;
  /** Positions with no known rate: left out, never counted as paying 0 */
  unknownCount: number;
}

/** The forward twelve-month dividend income of a book. */
export function forwardIncome(positions: readonly ForwardIncomeInput[]): ForwardIncome {
  let total = 0;
  let coveredValue = 0;
  let value = 0;
  let unknownCount = 0;
  for (const p of positions) {
    if (!(p.value > 0)) continue;
    value += p.value;
    if (p.annual === null || !Number.isFinite(p.annual)) {
      unknownCount++;
      continue;
    }
    total += p.annual;
    coveredValue += p.value;
  }
  return {
    total,
    yield: coveredValue > 0 ? total / coveredValue : null,
    coveredValue,
    coverage: value > 0 ? coveredValue / value : null,
    unknownCount,
  };
}

// ═══════════════════════════════════════════════════════════════
// Upcoming
// ═══════════════════════════════════════════════════════════════

export interface DividendEventInput {
  id: string;
  name: string;
  symbol?: string;
  /** YYYY-MM-DD */
  exDividendDate?: string;
  payDate?: string;
  /** Expected amount of the payment; null when unknown */
  amount: number | null;
}

export interface UpcomingDividend extends DividendEventInput {
  /** The date it is listed under: the ex-date until it passes, then the payment date */
  date: string;
  /** Days from today to `date` */
  daysUntil: number;
  /** The ex-date has passed: the dividend is earned, only the payment is to come */
  earned: boolean;
}

/**
 * The dividends to come, soonest first: those whose ex-date or payment
 * date is today or later (Yahoo keeps the last ex-date until the next
 * one is set, so a past one is left out once it is also paid).
 */
export function upcomingDividends(
  events: readonly DividendEventInput[],
  todayIso: string,
): UpcomingDividend[] {
  const today = parseIsoDate(todayIso);
  if (!today) return [];
  const daysFromToday = (iso: string | undefined) => {
    const day = iso ? parseIsoDate(iso) : null;
    return day ? daysBetween(today, day) : null;
  };
  const upcoming: UpcomingDividend[] = [];
  for (const event of events) {
    const exDays = daysFromToday(event.exDividendDate);
    const payDays = daysFromToday(event.payDate);
    if (exDays !== null && exDays >= 0) {
      upcoming.push({ ...event, date: event.exDividendDate!, daysUntil: exDays, earned: false });
    } else if (payDays !== null && payDays >= 0) {
      upcoming.push({ ...event, date: event.payDate!, daysUntil: payDays, earned: exDays !== null });
    }
  }
  return upcoming.sort(
    (a, b) => a.daysUntil - b.daysUntil || a.name.localeCompare(b.name),
  );
}
