/**
 * Benchmarks (ENG-379): a market index a subcategory's performance is
 * laid against on its chart, and the public market a private equity
 * account's PME (privateEquity.ts publicMarketEquivalent) compares it to.
 *
 * Each benchmark is an accumulating UCITS ETF listed on Xetra in EUR, so
 * its price is a total-return index in EUR, converted into the display
 * currency at each day's rate like the snapshots it is compared with. Its daily closes come from
 * Yahoo's chart endpoint (pricing/yahooQuotes.ts chartDailyCloses) into
 * Convex (convex/benchmarks.ts), five years backfilled on the first run,
 * refreshed by the daily sync; pages read the stored closes.
 *
 * Framework-free: imported by Convex functions, the app and vitest.
 */

import type { DailyClose } from "../pricing/yahooQuotes";

/** A benchmark's listing: its Yahoo symbol, an EUR (Xetra) listing. */
export interface BenchmarkListing {
  symbol: string;
}

/** The benchmarks offered, in the selector's order. */
export const BENCHMARKS = {
  /** iShares Core MSCI World UCITS ETF (Acc) */
  "msci-world": { symbol: "EUNL.DE" },
  /** iShares Core S&P 500 UCITS ETF (Acc) */
  sp500: { symbol: "SXR8.DE" },
  /** iShares Core MSCI EM IMI UCITS ETF (Acc) */
  "msci-em": { symbol: "IS3N.DE" },
} as const satisfies Record<string, BenchmarkListing>;

export type BenchmarkId = keyof typeof BENCHMARKS;

export const BENCHMARK_IDS = Object.keys(BENCHMARKS) as BenchmarkId[];

/** What a user picks: a benchmark, or none (no overlay). */
export const BENCHMARK_CHOICES = [...BENCHMARK_IDS, "none"] as const;
export type BenchmarkChoice = BenchmarkId | "none";

/** The benchmark of a user who has not picked one. */
export const DEFAULT_BENCHMARK: BenchmarkId = "msci-world";

export function isBenchmarkId(value: string): value is BenchmarkId {
  return Object.hasOwn(BENCHMARKS, value);
}

export function isBenchmarkChoice(value: string): value is BenchmarkChoice {
  return value === "none" || isBenchmarkId(value);
}

/**
 * The choice a stored setting stands for: the default when nothing (or
 * something no longer offered) is stored.
 */
export function benchmarkChoice(stored: string | null | undefined): BenchmarkChoice {
  return stored != null && isBenchmarkChoice(stored) ? stored : DEFAULT_BENCHMARK;
}

// ═══════════════════════════════════════════════════════════════
// Refreshing the stored closes
// ═══════════════════════════════════════════════════════════════

/** History the first refresh of a benchmark fetches (a Yahoo chart range). */
export const BENCHMARK_BACKFILL_RANGE = "5y";

const DAY_MS = 86_400_000;

/**
 * The Yahoo range a refresh fetches, from the latest stored close: the
 * full backfill without one, else the shortest range that still reaches
 * back past it (so a refresh that missed days fills them in, and a
 * corrected close of the last days is picked up).
 */
export function benchmarkFetchRange(latestDate: string | null, today: string): string {
  if (latestDate === null) return BENCHMARK_BACKFILL_RANGE;
  const gapDays = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${latestDate}T00:00:00Z`)) / DAY_MS;
  if (!Number.isFinite(gapDays)) return BENCHMARK_BACKFILL_RANGE;
  if (gapDays <= 20) return "1mo";
  if (gapDays <= 80) return "3mo";
  if (gapDays <= 350) return "1y";
  return BENCHMARK_BACKFILL_RANGE;
}

// ═══════════════════════════════════════════════════════════════
// Reading the closes
// ═══════════════════════════════════════════════════════════════

/**
 * The benchmark's level on a day: the last close on or before it (a
 * weekend or holiday holds the previous close), null before the first.
 *
 * @param closes oldest first
 * @param day YYYY-MM-DD
 */
export function closeOnOrBefore(closes: readonly DailyClose[], day: string): number | null {
  let lo = 0;
  let hi = closes.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (closes[mid].date <= day) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found === -1 ? null : closes[found].close;
}

/**
 * Hours after UTC midnight by which a benchmark's close is known: Xetra
 * closes at 17:30 CET (16:30 UTC; 15:30 UTC in summer). Before that a
 * day's snapshot still holds the previous close.
 */
export const BENCHMARK_CLOSE_UTC_HOURS = 17;

/**
 * The benchmark's level at a moment: the last close of a session that had
 * ended by then (closeOnOrBefore of the day BENCHMARK_CLOSE_UTC_HOURS
 * earlier). A snapshot taken by the 06:00 UTC daily sync holds the market
 * prices of the day before, so it is compared with that day's close, not
 * with the close of a session that had not yet opened.
 *
 * @param closes oldest first
 */
export function benchmarkLevelAt(
  closes: readonly DailyClose[],
  timestamp: number,
): number | null {
  const day = new Date(timestamp - BENCHMARK_CLOSE_UTC_HOURS * 3_600_000)
    .toISOString()
    .slice(0, 10);
  return closeOnOrBefore(closes, day);
}

/**
 * The benchmark laid over a return series, in % since the series' start:
 * rebased where the series and the benchmark are first both known, to the
 * series' return there (0 at the range start), then moving with the
 * benchmark's level. A point before that, or without a level, is null.
 * Comparable with the series because both are returns of the same span:
 * the series' a time-weighted one (net of money moved in or out), the
 * benchmark's a price index's (nothing moves in or out of it).
 *
 * @param series the portfolio's cumulative return, in %, in time order
 * @param levelOn the benchmark's level on a timestamp, null when unknown
 */
export function benchmarkOverlay(
  series: readonly { timestamp: number; returnPercent: number | null }[],
  levelOn: (timestamp: number) => number | null,
): (number | null)[] {
  let base: number | null = null;
  return series.map((point) => {
    const level = levelOn(point.timestamp);
    if (level === null || !(level > 0)) return null;
    if (base === null) {
      if (point.returnPercent === null) return null;
      base = (1 + point.returnPercent / 100) / level;
    }
    return (base * level - 1) * 100;
  });
}
