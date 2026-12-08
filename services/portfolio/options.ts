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
 * Framework-free: the subcategory pages' Expiry ladder tab and the
 * options-expiring insight (insights.ts) read it.
 */

import { daysBetween, parseIsoDate } from "../contracts/calendar";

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
