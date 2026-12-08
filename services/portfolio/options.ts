/**
 * Option contracts (ENG-350): what an option position's symbol says about
 * the contract (underlying, expiry, call or put, strike) and the expiry
 * ladder of an options book.
 *
 * Symbols come in the OCC (Options Clearing Corporation) shape: a root of
 * up to six characters, the expiry as YYMMDD, C or P and the strike times
 * 1000 in eight digits. Brokers send it padded ("AAPL  250117C00150000",
 * the root space-filled to six, which is SnapTrade's option ticker) or
 * compact ("AAPL250117C00150000"). A symbol that is not OCC is read from
 * the name SnapTrade positions are stored with
 * (services/brokers/snaptradePosition.ts readOptionPosition:
 * "AAPL 2025-01-17 150 CALL"). Anything else is a contract with an
 * unknown expiry: listed, never dropped.
 *
 * Days to expiry are counted on the exchange's calendar, not the
 * viewer's: an OCC contract is a US-listed option and expires at the end
 * of its expiry date in New York (America/New_York, OPTIONS_EXCHANGE_TIME_ZONE).
 * "Today" is therefore the date in New York (exchangeToday), so a viewer
 * in Europe after midnight local time, or in Asia on the next morning,
 * still sees a contract expiring today as "today" and not as expired.
 *
 * Against the underlying's last price (Yahoo, stored by the security
 * price refresh, ENG-377) each contract is in, at or out of the money,
 * with its intrinsic value, its distance to the strike and, for a short
 * in the money close to expiry, an assignment-risk flag.
 *
 * Framework-free: the subcategory pages' Expiry ladder tab and the
 * options-expiring insight (insights.ts) read it, and the price refresh
 * (convex/assetPrices.ts) for the underlyings to quote.
 */

import { daysBetween, parseIsoDate } from "../contracts/calendar";
import { sameCurrencyUnit } from "../pricing/livePrices";

/** Contracts expiring within this many days are highlighted */
export const EXPIRING_SOON_DAYS = 14;

/**
 * Where OCC options are listed and expire: the US exchanges, on the
 * New York calendar.
 */
export const OPTIONS_EXCHANGE_TIME_ZONE = "America/New_York";

/**
 * The calendar date (YYYY-MM-DD) at `now` (ms) in the exchange's time
 * zone (OPTIONS_EXCHANGE_TIME_ZONE by default): the "today" days to
 * expiry are counted from.
 */
export function exchangeToday(
  now: number,
  timeZone: string = OPTIONS_EXCHANGE_TIME_ZONE,
): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(now));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export type OptionRight = "call" | "put";
export type OptionSide = "long" | "short";

export interface OptionContract {
  underlying: string;
  /** YYYY-MM-DD */
  expiry: string;
  right: OptionRight;
  strike: number;
}

/** OCC: root, YYMMDD, C/P, strike × 1000 in eight digits */
const OCC_PATTERN = /^([A-Z0-9.]{1,6}) *(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

/** The stored SnapTrade name: underlying, ISO expiry, strike, CALL/PUT */
const SNAPTRADE_NAME_PATTERN =
  /^(\S+) (\d{4}-\d{2}-\d{2})(?:T\S*)? (\d+(?:\.\d+)?) (CALL|PUT|C|P)$/;

function isoDate(year: number, month: string, day: string): string | null {
  const iso = `${year}-${month}-${day}`;
  return parseIsoDate(iso) ? iso : null;
}

/**
 * The contract an OCC symbol names, padded or compact; null when the
 * symbol is not one. A leading "-" (some brokers mark shorts so) and an
 * "O:" prefix are ignored.
 */
export function parseOccSymbol(symbol: string): OptionContract | null {
  const text = symbol.trim().toUpperCase().replace(/^-/, "").replace(/^O:/, "");
  const match = OCC_PATTERN.exec(text);
  if (!match) return null;
  const [, root, yy, mm, dd, right, strike] = match;
  const expiry = isoDate(2000 + Number(yy), mm, dd);
  if (!expiry) return null;
  return {
    underlying: root,
    expiry,
    right: right === "C" ? "call" : "put",
    strike: Number(strike) / 1000,
  };
}

/**
 * The contract a stored SnapTrade option name describes
 * ("AAPL 2025-01-17 150 CALL"); null otherwise.
 */
export function parseSnaptradeOptionName(name: string): OptionContract | null {
  const match = SNAPTRADE_NAME_PATTERN.exec(name.trim().toUpperCase());
  if (!match) return null;
  const [, underlying, date, strike, right] = match;
  if (!parseIsoDate(date)) return null;
  return {
    underlying,
    expiry: date,
    right: right.startsWith("C") ? "call" : "put",
    strike: Number(strike),
  };
}

/** The contract of an option position: its symbol first, then its name. */
export function parseOptionContract(
  symbol: string,
  name?: string,
): OptionContract | null {
  return (
    parseOccSymbol(symbol) ?? (name ? parseSnaptradeOptionName(name) : null)
  );
}

/** Days from `todayIso` to the expiry (negative once expired). */
export function daysToExpiry(expiry: string, todayIso: string): number | null {
  const end = parseIsoDate(expiry);
  const today = parseIsoDate(todayIso);
  return end && today ? daysBetween(today, end) : null;
}

/** A short position has a negative quantity (SnapTrade units). */
export function optionSide(quantity: number): OptionSide {
  return quantity < 0 ? "short" : "long";
}

// ═══════════════════════════════════════════════════════════════
// Expiry ladder
// ═══════════════════════════════════════════════════════════════

export interface OptionPositionInput {
  id: string;
  symbol: string;
  name?: string;
  /** Contracts; negative for a short position */
  quantity: number;
  /** Signed value in any one currency */
  value: number;
}

export interface OptionLadderRow<T extends OptionPositionInput> {
  position: T;
  /** Null when neither the symbol nor the name could be read */
  contract: OptionContract | null;
  side: OptionSide;
}

export type ExpiryStatus = "expired" | "soon" | "later" | "unknown";

export interface ExpiryGroup<T extends OptionPositionInput> {
  /** YYYY-MM-DD; null for the contracts whose expiry is unknown */
  expiry: string | null;
  daysToExpiry: number | null;
  status: ExpiryStatus;
  rows: OptionLadderRow<T>[];
  /** Signed sum of the rows' values */
  value: number;
}

function expiryStatus(days: number | null, soonDays: number): ExpiryStatus {
  if (days === null) return "unknown";
  if (days < 0) return "expired";
  return days <= soonDays ? "soon" : "later";
}

/**
 * An options book grouped by expiry, soonest first, and the contracts
 * with an unknown expiry last. Within an expiry, by underlying, strike
 * and calls before puts.
 */
export function expiryLadder<T extends OptionPositionInput>(
  positions: readonly T[],
  todayIso: string,
  options?: { soonDays?: number },
): ExpiryGroup<T>[] {
  const soonDays = options?.soonDays ?? EXPIRING_SOON_DAYS;
  const groups = new Map<string | null, OptionLadderRow<T>[]>();
  for (const position of positions) {
    const contract = parseOptionContract(position.symbol, position.name);
    const key = contract?.expiry ?? null;
    const rows = groups.get(key) ?? [];
    rows.push({ position, contract, side: optionSide(position.quantity) });
    groups.set(key, rows);
  }

  const byContract = (a: OptionLadderRow<T>, b: OptionLadderRow<T>) => {
    if (!a.contract || !b.contract) {
      return a.position.symbol.localeCompare(b.position.symbol);
    }
    return (
      a.contract.underlying.localeCompare(b.contract.underlying) ||
      a.contract.strike - b.contract.strike ||
      a.contract.right.localeCompare(b.contract.right)
    );
  };

  return [...groups.entries()]
    .sort(([a], [b]) => {
      if (a === b) return 0;
      if (a === null) return 1;
      if (b === null) return -1;
      return a.localeCompare(b);
    })
    .map(([expiry, rows]) => {
      const days = expiry ? daysToExpiry(expiry, todayIso) : null;
      return {
        expiry,
        daysToExpiry: days,
        status: expiryStatus(days, soonDays),
        rows: rows.sort(byContract),
        value: rows.reduce((sum, r) => sum + r.position.value, 0),
      };
    });
}

// ═══════════════════════════════════════════════════════════════
// Moneyness and assignment risk (ENG-377)
// ═══════════════════════════════════════════════════════════════

/** Shares one standard US equity or index option contract covers. */
export const OPTION_MULTIPLIER = 100;

/**
 * An underlying within this fraction of the strike is at the money
 * (1%: a $150 strike is ATM from $148.50 to $151.50).
 */
export const ATM_BAND = 0.01;

/**
 * A short contract in the money with this many days or fewer to expiry
 * is flagged for assignment: it is likely to be exercised against the
 * writer at expiry, and early for an American option.
 */
export const ASSIGNMENT_RISK_DAYS = 7;

/**
 * OCC index roots and the Yahoo index they settle on. The weekly and
 * PM-settled roots (SPXW, NDXP, ...) track the same index.
 */
const INDEX_ROOTS: Record<string, string> = {
  SPX: "^SPX",
  SPXW: "^SPX",
  NDX: "^NDX",
  NDXP: "^NDX",
  RUT: "^RUT",
  RUTW: "^RUT",
  VIX: "^VIX",
  VIXW: "^VIX",
  // Yahoo has no plain-ticker price for these (XSP, DJX: a quote without
  // a price; OEX: not found), only the index (read 2026-12-08)
  XSP: "^XSP",
  OEX: "^OEX",
  XEO: "^OEX",
  DJX: "^DJX",
};

/**
 * The Yahoo symbol an OCC root is quoted under: an index root its index,
 * a class share with a dash (BRK.B → BRK-B). Null for an adjusted root
 * (a trailing digit, GOOGL1 after a corporate action): its deliverable is
 * not 100 shares of the plain underlying, so the plain quote would
 * mislead.
 */
export function yahooUnderlyingSymbol(root: string): string | null {
  const text = root.trim().toUpperCase();
  if (!text || /\d$/.test(text)) return null;
  return INDEX_ROOTS[text] ?? text.replace(/\./g, "-");
}

/**
 * The Yahoo symbols of the underlyings of some option positions, each
 * once, sorted: what the price refresh fetches a quote for. Positions
 * whose contract cannot be read are left out.
 */
export function optionUnderlyingSymbols(
  positions: readonly { symbol: string; name?: string | null }[],
): string[] {
  const symbols = new Set<string>();
  for (const p of positions) {
    const contract = parseOptionContract(p.symbol, p.name ?? undefined);
    const symbol = contract ? yahooUnderlyingSymbol(contract.underlying) : null;
    if (symbol) symbols.add(symbol);
  }
  return [...symbols].sort();
}

export type Moneyness = "itm" | "atm" | "otm";

/** The stored last price of an underlying. */
export interface UnderlyingQuote {
  price: number;
  currency: string;
  /** When it was fetched (ms) */
  fetchedAt?: number;
}

/** Where a contract stands against its underlying's last price. */
export interface OptionMoneyness {
  underlyingPrice: number;
  /** The quote's currency: strike, intrinsic value and price are in it */
  currency: string;
  moneyness: Moneyness;
  /** Exercise value of one share: max(0, S − K) for a call, max(0, K − S) for a put */
  intrinsicPerShare: number;
  /**
   * The position's intrinsic value: per share × OPTION_MULTIPLIER ×
   * contracts, negative for a short (what exercise would cost the writer)
   */
  intrinsicValue: number;
  /** (S − K) / K: how far the underlying is above (+) or below (−) the strike */
  distance: number;
  /**
   * Short, with intrinsic value (in the money, or at the money on the
   * in-the-money side), and expiring within ASSIGNMENT_RISK_DAYS (or today)
   */
  assignmentRisk: boolean;
}

/**
 * A contract's moneyness against its underlying's quote. Within ATM_BAND
 * of the strike it is at the money; else a call is in the money above
 * the strike and a put below. Null without a usable quote (none, not a
 * positive price) or when the strike is not positive.
 */
export function optionMoneyness(
  contract: OptionContract,
  quantity: number,
  quote: UnderlyingQuote | undefined,
  daysToExpiry: number | null,
  options?: { atmBand?: number; riskDays?: number },
): OptionMoneyness | null {
  if (!quote || !(quote.price > 0) || !(contract.strike > 0)) return null;
  const atmBand = options?.atmBand ?? ATM_BAND;
  const riskDays = options?.riskDays ?? ASSIGNMENT_RISK_DAYS;
  const s = quote.price;
  const k = contract.strike;
  const distance = (s - k) / k;
  const intrinsicPerShare = contract.right === "call" ? Math.max(0, s - k) : Math.max(0, k - s);
  const above = contract.right === "call" ? s > k : s < k;
  const moneyness: Moneyness =
    Math.abs(distance) <= atmBand ? "atm" : above ? "itm" : "otm";
  const side = optionSide(quantity);
  return {
    underlyingPrice: s,
    currency: quote.currency,
    moneyness,
    intrinsicPerShare,
    intrinsicValue: intrinsicPerShare * OPTION_MULTIPLIER * quantity,
    distance,
    // Any intrinsic value counts, inside the ATM band too: OCC exercises
    // a contract $0.01 in the money at expiry
    assignmentRisk:
      side === "short" &&
      intrinsicPerShare > 0 &&
      daysToExpiry !== null &&
      daysToExpiry >= 0 &&
      daysToExpiry <= riskDays,
  };
}

/**
 * The moneyness of a ladder row, from the quotes by Yahoo symbol
 * (optionUnderlyingSymbols). Null when its contract is unknown, its
 * underlying has no quote, or the quote is in another currency unit than
 * the position (the strike is in the position's).
 */
export function ladderRowMoneyness<T extends OptionPositionInput & { currency?: string }>(
  row: OptionLadderRow<T>,
  daysToExpiry: number | null,
  quotes: ReadonlyMap<string, UnderlyingQuote>,
): OptionMoneyness | null {
  const { contract, position } = row;
  if (!contract) return null;
  const symbol = yahooUnderlyingSymbol(contract.underlying);
  const quote = symbol ? quotes.get(symbol) : undefined;
  if (!quote) return null;
  if (position.currency && !sameCurrencyUnit(position.currency, quote.currency)) {
    return null;
  }
  return optionMoneyness(contract, position.quantity, quote, daysToExpiry);
}
