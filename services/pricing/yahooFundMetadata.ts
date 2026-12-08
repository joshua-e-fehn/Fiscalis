/**
 * Fund and security metadata from Yahoo Finance (ENG-351): the total
 * expense ratio (TER), accumulating or distributing, NAV, fund family,
 * a stock's sector, and an ETF's top-10 holdings and sector weights.
 *
 * Source: Yahoo's unofficial quoteSummary endpoint (verified 2026-12-08).
 * Unlike the search and chart endpoints (yahooQuotes.ts) it needs a
 * session: a cookie from https://fc.yahoo.com (any status, only the
 * Set-Cookie matters), then a "crumb" from /v1/test/getcrumb sent with that
 * cookie, then quoteSummary with the cookie and `&crumb=`. Without the
 * crumb Yahoo answers 401.
 *
 * What it has, seen on real payloads (fixtures/yahooQuoteSummary.json):
 * - IWDA.AS: TER 0.20%, yield 0, "(Acc)" in the name, top 10 + sectors
 * - VWCE.DE: no TER at all, so it stays unknown and is never taken as 0
 * - VWRL.AS: yield 1.35%, a distributing fund
 * - AAPL: a stock, with sector / industry / country and a dividend yield
 * - KO: a stock's dividend (ENG-378): the forward annual rate per share
 *   (summaryDetail.dividendRate), the trailing one, the next ex-dividend
 *   and payment dates (calendarEvents) and the last payment per share
 *   (defaultKeyStatistics.lastDividendValue). An ETF has no rate or
 *   calendar, only its yield, which with its market price gives the rate.
 * - European `0P…` fund symbols: "Quote not found", no metadata
 *
 * The parser is null-safe throughout: a field Yahoo leaves out or changes
 * reads as null, and a payload without a result reads as null.
 *
 * Framework-free: imported by Convex functions and vitest.
 */

import { bitpandaListingTicker } from "../bitpanda/securityListing";
import { normalizeCurrency } from "../finance/currency";

export const YAHOO_COOKIE_URL = "https://fc.yahoo.com";
export const YAHOO_CRUMB_URL = "https://query2.finance.yahoo.com/v1/test/getcrumb";
export const YAHOO_QUOTE_SUMMARY_URL =
  "https://query2.finance.yahoo.com/v10/finance/quoteSummary";

/** The quoteSummary modules FundMetadata is read from. */
export const FUND_METADATA_MODULES = [
  "fundProfile",
  "summaryDetail",
  "price",
  "assetProfile",
  "topHoldings",
  "calendarEvents",
  "defaultKeyStatistics",
] as const;

/** Days between metadata refreshes: a TER or a top-10 changes rarely. */
export const SECURITY_METADATA_REFRESH_DAYS = 7;

/**
 * A stored row younger than this is not fetched again: a run after a sync
 * only reads the securities that are new or due, and the weekly run reads
 * every one (a day of slack, so a late cron still refreshes them).
 */
export const SECURITY_METADATA_FRESH_MS =
  (SECURITY_METADATA_REFRESH_DAYS - 1) * 86_400_000;

/** Yahoo symbols tried per security before giving up on it. */
export const MAX_METADATA_CANDIDATES = 3;

export function yahooQuoteSummaryUrl(symbol: string, crumb: string): string {
  return `${YAHOO_QUOTE_SUMMARY_URL}/${encodeURIComponent(symbol)}?modules=${FUND_METADATA_MODULES.join(",")}&crumb=${encodeURIComponent(crumb)}`;
}

/** A crumb is a short token; anything else (an HTML page, an error) is none. */
const CRUMB = /^[A-Za-z0-9./_\-]{4,64}$/;

/** The crumb in a getcrumb response body, or null when it is not one. */
export function parseCrumb(body: string): string | null {
  const crumb = body.trim();
  return CRUMB.test(crumb) ? crumb : null;
}

/**
 * The Cookie header for the Set-Cookie headers of the fc.yahoo.com
 * response: each cookie's `name=value`, attributes dropped. Empty when
 * there is none.
 */
export function cookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((c) => c.split(";")[0].trim())
    .filter((pair) => /^[^=\s]+=/.test(pair))
    .join("; ");
}

// ═══════════════════════════════════════════════════════════════
// Parsing
// ═══════════════════════════════════════════════════════════════

export type Distribution = "accumulating" | "distributing";

/** One of a fund's largest holdings. */
export interface FundHolding {
  /** Yahoo symbol of the holding ("AAPL", "2330.TW"); its name when none */
  symbol: string;
  name: string;
  /** Share of the fund, 0..1 */
  weight: number;
}

/** What Yahoo knows about one security; null where it says nothing. */
export interface FundMetadata {
  /** Total expense ratio per year as a fraction (0.002 = 0.20%) */
  ter: number | null;
  distribution: Distribution | null;
  /** Net asset value per unit, in `currency` */
  navPrice: number | null;
  /** When Yahoo's quote (and so the NAV) was last set (ms) */
  navDate: number | null;
  currency: string | null;
  /** The fund house ("Vanguard Group (Ireland) Limited") */
  family: string | null;
  /** EQUITY, ETF, MUTUALFUND, ... */
  quoteType: string | null;
  name: string | null;
  /** Stocks only (assetProfile) */
  sector: string | null;
  industry: string | null;
  country: string | null;
  /** The fund's top 10 holdings, largest first; empty for a stock */
  topHoldings: FundHolding[];
  /** Sector (Yahoo's key, e.g. "technology") → share of the fund, 0..1 */
  sectorWeights: Record<string, number>;
  /**
   * Dividends a unit pays per year, in `currency` (ENG-378): the forward
   * rate, else the trailing one, else a fund's yield × market price; 0
   * for an accumulating fund; null when unknown (annualDividendRate)
   */
  dividendRate: number | null;
  /** The next (or latest) ex-dividend date Yahoo knows, YYYY-MM-DD */
  exDividendDate: string | null;
  /** The payment date of that dividend, YYYY-MM-DD */
  dividendPayDate: string | null;
  /** The latest dividend per unit, in `currency` (pence on a GBp listing) */
  lastDividendValue: number | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A `{ raw }` number Yahoo wraps its values in, or a bare number. */
function raw(value: unknown): number | null {
  const n = isRecord(value) ? value.raw : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** A plausible TER: a fund charging 10% a year or more is a misread. */
export const MAX_TER = 0.1;

/** Share-class words in a fund's name, as the issuers write them. */
const ACCUMULATING_NAME = /\b(acc|accumulating|accumulation|thesaurierend)\b/i;
const DISTRIBUTING_NAME = /\b(dist|dis|distributing|distribution|inc|income|ausschüttend)\b/i;
/** Fund quote types: only funds are accumulating or distributing. */
const FUND_QUOTE_TYPES = new Set(["ETF", "MUTUALFUND"]);

/**
 * Accumulating or distributing: the share class its name states first
 * ("… USD (Acc)", "… Distributing"), else a fund with a positive yield
 * distributes and one with a reported yield of 0 accumulates. Null for a
 * stock, and when the fund reports no yield and its name says nothing.
 */
export function fundDistribution(
  quoteType: string | null,
  name: string | null,
  yieldRate: number | null,
): Distribution | null {
  if (!quoteType || !FUND_QUOTE_TYPES.has(quoteType.toUpperCase())) return null;
  if (name) {
    const acc = ACCUMULATING_NAME.test(name);
    const dist = DISTRIBUTING_NAME.test(name);
    if (acc !== dist) return acc ? "accumulating" : "distributing";
  }
  if (yieldRate === null) return null;
  return yieldRate > 0 ? "distributing" : "accumulating";
}

function parseHoldings(value: unknown): FundHolding[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((h): FundHolding[] => {
      if (!isRecord(h)) return [];
      const weight = raw(h.holdingPercent);
      const name = text(h.holdingName);
      const symbol = text(h.symbol) ?? name;
      if (weight === null || weight <= 0 || !symbol) return [];
      return [{ symbol, name: name ?? symbol, weight }];
    })
    .sort((a, b) => b.weight - a.weight);
}

/** [{ technology: { raw } }, …] → { technology: 0.306, … } */
function parseSectorWeights(value: unknown): Record<string, number> {
  const weights: Record<string, number> = {};
  if (!Array.isArray(value)) return weights;
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    for (const [sector, weight] of Object.entries(entry)) {
      const share = raw(weight);
      if (share !== null && share > 0) weights[sector] = share;
    }
  }
  return weights;
}

/** Epoch seconds (a Yahoo date) as YYYY-MM-DD in UTC; null when none. */
function isoDay(value: unknown): string | null {
  const seconds = raw(value);
  return seconds !== null && seconds > 0
    ? new Date(seconds * 1000).toISOString().slice(0, 10)
    : null;
}

/**
 * A unit's annual dividend, in the listing's quote unit: the forward
 * rate, else the trailing rate, else (a fund) its yield times its market
 * price; an accumulating fund without either pays 0. Null when nothing
 * says.
 *
 * Not the NAV: Yahoo gives it in the fund's base currency, not the
 * listing's (VWRL.AS: NAV 174.69 USD against a price of 160.38 EUR;
 * IUSA.L: NAV 72.03 USD against 5,528 GBp), so yield × NAV would be
 * stored under the wrong currency. The per-share rates are in the major
 * unit even on a minor-unit listing (ULVR.L: 1.56 GBP against a price of
 * 5,132 GBp); `quoteDivisor` (100 for GBp) brings them into the quote
 * unit, which is the unit `currency` names when the row is stored.
 */
export function annualDividendRate(input: {
  forwardRate: number | null;
  trailingRate: number | null;
  yieldRate: number | null;
  marketPrice: number | null;
  distribution: Distribution | null;
  quoteDivisor?: number;
}): number | null {
  const positive = (n: number | null) => (n !== null && n > 0 ? n : null);
  const rate = positive(input.forwardRate) ?? positive(input.trailingRate);
  if (rate !== null) return rate * (input.quoteDivisor ?? 1);
  if (input.yieldRate !== null && input.marketPrice !== null && input.marketPrice > 0) {
    return Math.max(0, input.yieldRate) * input.marketPrice;
  }
  if (input.distribution === "accumulating") return 0;
  // A stock that reports a rate of 0 pays none
  return input.forwardRate === 0 || input.trailingRate === 0 ? 0 : null;
}

/** A quoteSummary response's metadata; null when it has no result. */
export function parseFundMetadata(payload: unknown): FundMetadata | null {
  const summary = isRecord(payload) ? payload.quoteSummary : undefined;
  const result =
    isRecord(summary) && Array.isArray(summary.result) ? summary.result[0] : undefined;
  if (!isRecord(result)) return null;

  const fund = isRecord(result.fundProfile) ? result.fundProfile : {};
  const fees = isRecord(fund.feesExpensesInvestment) ? fund.feesExpensesInvestment : {};
  const detail = isRecord(result.summaryDetail) ? result.summaryDetail : {};
  const price = isRecord(result.price) ? result.price : {};
  const profile = isRecord(result.assetProfile) ? result.assetProfile : {};
  const top = isRecord(result.topHoldings) ? result.topHoldings : {};
  const calendar = isRecord(result.calendarEvents) ? result.calendarEvents : {};
  const stats = isRecord(result.defaultKeyStatistics) ? result.defaultKeyStatistics : {};

  const ter = raw(fees.annualReportExpenseRatio);
  const quoteType = text(price.quoteType)?.toUpperCase() ?? null;
  const name = text(price.longName) ?? text(price.shortName);
  const yieldRate =
    raw(detail.yield) ?? raw(detail.dividendYield) ?? raw(detail.trailingAnnualDividendYield);
  const marketTime = raw(price.regularMarketTime);
  const distribution = fundDistribution(quoteType, name, yieldRate);
  const navPrice = raw(detail.navPrice);
  const currency = text(price.currency) ?? text(detail.currency);
  // Per-share dividends are in the major unit; the row is in the quote's
  const quoteDivisor = normalizeCurrency(currency)?.divisor ?? 1;
  const lastDividend = raw(stats.lastDividendValue);

  return {
    ter: ter !== null && ter >= 0 && ter < MAX_TER ? ter : null,
    distribution,
    navPrice,
    navDate: marketTime !== null ? marketTime * 1000 : null,
    currency,
    family: text(fund.family),
    quoteType,
    name,
    sector: text(profile.sector),
    industry: text(profile.industry),
    country: text(profile.country),
    topHoldings: parseHoldings(top.holdings),
    sectorWeights: parseSectorWeights(top.sectorWeightings),
    dividendRate: annualDividendRate({
      forwardRate: raw(detail.dividendRate),
      trailingRate: raw(detail.trailingAnnualDividendRate),
      yieldRate: raw(detail.yield),
      marketPrice:
        raw(price.regularMarketPrice) ??
        raw(detail.regularMarketPreviousClose) ??
        raw(detail.previousClose),
      distribution,
      quoteDivisor,
    }),
    exDividendDate: isoDay(calendar.exDividendDate) ?? isoDay(detail.exDividendDate),
    dividendPayDate: isoDay(calendar.dividendDate),
    lastDividendValue:
      lastDividend !== null && lastDividend > 0 ? lastDividend * quoteDivisor : null,
  };
}

/**
 * How much a read says beyond its quote type: a TER, holdings or a sector
 * count. Of the listings tried for a security the first that says
 * something is kept (VWRA.L has holdings where an exchange's copy has none).
 */
export function hasFundDetail(metadata: FundMetadata): boolean {
  return (
    metadata.ter !== null ||
    metadata.topHoldings.length > 0 ||
    metadata.sector !== null ||
    metadata.distribution !== null
  );
}

// ═══════════════════════════════════════════════════════════════
// Which Yahoo symbol describes a holding
// ═══════════════════════════════════════════════════════════════

/** An ISIN: country, nine characters, a check digit. */
const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;

export function isIsin(value: string | undefined | null): value is string {
  return typeof value === "string" && ISIN.test(value);
}

/**
 * The key a security's metadata is stored under: its ISIN when the holding
 * has one, else its ticker as the provider reports it (upper case). The
 * same key is computed when a sync stores it and when a query reads it, so
 * no lookup is needed to find a holding's row.
 */
export function securityMetadataKey(security: {
  isin?: string | null;
  symbol?: string | null;
}): string | null {
  const isin = security.isin?.trim().toUpperCase();
  if (isIsin(isin)) return isin;
  const symbol = security.symbol?.trim().toUpperCase();
  return symbol ? symbol : null;
}

/** Quote types a holding's metadata can come from. */
const SECURITY_QUOTE_TYPES = new Set(["ETF", "MUTUALFUND", "EQUITY"]);

/**
 * A Yahoo symbol that quoteSummary cannot describe: Morningstar `0P…`
 * fund ids and ISIN-named copies on Stuttgart (`IE00…SG`) return nothing.
 */
function undescribed(symbol: string): boolean {
  const base = symbol.split(".")[0].toUpperCase();
  return base.startsWith("0P") || isIsin(base);
}

/**
 * The Yahoo symbols to read a security's metadata from, in order, at most
 * MAX_METADATA_CANDIDATES: the ones already known for it (a stored
 * listing, a Bitpanda ETF's Xetra code), then the search hits of a
 * security type Yahoo can describe.
 */
export function metadataCandidates(
  known: readonly string[],
  hits: readonly { symbol: string; quoteType?: string }[],
): string[] {
  const searched = hits
    .filter((h) => !h.quoteType || SECURITY_QUOTE_TYPES.has(h.quoteType.toUpperCase()))
    .map((h) => h.symbol);
  const ordered = [...known, ...searched].filter((s) => s && !undescribed(s));
  return [...new Set(ordered)].slice(0, MAX_METADATA_CANDIDATES);
}

/** The equities subcategories whose holdings get metadata. */
export const METADATA_SUBCATEGORIES: ReadonlySet<string> = new Set([
  "etfs",
  "funds",
  "stocks",
]);

/** A held security to read metadata for. */
export interface HeldSecurity {
  /** securityMetadataKey: the ISIN, else the provider's ticker */
  key: string;
  isin?: string;
  /** What Yahoo's search is asked for: the ISIN, else the ticker */
  query: string;
  /** Yahoo symbols known to list it, tried before the search hits */
  known: string[];
}

/**
 * The security a holding is, for the metadata refresh; null when it has
 * no identifier. A Bitpanda ETF is read from its Xetra listing first, the
 * one that prices it (services/bitpanda/securityListing.ts).
 */
export function heldSecurity(holding: {
  source: "brokerPosition" | "bitpanda" | "bankDepot";
  symbol?: string | null;
  isin?: string | null;
  assetType?: string | null;
  /** A Yahoo listing already stored for it (a bank depot ISIN's price) */
  listing?: string | null;
}): HeldSecurity | null {
  const key = securityMetadataKey(holding);
  if (!key) return null;
  const isin = isIsin(key) ? key : undefined;
  const known: string[] = [];
  if (holding.listing) known.push(holding.listing);
  if (holding.source === "bitpanda" && holding.assetType === "etf" && holding.symbol) {
    known.push(bitpandaListingTicker(holding.symbol));
  }
  return { key, ...(isin ? { isin } : {}), query: key, known };
}

/** The securities of these holdings, one per key, their known symbols merged. */
export function uniqueSecurities(securities: readonly (HeldSecurity | null)[]): HeldSecurity[] {
  const byKey = new Map<string, HeldSecurity>();
  for (const s of securities) {
    if (!s) continue;
    const seen = byKey.get(s.key);
    byKey.set(
      s.key,
      seen ? { ...seen, known: [...new Set([...seen.known, ...s.known])] } : s,
    );
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** FundMetadata as stored: a null field is left out, never stored as 0. */
export type StoredFundMetadata = {
  [K in keyof FundMetadata]?: Exclude<FundMetadata[K], null>;
} & Pick<FundMetadata, "topHoldings" | "sectorWeights">;

export function storedFundMetadata(metadata: FundMetadata): StoredFundMetadata {
  const stored: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(metadata)) {
    if (value !== null) stored[field] = value;
  }
  return stored as StoredFundMetadata;
}
