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
import { securitySubcategory } from "../banking/securityTrades";
import { classifySnaptradePosition } from "../classification";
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
 * not known here) is "other". An REI is a dividend only while it is the
 * dividend's one record: reconcileReinvestments re-types it when the
 * broker reports the cash dividend too.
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

/**
 * What a SnapTrade activity's own fields say its security is, for a row
 * whose security is no longer held (ENG-400); undefined when nothing is
 * known (the row is then equities of subcategory "unknown"). An option's
 * activity (it names an option contract, or is an option exercise,
 * assignment or expiry) is Options; a stored security type is classified
 * as a position of that type would be (rules.ts, so a coin is not
 * equities); else the security's stored Yahoo quote type
 * (securityMetadata) decides between funds, ETFs and stocks. Rows synced
 * before the type was stored are backfilled by the next sync
 * (brokers.upsertTransactions).
 */
/**
 * Whether a SnapTrade activity is an option's: it names an option
 * contract, or is an option exercise, assignment or expiry (which a
 * broker may report under the underlying's symbol). Such a row belongs to
 * Options whatever else its symbol is held as.
 */
export function isSnaptradeOptionActivity(tx: {
  type: string;
  optionSymbol?: string | null;
}): boolean {
  return Boolean(tx.optionSymbol) || /^OPTION/i.test(tx.type.trim());
}

export function snaptradeActivityClassification(
  tx: {
    type: string;
    symbol?: string | null;
    assetType?: string | null;
    optionSymbol?: string | null;
  },
  quoteType?: string | null,
): HeldClassification | undefined {
  if (isSnaptradeOptionActivity(tx)) {
    return { category: "equities", subcategory: "options" };
  }
  if (tx.assetType) {
    const { category, subcategory } = classifySnaptradePosition({
      assetType: tx.assetType,
      symbol: tx.symbol ?? "",
      name: null,
      quantity: 1,
      marketValue: null,
    });
    return { category, subcategory };
  }
  if (quoteType) {
    return { category: "equities", subcategory: securitySubcategory([quoteType]) };
  }
  return undefined;
}

// ═══════════════════════════════════════════════════════════════
// Reinvested dividends (ENG-399)
// ═══════════════════════════════════════════════════════════════

/** Days between a dividend and its reinvestment that still pair them. */
export const REINVESTMENT_WINDOW_DAYS = 5;

type ReconcilableRow = Pick<
  ActivityRow,
  "provider" | "type" | "rawType" | "symbol" | "date" | "amount" | "currency" | "quantity"
>;

const DAY_MS = 86_400_000;

function withinDays(a: string | null, b: string | null, days: number): boolean {
  const ta = a ? Date.parse(a) : NaN;
  const tb = b ? Date.parse(b) : NaN;
  return Number.isFinite(ta) && Number.isFinite(tb) && Math.abs(ta - tb) <= days * DAY_MS;
}

/** Amounts equal to the cent or within 2 % (a broker rounds or nets a fraction). */
function sameAmount(a: number, b: number): boolean {
  const x = Math.abs(a);
  const y = Math.abs(b);
  return Math.abs(x - y) <= Math.max(0.01, 0.02 * Math.max(x, y));
}

function sameQuantity(a: number | null, b: number | null): boolean {
  return a !== null && b !== null && Math.abs(Math.abs(a) - Math.abs(b)) <= 1e-6;
}

/**
 * SnapTrade's REI ("dividend reinvestment") is the purchase of units with
 * a dividend's cash. Brokers report it in one of three ways, and counting
 * it as a dividend each time double counts the dividend (ENG-399):
 *
 * - REI alone: the REI is the dividend's only record, so it stays a
 *   dividend (normalizeActivityType).
 * - DIVIDEND + REI: the dividend is counted by its own row; the REI is
 *   the units bought with it, a buy.
 * - DIVIDEND + REI + BUY: the BUY already records that purchase, so the
 *   REI duplicates it and is "other" (listed, counted in no total).
 *
 * An REI pairs with a SnapTrade DIVIDEND of the same symbol and currency
 * and the same amount (to the cent or 2 %) within
 * REINVESTMENT_WINDOW_DAYS, and with a BUY of the same symbol and units in
 * that window (of the same amount when either has no units); each DIVIDEND and BUY pairs with one REI at most. Rows of
 * other providers and types are returned as they are, in the same order.
 */
export function reconcileReinvestments<T extends ReconcilableRow>(rows: readonly T[]): T[] {
  const usedDividends = new Set<number>();
  const usedBuys = new Set<number>();
  const pairOf = (rei: T, rawType: string, used: Set<number>, match: (row: T) => boolean) => {
    const index = rows.findIndex(
      (row, i) =>
        !used.has(i) &&
        row.provider === "snaptrade" &&
        row.rawType.toUpperCase() === rawType &&
        row.symbol.toUpperCase() === rei.symbol.toUpperCase() &&
        withinDays(row.date, rei.date, REINVESTMENT_WINDOW_DAYS) &&
        match(row),
    );
    if (index >= 0) used.add(index);
    return index >= 0;
  };
  return rows.map((row) => {
    if (row.provider !== "snaptrade" || row.rawType.toUpperCase() !== "REI") return row;
    const dividend = pairOf(
      row,
      "DIVIDEND",
      usedDividends,
      (d) => d.currency.toUpperCase() === row.currency.toUpperCase() && sameAmount(d.amount, row.amount),
    );
    if (!dividend) return row;
    // The BUY of the same units; a broker that sends the REI without its
    // units is matched by the BUY's amount instead
    const bought = pairOf(row, "BUY", usedBuys, (b) =>
      row.quantity !== null && b.quantity !== null
        ? sameQuantity(b.quantity, row.quantity)
        : b.currency.toUpperCase() === row.currency.toUpperCase() && sameAmount(b.amount, row.amount),
    );
    return { ...row, type: bought ? "other" : "buy" };
  });
}

// ═══════════════════════════════════════════════════════════════
// Cursor pagination (ENG-401)
// ═══════════════════════════════════════════════════════════════

/** Where a list of activity rows stands: a row's date (ms, null undated) and id. */
type ActivityKey = { time: number | null; id: string };

/** A stored date (ISO, or epoch seconds or ms as a string, tradeTime) as a key. */
function keyOf(row: { date: string | null; id?: string }): ActivityKey {
  const t = row.date ? tradeTime(row.date) : 0;
  return { time: t !== 0 && Number.isFinite(t) ? t : null, id: row.id ?? "" };
}

function compareKeys(a: ActivityKey, b: ActivityKey): number {
  if (a.time !== b.time) {
    if (a.time === null) return 1;
    if (b.time === null) return -1;
    return b.time - a.time;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The cursor past every row: a page bound by it takes rows added at the end. */
const END_CURSOR = "end";

/** The cursor before the first row: an empty first page continues from it. */
const START_CURSOR = "start";

function encodeCursor(key: ActivityKey): string {
  return JSON.stringify([key.time, key.id]);
}

/** A cursor's key; null for the start (or an unreadable cursor), "end" past the last row. */
function decodeCursor(cursor: string | null | undefined): ActivityKey | "end" | null {
  if (!cursor || cursor === START_CURSOR) return null;
  if (cursor === END_CURSOR) return "end";
  try {
    const [time, id] = JSON.parse(cursor) as [unknown, unknown];
    if ((time === null || typeof time === "number") && typeof id === "string") {
      return { time, id };
    }
  } catch {
    // An unreadable cursor starts over
  }
  return null;
}

/** Convex's pagination options (paginationOptsValidator), the fields read here. */
export interface ActivityPageOptions {
  numItems: number;
  cursor: string | null;
  endCursor?: string | null;
}

export interface ActivityPage<T> {
  page: T[];
  isDone: boolean;
  continueCursor: string;
}

/**
 * One page of rows sorted by compareActivityByDateDesc: the rows after
 * `cursor` (from the first when null), up to and including `endCursor`
 * when given (a page the client has bound, convex-helpers
 * usePaginatedQuery, so pages never leave a gap or overlap as rows
 * arrive), else the next `numItems`. The cursors are the sort keys of
 * rows (date, id), so a page stays put while rows are added before or
 * after it; the cursor of a finished list is past every row.
 */
export function pageActivity<T extends { date: string | null; id: string }>(
  sorted: readonly T[],
  options: ActivityPageOptions,
): ActivityPage<T> {
  const start = decodeCursor(options.cursor);
  if (start === "end") return { page: [], isDone: true, continueCursor: END_CURSOR };
  const end = decodeCursor(options.endCursor);
  const after = start
    ? sorted.filter((row) => compareKeys(keyOf(row), start) > 0)
    : [...sorted];
  if (options.endCursor) {
    const page = end && end !== "end" ? after.filter((row) => compareKeys(keyOf(row), end) <= 0) : after;
    return { page, isDone: end === "end", continueCursor: options.endCursor };
  }
  const size = Math.max(0, Math.floor(options.numItems));
  const page = after.slice(0, size);
  const isDone = after.length <= size;
  const last = page.at(-1);
  return {
    page,
    isDone,
    // An empty page that is not the end continues where it started
    continueCursor: isDone
      ? END_CURSOR
      : last
        ? encodeCursor(keyOf(last))
        : (options.cursor ?? START_CURSOR),
  };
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

/**
 * Newest first, rows without a date last; rows of one time by id, so the
 * order is total and a cursor (pageActivity) names one place in it.
 */
export function compareActivityByDateDesc(
  a: { date: string | null; id?: string },
  b: { date: string | null; id?: string },
): number {
  return compareKeys(keyOf(a), keyOf(b));
}
