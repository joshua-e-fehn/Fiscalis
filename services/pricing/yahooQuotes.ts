/**
 * Yahoo Finance as the price source of securities a bank depot holds
 * (services/banking/securityTrades.ts). Two public, keyless endpoints:
 * the search finds the listings of an ISIN, the chart endpoint gives each
 * listing's last price. The API is unofficial; a changed payload reads as
 * no listings, and the holding falls back to its cost.
 *
 * Framework-free: imported by Convex functions and vitest.
 */

import type { SecurityListing } from "../banking/securityTrades";

export const YAHOO_SEARCH_URL = "https://query2.finance.yahoo.com/v1/finance/search";
export const YAHOO_CHART_URL = "https://query2.finance.yahoo.com/v8/finance/chart";

/** Listings priced per ISIN, each one chart request. */
export const MAX_LISTINGS_PER_ISIN = 6;

/** Hours between price refreshes; fund prices change once a day. */
export const SECURITY_PRICE_REFRESH_HOURS = 3;

export function yahooSearchUrl(isin: string): string {
  return `${YAHOO_SEARCH_URL}?q=${encodeURIComponent(isin)}&quotesCount=${MAX_LISTINGS_PER_ISIN}&newsCount=0`;
}

/**
 * A listing's daily chart over `range` (one of Yahoo's ranges: "5d",
 * "1mo", "1y", "5y", ...): the last price in its meta, the daily closes in
 * its indicators (chartDailyCloses).
 */
export function yahooChartUrl(symbol: string, range = "5d"): string {
  return `${YAHOO_CHART_URL}/${encodeURIComponent(symbol)}?range=${encodeURIComponent(range)}&interval=1d`;
}

export interface YahooSearchHit {
  symbol: string;
  quoteType?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** The listings a search response names, in Yahoo's order. */
export function searchHits(payload: unknown): YahooSearchHit[] {
  const quotes = isRecord(payload) ? payload.quotes : undefined;
  if (!Array.isArray(quotes)) return [];
  return quotes.flatMap((q) =>
    isRecord(q) && typeof q.symbol === "string" && q.symbol
      ? [
          {
            symbol: q.symbol,
            ...(typeof q.quoteType === "string" ? { quoteType: q.quoteType } : {}),
          },
        ]
      : [],
  );
}

/**
 * A chart response's last price as a listing; null when it has none. The
 * quote type is the search hit's when given, else the chart's own
 * `instrumentType`; the name is the listing's long name.
 */
export function chartListing(
  payload: unknown,
  quoteType?: string,
): SecurityListing | null {
  const chart = isRecord(payload) ? payload.chart : undefined;
  const result = isRecord(chart) && Array.isArray(chart.result) ? chart.result[0] : undefined;
  const meta = isRecord(result) ? result.meta : undefined;
  if (!isRecord(meta)) return null;
  const { symbol, regularMarketPrice, currency, regularMarketTime } = meta;
  const type =
    quoteType ?? (typeof meta.instrumentType === "string" ? meta.instrumentType : undefined);
  const name = [meta.longName, meta.shortName].find(
    (n): n is string => typeof n === "string" && n.trim() !== "",
  );
  if (
    typeof symbol !== "string" ||
    typeof regularMarketPrice !== "number" ||
    typeof currency !== "string" ||
    typeof regularMarketTime !== "number"
  ) {
    return null;
  }
  return {
    symbol,
    price: regularMarketPrice,
    currency,
    marketTime: regularMarketTime * 1000,
    ...(type ? { quoteType: type } : {}),
    ...(name ? { name: name.trim() } : {}),
  };
}

/** One trading day's close of a listing, in its currency. */
export interface DailyClose {
  /** The exchange's trading day, YYYY-MM-DD */
  date: string;
  close: number;
}

/**
 * The daily closes of a chart response, oldest first, one per trading
 * day; empty for an unexpected payload. The adjusted close is taken where
 * Yahoo gives one (distributions reinvested, a total return), else the
 * close. Each bar's timestamp is the session open in UTC; shifted by the
 * exchange's UTC offset it names the exchange's own day. Days without a
 * positive close (a holiday bar) are left out; a repeated day keeps its
 * last bar (today's live bar beside yesterday's).
 */
export function chartDailyCloses(payload: unknown): DailyClose[] {
  const chart = isRecord(payload) ? payload.chart : undefined;
  const result = isRecord(chart) && Array.isArray(chart.result) ? chart.result[0] : undefined;
  if (!isRecord(result) || !Array.isArray(result.timestamp)) return [];
  const meta = isRecord(result.meta) ? result.meta : {};
  const offsetMs = typeof meta.gmtoffset === "number" ? meta.gmtoffset * 1000 : 0;
  const indicators = isRecord(result.indicators) ? result.indicators : {};
  const series = (key: "adjclose" | "quote", field: string): unknown[] | null => {
    const list = indicators[key];
    const first = Array.isArray(list) ? list[0] : undefined;
    return isRecord(first) && Array.isArray(first[field]) ? first[field] : null;
  };
  const adjusted = series("adjclose", "adjclose");
  const plain = series("quote", "close");
  const byDay = new Map<string, number>();
  result.timestamp.forEach((ts, i) => {
    if (typeof ts !== "number" || !Number.isFinite(ts)) return;
    const value = [adjusted?.[i], plain?.[i]].find(
      (c): c is number => typeof c === "number" && Number.isFinite(c) && c > 0,
    );
    if (value === undefined) return;
    byDay.set(new Date(ts * 1000 + offsetMs).toISOString().slice(0, 10), value);
  });
  return [...byDay]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, close]) => ({ date, close }));
}
