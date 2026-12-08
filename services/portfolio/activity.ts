/**
 * The activity of a subcategory page (ENG-349): the trades, dividends and
 * fees of its securities across providers, in one vocabulary.
 *
 * Each provider stores its own activity log with its own words for the
 * same thing: SnapTrade's account activities (brokerTransactions, "BUY",
 * "DIVIDEND", "FEE", ...), Bitpanda's normalized transactions
 * (bitpandaTransactions, services/bitpanda/normalize.ts: buy, sell,
 * deposit, reward, ...) and a bank depot's settled trades (depotTrades and
 * Plaid-tagged bookings, services/banking/securityTrades.ts: buy, sell).
 * This module maps each onto one ActivityType, decides which subcategory a
 * row belongs to from the user's holdings (or, once a holding is sold out,
 * from what is known of the security), and holds the list maths the
 * ActivityList shows: totals per type, the type and text filter and the
 * month groups.
 *
 * Framework-free: imported by the Convex query (convex/lib/equityActivity.ts),
 * the app and vitest.
 */

import type { EquitiesSubcategory } from "../../frontend/lib/types/classification";
import { tradeTime } from "./categorySummary";

// ═══════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════

/** What an activity row did, the same words for every provider. */
export const ACTIVITY_TYPES = [
  "buy",
  "sell",
  "dividend",
  "fee",
  "interest",
  "transfer",
  "other",
] as const;

export type ActivityType = (typeof ACTIVITY_TYPES)[number];

/** Where an activity row was read from. */
export type ActivityProvider = "snaptrade" | "bitpanda" | "plaid";

/**
 * The subcategory of a row: the one its security is held in, else the one
 * its security would be classified into, else "unknown" (a sold-out
 * position of a provider that does not say what the security is).
 */
export type ActivitySubcategory = EquitiesSubcategory | "unknown";

/**
 * One activity row. Amounts are positive; `type` says which way the money
 * went. `amount` is in `currency` as the provider reported it;
 * `amountBase` the same in EUR at the rate of the row's date, null when
 * there is no rate for it.
 */
export interface ActivityRow {
  id: string;
  provider: ActivityProvider;
  type: ActivityType;
  /** The provider's own word for it ("BUY", "reward", "buy") */
  rawType: string;
  /** ISO 8601 date or date-time; null when the provider sent none readable */
  date: string | null;
  symbol: string;
  isin?: string;
  name: string;
  subcategory: ActivitySubcategory;
  quantity: number | null;
  /** Price per unit in `currency` */
  price: number | null;
  amount: number;
  currency: string;
  amountBase: number | null;
  /** A fee charged on top of the amount, in `currency`, when reported apart */
  fee?: number;
  feeBase?: number | null;
}

// ═══════════════════════════════════════════════════════════════
// Type normalization
// ═══════════════════════════════════════════════════════════════

/**
 * SnapTrade activity types (upper case) by ActivityType. A reinvested
 * dividend (REI) and a stock dividend are dividends; a tax is a fee; cash
 * moved in or out of the account and units moved between brokers are
 * transfers. Anything else (a split, an option exercise or expiry, a type
 * not known here) is "other".
 */
const SNAPTRADE_TYPES: Record<string, ActivityType> = {
  BUY: "buy",
  SELL: "sell",
  DIVIDEND: "dividend",
  REI: "dividend",
  STOCK_DIVIDEND: "dividend",
  FEE: "fee",
  TAX: "fee",
  INTEREST: "interest",
  TRANSFER: "transfer",
  CONTRIBUTION: "transfer",
  WITHDRAWAL: "transfer",
  EXTERNAL_ASSET_TRANSFER_IN: "transfer",
  EXTERNAL_ASSET_TRANSFER_OUT: "transfer",
};

/**
 * Bitpanda transaction types (normalize.ts normalizeTransactionType) by
 * ActivityType. Deposits and withdrawals of a security move units in or
 * out of Bitpanda, so they are transfers. A reward on a security is a
 * bonus share, not a dividend (Bitpanda pays dividends into the fiat
 * wallet), so it is "other".
 */
const BITPANDA_TYPES: Record<string, ActivityType> = {
  buy: "buy",
  sell: "sell",
  deposit: "transfer",
  withdrawal: "transfer",
  transfer: "transfer",
  fee: "fee",
  dividend: "dividend",
  interest: "interest",
};

/** The ActivityType of a provider's stored type. A bank depot trade is a buy or a sell. */
export function normalizeActivityType(
  provider: ActivityProvider,
  raw: string,
): ActivityType {
  const type = (raw ?? "").trim();
  switch (provider) {
    case "snaptrade":
      return SNAPTRADE_TYPES[type.toUpperCase()] ?? "other";
    case "bitpanda":
      return BITPANDA_TYPES[type.toLowerCase()] ?? "other";
    case "plaid": {
      const side = type.toLowerCase();
      return side === "buy" || side === "sell" ? side : "other";
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// Subcategory resolution
// ═══════════════════════════════════════════════════════════════

const EQUITIES_SUBCATEGORIES: readonly string[] = [
  "stocks",
  "etfs",
  "funds",
  "options",
  "private",
] satisfies readonly EquitiesSubcategory[];

function isEquitiesSubcategory(value: string): value is EquitiesSubcategory {
  return EQUITIES_SUBCATEGORIES.includes(value);
}

/** Where a held security is classified (override-aware, lib/netWorth.ts). */
export interface HeldClassification {
  category: string;
  subcategory: string;
}

/** Key of a provider's held symbol; symbols are matched case-insensitively. */
export function heldSymbolKey(provider: ActivityProvider, symbol: string): string {
  return `${provider}:${symbol.trim().toUpperCase()}`;
}

/** Key of a held ISIN, the same for every provider. */
export function heldIsinKey(isin: string): string {
  return `isin:${isin.trim().toUpperCase()}`;
}

/** The held security an activity row is of, by ISIN first, then by the provider's symbol. */
export function findHeld<T>(
  keys: { provider: ActivityProvider; symbol?: string | null; isin?: string | null },
  held: ReadonlyMap<string, T>,
): T | undefined {
  return (
    (keys.isin ? held.get(heldIsinKey(keys.isin)) : undefined) ??
    (keys.symbol ? held.get(heldSymbolKey(keys.provider, keys.symbol)) : undefined)
  );
}

/**
 * The subcategory of an activity row, or null when it is not an equities
 * row. The held security (`found`, findHeld) decides: its subcategory
 * when it is held as equities, null when it is held in another category
 * (a crypto ticker on a broker). Without a holding (sold out, or never
 * held here), the security's own classification decides (`fallback`: a
 * Bitpanda asset type, a depot ISIN's Yahoo quote type), and without one
 * the row is equities of an unknown subcategory. `fallback: null` says
 * the security is known not to be equities.
 */
export function resolveActivitySubcategory(
  found: HeldClassification | undefined,
  fallback?: HeldClassification | null,
): ActivitySubcategory | null {
  const classification = found ?? fallback;
  if (classification === null) return null;
  if (classification === undefined) return "unknown";
  if (classification.category !== "equities") return null;
  return isEquitiesSubcategory(classification.subcategory)
    ? classification.subcategory
    : "unknown";
}

/**
 * Bitpanda asset types (normalize.ts) that are never a security: their
 * transactions are crypto, metal, commodity or cash activity.
 */
const BITPANDA_NON_SECURITY_TYPES = new Set([
  "crypto",
  "metal",
  "commodity",
  "fiat",
  "index",
]);

/**
 * Whether a Bitpanda transaction may be a security's: its stored asset
 * type is a security's ("stock", "etf"), or not known ("unknown", or none
 * on rows synced before assetType was stored), in which case only a held
 * equities holding of its symbol makes it one.
 */
export function isBitpandaSecurityType(assetType: string | undefined): boolean {
  return !BITPANDA_NON_SECURITY_TYPES.has((assetType ?? "unknown").toLowerCase());
}

// ═══════════════════════════════════════════════════════════════
// List maths
// ═══════════════════════════════════════════════════════════════

/** The ActivityList's summary strip, in the currency of the amounts given. */
export interface ActivityTotals {
  bought: number;
  sold: number;
  dividends: number;
  fees: number;
  buyCount: number;
  sellCount: number;
  dividendCount: number;
  feeCount: number;
  /** Rows with an amount but no rate into the currency: left out of the totals */
  notConverted: number;
}

/**
 * Totals of some rows by `amountOf` (the amount in the summary's currency,
 * null without a rate): bought, sold, dividends (paid out or reinvested),
 * fees (fee rows, plus the fee reported apart on any row, `feeOf`).
 * Interest, transfers and other rows count in none.
 */
export function activityTotals<T extends Pick<ActivityRow, "type">>(
  rows: readonly T[],
  amountOf: (row: T) => number | null,
  feeOf: (row: T) => number | null = () => null,
): ActivityTotals {
  const totals: ActivityTotals = {
    bought: 0,
    sold: 0,
    dividends: 0,
    fees: 0,
    buyCount: 0,
    sellCount: 0,
    dividendCount: 0,
    feeCount: 0,
    notConverted: 0,
  };
  for (const row of rows) {
    const counted =
      row.type === "buy" ||
      row.type === "sell" ||
      row.type === "dividend" ||
      row.type === "fee";
    const fee = feeOf(row);
    if (fee !== null && Number.isFinite(fee)) totals.fees += Math.abs(fee);
    if (!counted) continue;
    const amount = amountOf(row);
    if (amount === null || !Number.isFinite(amount)) {
      totals.notConverted++;
      continue;
    }
    const value = Math.abs(amount);
    switch (row.type) {
      case "buy":
        totals.bought += value;
        totals.buyCount++;
        break;
      case "sell":
        totals.sold += value;
        totals.sellCount++;
        break;
      case "dividend":
        totals.dividends += value;
        totals.dividendCount++;
        break;
      case "fee":
        totals.fees += value;
        totals.feeCount++;
        break;
    }
  }
  return totals;
}

/**
 * The rows of a type ("all": every one) one of whose `textOf` fields
 * contains `query` (case-insensitive, trimmed; empty matches all). Any
 * list with a type filter and a search box filters through this.
 */
export function filterActivity<T extends { type: string }>(
  rows: readonly T[],
  type: string,
  query: string,
  textOf: (row: T) => readonly (string | null | undefined)[],
): T[] {
  const needle = query.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (type === "all" || row.type === type) &&
      (needle === "" ||
        textOf(row).some((text) => (text ?? "").toLowerCase().includes(needle))),
  );
}

/** A month of a list: its items in list order. */
export interface MonthGroup<T> {
  /** "2026-11" (UTC month of the date); null: the date is unknown */
  month: string | null;
  items: T[];
}

/**
 * Items by UTC month, in list order (a newest-first list gives newest
 * months first). Items without a readable date come last, as one group
 * of month null. Stored dates are calendar dates or ISO date-times, so
 * the month is read in UTC.
 */
export function groupByMonth<T>(
  items: readonly T[],
  dateOf: (item: T) => string | null | undefined,
): MonthGroup<T>[] {
  const groups = new Map<string, MonthGroup<T>>();
  const undated: T[] = [];
  for (const item of items) {
    const date = dateOf(item);
    const time = date ? Date.parse(date) : NaN;
    if (!Number.isFinite(time)) {
      undated.push(item);
      continue;
    }
    const month = new Date(time).toISOString().slice(0, 7);
    const group = groups.get(month);
    if (group) group.items.push(item);
    else groups.set(month, { month, items: [item] });
  }
  const result = [...groups.values()];
  if (undated.length > 0) result.push({ month: null, items: undated });
  return result;
}

/**
 * A stored trade date as ISO 8601: as stored when it is ISO already,
 * from epoch seconds or ms sent as a string (Bitpanda's unix time,
 * categorySummary.ts tradeTime); null when it cannot be read.
 */
export function activityDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const t = tradeTime(trimmed);
    return t > 0 ? new Date(t).toISOString() : null;
  }
  return Number.isFinite(Date.parse(trimmed)) ? trimmed : null;
}

/** Newest first; rows without a date last. */
export function compareActivityByDateDesc(
  a: Pick<ActivityRow, "date">,
  b: Pick<ActivityRow, "date">,
): number {
  const ta = a.date ? Date.parse(a.date) : NaN;
  const tb = b.date ? Date.parse(b.date) : NaN;
  const va = Number.isFinite(ta) ? ta : -Infinity;
  const vb = Number.isFinite(tb) ? tb : -Infinity;
  return vb - va;
}
