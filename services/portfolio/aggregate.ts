/**
 * The one net-worth aggregator.
 *
 * Every reader of "what does this user own and owe" goes through here: the
 * server-side net worth (snapshots, GET /api/v1/net-worth), the dashboard
 * overview (portfolio.getOverview), the category queries and the unified
 * positions table. frontend/convex/lib/netWorth.ts loads each provider table
 * once and maps every row to a NormalizedHolding; this module only groups and
 * totals them, so the routing rules live in one place:
 *
 * - a holding's category is its stored investmentCategory (override-aware);
 *   a missing or unknown one is "unclassified", still counted in the totals;
 * - values and costs are in the base currency (EUR) only;
 * - a liability's value is the amount owed (positive = owed). A negative
 *   amount owed (a credit-card credit balance, an overpaid loan) is money
 *   owed to the user: it counts as a small cash asset, never as debt;
 * - cost and P/L follow the coverage policy of categorySummary.ts.
 *
 * Framework-free: imported by Convex functions and vitest.
 */

import {
  buildCategorySummary,
  summarizeHoldings,
  type CategorySummaryData,
  type HoldingValuation,
} from "./categorySummary";
import {
  summarizeUnrealizedProfitLoss,
  type UnrealizedProfitLoss,
} from "./unrealizedProfitLoss";
import { roundMoney } from "../finance/financeService";
import { utcDayEnd } from "../finance/currency";
import {
  fromEur,
  toDisplayCurrency,
  type DisplayCurrency,
} from "../finance/displayCurrency";

// ═══════════════════════════════════════════════════════════════
// Holdings
// ═══════════════════════════════════════════════════════════════

/** Every category a holding can land in, in display order. */
export const HOLDING_CATEGORIES = [
  "cash",
  "equities",
  "bonds",
  "crypto",
  "commodities",
  "real-estate",
  "collectibles",
  "unclassified",
  "liabilities",
] as const;

export type HoldingCategory = (typeof HOLDING_CATEGORIES)[number];

/** The asset categories (every category except liabilities). */
export const ASSET_CATEGORIES = HOLDING_CATEGORIES.filter(
  (c): c is Exclude<HoldingCategory, "liabilities"> => c !== "liabilities",
);

export type HoldingProvider =
  | "plaid"
  | "snaptrade"
  | "bitpanda"
  | "manual"
  | "paypal";

/**
 * Where a holding comes from. Separates, for example, vault metals (manual,
 * valued at spot) from Bitpanda and broker metals in the same category.
 */
export type HoldingSource =
  | "bank"
  | "brokerPosition"
  | "brokerAccount"
  | "bitpanda"
  | "vault"
  | "loan"
  /** A manual asset (manualAssets.ts), valued by its own valuations */
  | "manualAsset"
  /**
   * A security in a bank depot, derived from the trades settled on the
   * bank account (services/banking/securityTrades.ts)
   */
  | "bankDepot"
  /** One currency balance of a PayPal account (frontend/convex/paypal.ts), cash */
  | "paypal";

export interface NormalizedHolding {
  /** Id of the stored document (unique per source) */
  id: string;
  provider: HoldingProvider;
  source: HoldingSource;
  category: HoldingCategory;
  subcategory: string;
  name: string;
  /**
   * Base-currency amount. For an asset its value; for a liability the
   * amount owed (positive = owed, negative = a credit balance).
   */
  valueBase: number;
  /** Cost basis in the base currency; null when unknown (never 0 for that) */
  costBase: number | null;
  /**
   * The value is the cost fallback, not a market price (a vault item
   * without a fresh spot price, metals.ts valueVaultItem): it counts in the
   * totals, but its P/L is unknown, so it is left out of the cost-covered
   * P/L (profitLossCostBase). Its costBase still feeds the snapshot flows,
   * so a price outage is not taken for a sale.
   */
  valuedAtCost?: boolean;
  /**
   * The cost basis in the currency it was paid in, when that is not the
   * base currency (a USD broker position). Its base value moves with the
   * exchange rate; a flow is derived from the native cost so an FX move is
   * never taken for a purchase or sale.
   */
  costNative?: { amount: number; currency: string };
  /**
   * Identity across provider syncs, which replace their documents (and so
   * change `id`); defaults to `id`. Snapshot flows match holdings by it.
   */
  key?: string;
  /** When the value was last priced or synced (ms); null for manual records */
  pricedAt: number | null;
  /** Monthly-equivalent scheduled payment of a loan, in the base currency */
  monthlyPaymentBase?: number;
  /**
   * Net capital contributed in the base currency, each flow at the rate of
   * its date: a private-equity asset's paid-in less its distributions
   * (privateEquity.ts netContributedCapital). Its change between two
   * snapshots is the holding's exact flow (holdingNetFlow).
   */
  contributedBase?: number;
}

/**
 * The cost basis a holding's P/L is measured against: its costBase, but
 * none when its value is the cost fallback (valuedAtCost), whose P/L is
 * unknown rather than break-even.
 */
export function profitLossCostBase(h: NormalizedHolding): number | null {
  return h.valuedAtCost ? null : h.costBase;
}

/** Map a stored investmentCategory to a category; unknown → unclassified. */
export function toHoldingCategory(
  category: string | null | undefined,
): HoldingCategory {
  return (HOLDING_CATEGORIES as readonly string[]).includes(category ?? "")
    ? (category as HoldingCategory)
    : "unclassified";
}

/**
 * Amount owed for a provider position (broker, Bitpanda) classified as a
 * liability: its absolute value. A debt is usually stored as a negative
 * position (negative cash), but a user override can put a positive position
 * in liabilities too; either way it is debt. A position has no credit
 * balance, unlike a Plaid account or a loan.
 */
export function positionOwed(value: number): number {
  return Math.abs(value);
}

/** Subcategory of a credit balance counted as cash. */
export const CREDIT_BALANCE_SUBCATEGORY = "credit-balance";

/**
 * Where a holding is counted: liabilities with a positive amount owed stay
 * liabilities; a negative amount owed becomes a cash asset of that size.
 */
export function placeHolding(h: NormalizedHolding): {
  category: HoldingCategory;
  subcategory: string;
  value: number;
} {
  if (h.category === "liabilities" && h.valueBase < 0) {
    return {
      category: "cash",
      subcategory: CREDIT_BALANCE_SUBCATEGORY,
      value: -h.valueBase,
    };
  }
  return { category: h.category, subcategory: h.subcategory, value: h.valueBase };
}

/**
 * A holding known only by its balance, with no positions under it: a bank
 * (Plaid) account counted in an investment category, which the
 * classification engine does for a Plaid investment account
 * (default_investment: equities/stocks). It is one opaque row ("account
 * balance, no position detail") and counts once, like any holding.
 */
export function isAccountLevelHolding(
  h: Pick<NormalizedHolding, "source" | "category">,
): boolean {
  return (
    h.source === "bank" && h.category !== "cash" && h.category !== "liabilities"
  );
}

// ═══════════════════════════════════════════════════════════════
// Aggregation
// ═══════════════════════════════════════════════════════════════

export interface CategoryAggregate extends CategorySummaryData {
  /** Value per source, e.g. vault vs Bitpanda metals in commodities */
  bySource: Partial<Record<HoldingSource, number>>;
}

export interface NetWorthAggregate {
  totalAssets: number;
  /** Amount owed, positive */
  totalLiabilities: number;
  netWorth: number;
  /** Every category, including empty ones; liabilities' value is owed */
  byCategory: Record<HoldingCategory, CategoryAggregate>;
  /** Unrealised P/L over the asset categories' cost-covered holdings */
  unrealized: UnrealizedProfitLoss;
  /** Sum of the loans' monthly-equivalent scheduled payments */
  monthlyLoanPayment: number;
  /** Number of loans counted as liabilities */
  loansCount: number;
  /**
   * Number of non-loan holdings counted as liabilities (credit cards,
   * provider loan accounts, margin debits, liability positions). Loans are
   * counted in loansCount only.
   */
  liabilityAccountsCount: number;
  /**
   * Data freshness: the oldest pricedAt among the holdings that have one
   * (a stale provider sync or spot price makes the whole figure that old).
   * Null when no holding carries one.
   */
  asOf: number | null;
}

export function aggregateNetWorth(
  holdings: NormalizedHolding[],
): NetWorthAggregate {
  const placed = holdings.map((h) => ({ h, at: placeHolding(h) }));

  const byCategory = {} as Record<HoldingCategory, CategoryAggregate>;
  for (const category of HOLDING_CATEGORIES) {
    const inCategory = placed.filter((p) => p.at.category === category);
    const isLiability = category === "liabilities";
    const summary = buildCategorySummary(
      inCategory.map(({ h, at }) => ({
        id: h.id,
        name: h.name,
        subcategory: at.subcategory,
        value: at.value,
        // A loan's principal is not a cost basis
        costBasis: isLiability ? null : profitLossCostBase(h),
      })),
    );
    const bySource: Partial<Record<HoldingSource, number>> = {};
    for (const { h, at } of inCategory) {
      bySource[h.source] = (bySource[h.source] ?? 0) + at.value;
    }
    byCategory[category] = { ...summary, bySource };
  }

  const totalAssets = ASSET_CATEGORIES.reduce(
    (sum, c) => sum + byCategory[c].value,
    0,
  );
  const totalLiabilities = byCategory.liabilities.value;

  const unrealized = summarizeUnrealizedProfitLoss(
    ASSET_CATEGORIES.map((c) => ({
      value: byCategory[c].value,
      costBasis: byCategory[c].costBasis,
      profitLoss: byCategory[c].profitLoss,
    })),
  );

  const loans = holdings.filter((h) => h.source === "loan");
  const pricedAts = holdings
    .map((h) => h.pricedAt)
    .filter((t): t is number => t !== null && Number.isFinite(t));

  return {
    totalAssets,
    totalLiabilities,
    netWorth: totalAssets - totalLiabilities,
    byCategory,
    unrealized,
    monthlyLoanPayment: loans.reduce(
      (sum, h) => sum + (h.monthlyPaymentBase ?? 0),
      0,
    ),
    loansCount: loans.length,
    liabilityAccountsCount: placed.filter(
      (p) => p.at.category === "liabilities" && p.h.source !== "loan",
    ).length,
    asOf: pricedAts.length > 0 ? Math.min(...pricedAts) : null,
  };
}

// ═══════════════════════════════════════════════════════════════
// Snapshot breakdown
// ═══════════════════════════════════════════════════════════════

/** One holding of a snapshot source entry: what its next flow is read from. */
export interface SnapshotHoldingEntry {
  /** NormalizedHolding.key (else its id) */
  key: string;
  /**
   * Its subcategory, so the next day's flows can be split by subcategory
   * (subcategoryFlowsFromHoldings); absent on rows written before that
   */
  subcategory?: string;
  value: number;
  /** Cost basis in the base currency; absent without one */
  cost?: number;
  /** Cost basis in `currency`, when it was paid in another currency */
  costNative?: number;
  currency?: string;
  /** NormalizedHolding.contributedBase; absent without a capital account */
  contributed?: number;
}

/** One source's share of a snapshot category entry. */
export interface SnapshotSourceEntry {
  source: string;
  value: number;
  /**
   * The source's holdings in a flow-adjusted category, kept so the next
   * day's snapshot can derive its flows. takeSnapshot strips them from rows
   * older than the previous day's, and getSnapshots never returns them.
   */
  holdings?: SnapshotHoldingEntry[];
  /**
   * Cost of the source's holdings that have one; absent when none has. With
   * coveredValue it lets a reader take a source's cost line out of the
   * category's (the hybrid strategy's continuously valued vault).
   */
  costBasis?: number;
  /**
   * Value of the holdings costBasis covers, 0 when none has a cost. Written
   * on every source since per-source costs exist; absent on older rows,
   * whose cost cannot be split by source.
   */
  coveredValue?: number;
  /** External flow into the source since the previous snapshot */
  netFlow?: number;
  /** Part of netFlow is assumed (see holdingNetFlow) */
  netFlowEstimated?: boolean;
}

/**
 * One subcategory of a snapshot category entry (ENG-348): what a
 * subcategory page's chart and YTD are read from
 * (services/performance/strategies/discrete.ts, the "subcategory" metric).
 */
export interface SnapshotSubcategoryEntry {
  subcategory: string;
  value: number;
  /** Cost of the holdings that have one; absent when none has */
  costBasis?: number;
  /** Value of the holdings costBasis covers; set with costBasis */
  coveredValue?: number;
  /**
   * External flow into the subcategory since the previous day's snapshot
   * (subcategoryFlowsFromHoldings); absent where the category entry has
   * none, or the previous row's holdings carry no subcategory
   */
  netFlow?: number;
  /** Part of netFlow is assumed (see holdingNetFlow) */
  netFlowEstimated?: boolean;
}

/** One entry of a snapshot's categoryBreakdown (schema: portfolioSnapshots). */
export interface SnapshotCategoryEntry {
  category: string;
  value: number;
  /** Cost of the holdings that have one; absent when none has */
  costBasis?: number;
  /** Value of the holdings costBasis covers; set with costBasis */
  coveredValue?: number;
  /** Value per source, e.g. vault vs Bitpanda metals */
  sources?: SnapshotSourceEntry[];
  /**
   * Value, cost and flow per subcategory (ENG-348); absent on rows written
   * before, whose split by subcategory is unknown
   */
  subcategories?: SnapshotSubcategoryEntry[];
  /**
   * External flow into the category since the previous day's snapshot, the
   * sum of its sources' (categoryFlowFromHoldings). Absent on the first
   * snapshot, outside the flow-adjusted categories, and when the previous
   * row has no holdings to compare with (rows written before flows
   * existed): readers then estimate it (snapshotCategoryFlow).
   */
  netFlow?: number;
  /** Part of netFlow is assumed (see holdingNetFlow) */
  netFlowEstimated?: boolean;
}

/**
 * A holding's snapshot entry at its placed value. Its cost is the costBase
 * even when the value is the cost fallback: the flow reads cost changes.
 */
function toHoldingEntry(
  h: NormalizedHolding,
  at: { subcategory: string; value: number },
): SnapshotHoldingEntry {
  const { value, subcategory } = at;
  const contributed =
    h.contributedBase !== undefined ? { contributed: h.contributedBase } : {};
  if (h.costBase === null) {
    return { key: h.key ?? h.id, subcategory, value, ...contributed };
  }
  return {
    key: h.key ?? h.id,
    subcategory,
    value,
    cost: h.costBase,
    ...(h.costNative
      ? { costNative: h.costNative.amount, currency: h.costNative.currency }
      : {}),
    ...contributed,
  };
}

/**
 * Two holdings under one key (e.g. two wallets of a symbol) as one, in the
 * first one's subcategory.
 */
function mergeHoldingEntries(
  a: SnapshotHoldingEntry,
  b: SnapshotHoldingEntry,
): SnapshotHoldingEntry {
  const merged: SnapshotHoldingEntry = {
    key: a.key,
    ...(a.subcategory !== undefined ? { subcategory: a.subcategory } : {}),
    value: a.value + b.value,
  };
  if (a.contributed !== undefined && b.contributed !== undefined) {
    merged.contributed = a.contributed + b.contributed;
  }
  // A key only partly covered by a cost basis counts as uncovered
  if (a.cost === undefined || b.cost === undefined) return merged;
  merged.cost = a.cost + b.cost;
  if (
    a.costNative !== undefined &&
    b.costNative !== undefined &&
    a.currency === b.currency
  ) {
    merged.costNative = a.costNative + b.costNative;
    merged.currency = a.currency;
  }
  return merged;
}

/** Cost and covered value of each asset category's holdings by source. */
function sourceCosts(
  holdings: readonly NormalizedHolding[],
): Map<string, Map<string, { costBasis: number | null; coveredValue: number }>> {
  const grouped = new Map<string, Map<string, HoldingValuation[]>>();
  for (const h of holdings) {
    const at = placeHolding(h);
    const bySource = grouped.get(at.category) ?? new Map<string, HoldingValuation[]>();
    grouped.set(at.category, bySource);
    const list = bySource.get(h.source) ?? [];
    bySource.set(h.source, list);
    list.push({ value: at.value, costBasis: profitLossCostBase(h) });
  }
  return new Map(
    [...grouped].map(([category, bySource]) => [
      category,
      new Map(
        [...bySource].map(([source, list]) => {
          const { costBasis, coveredValue } = summarizeHoldings(list);
          return [source, { costBasis, coveredValue }];
        }),
      ),
    ]),
  );
}

/** The holdings of each flow-adjusted category by source, merged by key. */
function snapshotHoldings(
  holdings: readonly NormalizedHolding[],
): Map<string, Map<string, SnapshotHoldingEntry[]>> {
  const byCategory = new Map<string, Map<string, Map<string, SnapshotHoldingEntry>>>();
  for (const h of holdings) {
    const at = placeHolding(h);
    if (!isFlowAdjustedCategory(at.category)) continue;
    const bySource = byCategory.get(at.category) ?? new Map();
    byCategory.set(at.category, bySource);
    const byKey: Map<string, SnapshotHoldingEntry> =
      bySource.get(h.source) ?? new Map();
    bySource.set(h.source, byKey);
    const entry = toHoldingEntry(h, at);
    const existing = byKey.get(entry.key);
    byKey.set(entry.key, existing ? mergeHoldingEntries(existing, entry) : entry);
  }
  return new Map(
    [...byCategory].map(([category, bySource]) => [
      category,
      new Map([...bySource].map(([source, byKey]) => [source, [...byKey.values()]])),
    ]),
  );
}

/**
 * The snapshot's category breakdown (asset categories with a value or a
 * cost basis) and cost totals. Every category with a cost basis also records the value that
 * cost covers, so a reader compares cost only with that value
 * (snapshotCostLine), and its value per source, so the vault metals
 * (continuous valuation) can be told apart from provider metals. Sources of
 * a flow-adjusted category also keep their holdings.
 *
 * With the previous day's breakdown (`previous`; an empty array when that
 * snapshot held nothing), each flow-adjusted entry and its sources also
 * record their net external flow since then (categoryFlowFromHoldings),
 * unless the previous row has no holdings to compare with. `exactFlows`
 * (flows.ts tradeFlowsBetween) holds the flow per holding key from the
 * providers' trade logs over the same interval; a holding that changed
 * category since then keeps the cost proxy, since its trades cannot be
 * split between the two.
 */
export function buildSnapshotBreakdown(
  aggregate: NetWorthAggregate,
  holdings: readonly NormalizedHolding[],
  previous?: readonly SnapshotCategoryEntry[],
  exactFlows?: ReadonlyMap<string, number>,
): {
  categoryBreakdown: SnapshotCategoryEntry[];
  totalCostBasis: number | undefined;
  totalCoveredValue: number | undefined;
} {
  const categoryBreakdown: SnapshotCategoryEntry[] = [];
  let totalCostBasis: number | undefined;
  let totalCoveredValue: number | undefined;
  const holdingsByCategory = snapshotHoldings(holdings);
  const costsByCategory = sourceCosts(holdings);
  const exact =
    previous && exactFlows
      ? sameCategoryFlows(exactFlows, previous, holdingsByCategory)
      : undefined;

  for (const category of ASSET_CATEGORIES) {
    const c = aggregate.byCategory[category];
    if (c.costBasis !== null) {
      totalCostBasis = (totalCostBasis ?? 0) + c.costBasis;
      totalCoveredValue = (totalCoveredValue ?? 0) + c.coveredValue;
    }
    // An empty category is left out, but one whose holdings became
    // worthless keeps its cost: the snapshot records that loss
    if (c.value === 0 && !(c.costBasis !== null && c.costBasis > 0)) continue;
    const held = holdingsByCategory.get(category);
    const sources = (Object.keys(c.bySource) as HoldingSource[]).map(
      (source): SnapshotSourceEntry => {
        const list = held?.get(source);
        const cost = costsByCategory.get(category)?.get(source);
        return {
          source,
          value: c.bySource[source] ?? 0,
          ...(cost?.costBasis != null ? { costBasis: cost.costBasis } : {}),
          coveredValue: cost?.coveredValue ?? 0,
          ...(list ? { holdings: list } : {}),
        };
      },
    );
    const subcategories = Object.entries(c.bySubcategory)
      .filter(([, sub]) => sub.value !== 0 || (sub.costBasis ?? 0) > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([subcategory, sub]): SnapshotSubcategoryEntry => ({
          subcategory,
          value: sub.value,
          ...(sub.costBasis !== null
            ? { costBasis: sub.costBasis, coveredValue: sub.coveredValue }
            : {}),
        }),
      );
    const entry: SnapshotCategoryEntry = {
      category,
      value: c.value,
      ...(c.costBasis !== null
        ? { costBasis: c.costBasis, coveredValue: c.coveredValue }
        : {}),
      sources,
      subcategories,
    };
    if (previous && isFlowAdjustedCategory(category)) {
      const flow = categoryFlowFromHoldings(
        previous.find((p) => p.category === category),
        entry,
        exact,
      );
      if (flow) {
        entry.netFlow = flow.total.amount;
        if (flow.total.estimated) entry.netFlowEstimated = true;
        for (const s of sources) {
          const f = flow.bySource.get(s.source)!;
          s.netFlow = f.amount;
          if (f.estimated) s.netFlowEstimated = true;
        }
        const bySub = subcategoryFlowsFromHoldings(
          previous.find((p) => p.category === category),
          entry,
          exact,
        );
        for (const [subcategory, f] of bySub ?? []) {
          // A subcategory emptied since then keeps a zero entry for its
          // outflow
          let sub = subcategories.find((e) => e.subcategory === subcategory);
          if (!sub) {
            sub = { subcategory, value: 0 };
            subcategories.push(sub);
          }
          sub.netFlow = f.amount;
          if (f.estimated) sub.netFlowEstimated = true;
        }
        for (const sub of bySub ? subcategories : []) sub.netFlow ??= 0;
      }
    }
    categoryBreakdown.push(entry);
  }

  return { categoryBreakdown, totalCostBasis, totalCoveredValue };
}

/** One category of GET /api/v1/net-worth's `categories` */
export interface NetWorthApiCategory {
  category: HoldingCategory;
  /** Rounded to cents; for liabilities, the amount owed (positive) */
  value: number;
  subcategories: { subcategory: string; value: number }[];
  sources: { source: HoldingSource; value: number }[];
}

/** Largest value first, ties by name, so the output order is deterministic */
function byValueThenName<T extends { value: number }>(
  name: (entry: T) => string,
): (a: T, b: T) => number {
  return (a, b) =>
    b.value - a.value || (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0);
}

/**
 * The public API's category breakdown: every category in HOLDING_CATEGORIES
 * order, including empty ones, each with its value per subcategory and per
 * source. Every value is rounded to cents on its own, so a sum of parts can
 * differ from its rounded total by up to half a cent per part. A subcategory
 * or source that rounds to zero is left out, so a non-zero category can list
 * fewer parts than it has. Unlike the snapshot breakdown it includes liabilities (as the amount
 * owed) and carries no cost basis or holdings.
 */
export function netWorthApiBreakdown(
  aggregate: Pick<NetWorthAggregate, "byCategory">,
  unitsPerEur = 1,
): NetWorthApiCategory[] {
  // Converted before rounding, so each part is rounded once, in cents of
  // the response currency
  const money = (amountEur: number) => roundMoney(fromEur(amountEur, unitsPerEur));
  return HOLDING_CATEGORIES.map((category) => {
    const { value, bySubcategory, bySource } = aggregate.byCategory[category];
    return {
      category,
      value: money(value),
      subcategories: Object.entries(bySubcategory)
        .map(([subcategory, s]) => ({
          subcategory,
          value: money(s.value),
        }))
        .filter((s) => s.value !== 0)
        .sort(byValueThenName((s) => s.subcategory)),
      sources: (Object.entries(bySource) as [HoldingSource, number][])
        .map(([source, v]) => ({ source, value: money(v) }))
        .filter((s) => s.value !== 0)
        .sort(byValueThenName((s) => s.source)),
    };
  });
}

/** The 200 body of GET /api/v1/net-worth */
export interface NetWorthApiBody {
  object: "net_worth";
  netWorth: number;
  totalAssets: number;
  totalLiabilities: number;
  /** The currency of every amount: EUR unless `?currency=` asked otherwise */
  currency: DisplayCurrency;
  /**
   * Day of the EUR rate the amounts were converted at (YYYY-MM-DD); null
   * for EUR (no conversion) and for the approximate fallback rate
   */
  fxRateDate: string | null;
  /** When the request was served, ISO 8601 */
  asOf: string;
  /**
   * How fresh the data is, ISO 8601: the oldest holding price time, or the
   * end of the conversion rate's day when that is older (netWorthApiDataAsOf);
   * null when neither carries a time
   */
  dataAsOf: string | null;
  categories: NetWorthApiCategory[];
}

/** The rate a net worth body is converted at: units of `currency` per 1 EUR. */
export interface NetWorthApiRate {
  currency: DisplayCurrency;
  unitsPerEur: number;
  /** Day of the rate (YYYY-MM-DD); null for EUR and fallback rates */
  date: string | null;
}

/** EUR, the API's default: the stored amounts as they are. */
export const NET_WORTH_API_EUR: NetWorthApiRate = {
  currency: "EUR",
  unitsPerEur: 1,
  date: null,
};

/**
 * The `?currency=` query parameter of GET /api/v1/net-worth: EUR when it is
 * absent, a display currency (DISPLAY_CURRENCIES, case-insensitive) when it
 * names one, null for anything else (an empty value included), which the
 * route answers with 400 invalid_currency.
 */
export function netWorthApiCurrency(
  param: string | null | undefined,
): DisplayCurrency | null {
  if (param === null || param === undefined) return "EUR";
  return toDisplayCurrency(param);
}

const isoOrNull = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString();

/**
 * The data time of a net worth body (epoch ms): the aggregate's asOf (the
 * oldest pricedAt), or, for an amount converted at a dated rate, the end of
 * that rate's UTC day when it is older, capped at `now` (today's rate is
 * current). A weekend's Friday ECB rate thus dates the figure to Friday.
 * Null when neither carries a time.
 */
export function netWorthApiDataAsOf(
  asOf: number | null,
  now: number,
  rate: NetWorthApiRate,
): number | null {
  const rateEnd =
    rate.currency === "EUR" || rate.date === null
      ? Number.NaN
      : Math.min(utcDayEnd(rate.date), now);
  if (!Number.isFinite(rateEnd)) return asOf;
  return asOf === null ? rateEnd : Math.min(asOf, rateEnd);
}

/**
 * The public API's response body for a net worth served at `now` (epoch ms).
 * `asOf` is the serving time; netWorthApiDataAsOf (the oldest pricedAt, or
 * an older rate day) goes out as `dataAsOf`. Amounts are converted from EUR at `rate` (EUR by
 * default), then rounded to cents.
 */
export function netWorthApiBody(
  netWorth: Pick<
    NetWorthAggregate,
    "netWorth" | "totalAssets" | "totalLiabilities" | "asOf" | "byCategory"
  >,
  now: number,
  rate: NetWorthApiRate = NET_WORTH_API_EUR,
): NetWorthApiBody {
  const money = (amountEur: number) =>
    roundMoney(fromEur(amountEur, rate.unitsPerEur));
  return {
    object: "net_worth",
    netWorth: money(netWorth.netWorth),
    totalAssets: money(netWorth.totalAssets),
    totalLiabilities: money(netWorth.totalLiabilities),
    currency: rate.currency,
    fxRateDate: rate.currency === "EUR" ? null : rate.date,
    asOf: new Date(now).toISOString(),
    dataAsOf: isoOrNull(netWorthApiDataAsOf(netWorth.asOf, now, rate)),
    categories: netWorthApiBreakdown(netWorth, rate.unitsPerEur),
  };
}

/** The exact flows of the holdings held in the same category at both snapshots. */
function sameCategoryFlows(
  exactFlows: ReadonlyMap<string, number>,
  previous: readonly SnapshotCategoryEntry[],
  current: ReadonlyMap<string, ReadonlyMap<string, SnapshotHoldingEntry[]>>,
): Map<string, number> {
  const categoryOf = new Map<string, string>();
  for (const e of previous) {
    for (const s of e.sources ?? []) {
      for (const h of s.holdings ?? []) categoryOf.set(h.key, e.category);
    }
  }
  const moved = new Set<string>();
  for (const [category, bySource] of current) {
    for (const list of bySource.values()) {
      for (const h of list) {
        const before = categoryOf.get(h.key);
        if (before !== undefined && before !== category) moved.add(h.key);
      }
    }
  }
  return new Map([...exactFlows].filter(([key]) => !moved.has(key)));
}

/**
 * The `partial` flag of today's snapshot row after an upsert.
 *
 * Only a full sync of every provider knows whether the day's provider data
 * is complete, so it passes `requested` (true when a provider failed) and
 * that verdict replaces the row's. A single provider's sync passes true
 * when only some of its items failed (providerSyncSnapshot) and otherwise
 * undefined; any other write (a vault or loan change) passes undefined.
 * Undefined keeps the row's flag: a provider that failed earlier today
 * still holds its last successful sync's values until a full sync
 * refreshes it.
 */
export function snapshotPartial(
  existing: boolean | undefined,
  requested: boolean | undefined,
): true | undefined {
  return (requested ?? existing) ? true : undefined;
}

/**
 * Whether one provider's sync takes today's snapshot, and its `partial`
 * request (snapshotPartial). A sync where nothing failed takes it; one
 * where only some items (bank items, connections, accounts) failed takes
 * it tagged partial; one where everything failed takes none, since the
 * provider's stored data is still the last successful sync's.
 */
export function providerSyncSnapshot(
  synced: number,
  failed: number,
): { take: boolean; partial: true | undefined } {
  if (failed === 0) return { take: true, partial: undefined };
  if (synced > 0) return { take: true, partial: true };
  return { take: false, partial: undefined };
}

/**
 * One snapshot per user per day: the newest row of each day by timestamp
 * (a tie goes to the later row in `rows`) is kept, the rest are dropped.
 * takeSnapshot upserts one row a day; rows written before that policy can
 * hold several, which double-count a day in the history.
 */
export function collapseIntradaySnapshots<
  T extends { userId: string; date: string; timestamp: number },
>(rows: readonly T[]): { keep: T[]; drop: T[] } {
  const newest = new Map<string, T>();
  for (const row of rows) {
    const day = `${row.userId}|${row.date}`;
    const current = newest.get(day);
    if (!current || row.timestamp >= current.timestamp) newest.set(day, row);
  }
  const kept = new Set(newest.values());
  return {
    keep: rows.filter((row) => kept.has(row)),
    drop: rows.filter((row) => !kept.has(row)),
  };
}

/** A breakdown without the holdings kept for the next day's flows. */
export function withoutSnapshotHoldings(
  breakdown: readonly SnapshotCategoryEntry[],
): SnapshotCategoryEntry[] {
  return breakdown.map((e) =>
    e.sources?.some((s) => s.holdings !== undefined)
      ? {
          ...e,
          sources: e.sources.map((s) => {
            const { holdings: _holdings, ...rest } = s;
            void _holdings;
            return rest;
          }),
        }
      : e,
  );
}

// ═══════════════════════════════════════════════════════════════
// External flows between snapshots
// ═══════════════════════════════════════════════════════════════
// Investment categories report performance net of money moved in and out
// (D2): P/L = change in value − net flows. A holding traded in between takes
// its exact flow from its provider's trade log (flows.ts); every other
// holding's flow is derived from what the snapshot writer stores (values
// and costs). Readers use the stored flows and only estimate where a row
// has none. Rows written before the trade logs keep their proxy flows.

/**
 * Categories whose performance is flow-adjusted (D2). Net worth, cash and
 * liabilities report a plain change in value: saving legitimately raises
 * them.
 */
export const FLOW_ADJUSTED_CATEGORIES: readonly HoldingCategory[] = [
  "equities",
  "bonds",
  "crypto",
  "commodities",
  "real-estate",
  "collectibles",
];

export function isFlowAdjustedCategory(category: string): boolean {
  return (FLOW_ADJUSTED_CATEGORIES as readonly string[]).includes(category);
}

/** An external flow and whether it is assumed rather than derived. */
export interface NetFlow {
  /** Money put in (> 0) or taken out (< 0), in the base currency */
  amount: number;
  /** Assumed (0) for a holding without a cost basis at one of the two ends */
  estimated: boolean;
}

/**
 * Net external flow into one holding between two snapshots:
 *
 * - it appears (no value before): its value now came in, a purchase or a
 *   newly connected account, never a gain;
 * - it disappears: its last value went out, a sale or a disconnection;
 * - a capital account at both ends (a private-equity fund, ENG-406), its
 *   NAV now 0 included: the change in net contributed capital is the flow,
 *   exactly: a call is
 *   money in, a distribution money out, each at the rate of its date, so
 *   neither is taken for a gain or a loss;
 * - a cost basis at both ends: a rise in cost is a purchase at that cost; a
 *   fall is a sale of that share of the holding, its proceeds estimated at
 *   the previous value. A cost paid in another currency is compared in
 *   that currency and the rise converted at today's rate, so an exchange
 *   rate move is performance, never a flow;
 * - otherwise the flow is assumed 0, so the change counts as performance,
 *   and flagged estimated. That includes a holding that gains or loses its
 *   cost basis (trades synced after the holdings, a missing rate): a change
 *   of coverage is not money moved, and its lifetime gain is not booked on
 *   the day it is first costed.
 */
export function holdingNetFlow(
  prev: SnapshotHoldingEntry | undefined,
  cur: SnapshotHoldingEntry | undefined,
): NetFlow {
  const before = prev?.value ?? 0;
  const after = cur?.value ?? 0;
  if (before === 0) return { amount: after, estimated: false };
  // A capital account still held, even at a NAV of 0 (a final distribution,
  // a write-off): its flow is the change in contributed capital, so the
  // last distribution's gain or the write-off's loss is not taken for a flow
  if (prev!.contributed !== undefined && cur?.contributed !== undefined) {
    return { amount: cur.contributed - prev!.contributed, estimated: false };
  }
  if (after === 0) return { amount: -before, estimated: false };
  if (prev!.cost === undefined || cur!.cost === undefined) {
    return { amount: 0, estimated: true };
  }

  const native =
    prev!.costNative !== undefined &&
    cur!.costNative !== undefined &&
    prev!.currency === cur!.currency;
  const prevCost = native ? prev!.costNative! : prev!.cost;
  const curCost = native ? cur!.costNative! : cur!.cost;
  const change = curCost - prevCost;
  if (change >= 0) {
    // Today's base value of one unit of the native cost
    const rate = native && curCost !== 0 ? cur!.cost / curCost : 1;
    return { amount: change * rate, estimated: false };
  }
  if (!(prevCost > 0)) return { amount: 0, estimated: true };
  return {
    amount: Math.max(change / prevCost, -1) * before,
    estimated: false,
  };
}

/**
 * Sum of the holdings' flows of one source, null without holdings at an
 * end. A holding held with a value at the previous snapshot and with an
 * exact flow from its trade log (flows.ts) takes it; the others are derived
 * from their values and costs (holdingNetFlow). A holding that appears
 * always counts its whole value as money in: its trade log may cover only
 * the latest trades of a position held long before (a newly connected
 * account with a savings plan), never its full cost.
 */
function sourceFlowFromHoldings(
  prev: SnapshotSourceEntry | undefined,
  cur: SnapshotSourceEntry | undefined,
  exact?: ReadonlyMap<string, number>,
): NetFlow | null {
  if ((prev && !prev.holdings) || (cur && !cur.holdings)) return null;
  const keys = new Set(
    [...(prev?.holdings ?? []), ...(cur?.holdings ?? [])].map((h) => h.key),
  );
  let amount = 0;
  let estimated = false;
  for (const key of keys) {
    const before = prev?.holdings?.find((h) => h.key === key);
    const traded =
      before && before.value !== 0 ? exact?.get(key) : undefined;
    const flow =
      traded !== undefined
        ? { amount: traded, estimated: false }
        : holdingNetFlow(
            before,
            cur?.holdings?.find((h) => h.key === key),
          );
    amount += flow.amount;
    estimated ||= flow.estimated;
  }
  return { amount, estimated };
}

/**
 * Net external flow into a category between two snapshots, in total and per
 * source, from the holdings both rows store and, where a holding was
 * traded in between, its exact flow by key (`exact`). Null when the
 * previous row (or a source in it) stores none: a row written before flows
 * existed is never compared with a new one, whose cost coverage it cannot
 * match. A flow is flagged estimated only where a holding without an exact
 * flow had its flow assumed (holdingNetFlow).
 */
export function categoryFlowFromHoldings(
  prev: SnapshotCategoryEntry | undefined,
  cur: SnapshotCategoryEntry | undefined,
  exact?: ReadonlyMap<string, number>,
): { total: NetFlow; bySource: Map<string, NetFlow> } | null {
  if ((prev && !prev.sources) || (cur && !cur.sources)) return null;
  const names = new Set(
    [...(prev?.sources ?? []), ...(cur?.sources ?? [])].map((s) => s.source),
  );
  const bySource = new Map<string, NetFlow>();
  const total: NetFlow = { amount: 0, estimated: false };
  for (const name of names) {
    const flow = sourceFlowFromHoldings(
      prev?.sources?.find((s) => s.source === name),
      cur?.sources?.find((s) => s.source === name),
      exact,
    );
    if (!flow) return null;
    bySource.set(name, flow);
    total.amount += flow.amount;
    total.estimated ||= flow.estimated;
  }
  return { total, bySource };
}

/**
 * Whether a snapshot breakdown records subcategories: written since
 * ENG-348, when every entry carries them (empty for none). Decided for the
 * whole row, since a row from before can lack the category asked about
 * altogether, which must not read as that subcategory being empty. An empty
 * breakdown (nothing held) records them trivially.
 */
export function recordsSubcategories(
  breakdown: readonly { subcategories?: readonly unknown[] }[],
): boolean {
  return breakdown.length === 0 || breakdown.some((e) => e.subcategories);
}

/**
 * Net external flow into each subcategory of a category between two
 * snapshots, from the holdings both rows store (ENG-348), keyed by
 * subcategory. A holding in the same subcategory at both ends takes its
 * flow as in categoryFlowFromHoldings (exact when traded, else derived); a
 * holding that moved to another subcategory (a reclassification) went out
 * of the old one at its previous value and into the new one at its value
 * now, so the move is never a gain or loss of either. Null when either row
 * cannot be compared: a source without holdings, or a previous holding
 * without a subcategory (rows written before subcategories).
 */
export function subcategoryFlowsFromHoldings(
  prev: SnapshotCategoryEntry | undefined,
  cur: SnapshotCategoryEntry | undefined,
  exact?: ReadonlyMap<string, number>,
): Map<string, NetFlow> | null {
  const all = [...(prev?.sources ?? []), ...(cur?.sources ?? [])];
  if ((prev && !prev.sources) || (cur && !cur.sources)) return null;
  if (all.some((s) => !s.holdings)) return null;
  if (prev?.sources?.some((s) => s.holdings!.some((h) => h.subcategory === undefined))) {
    return null;
  }
  const flows = new Map<string, NetFlow>();
  const add = (subcategory: string | undefined, flow: NetFlow) => {
    if (subcategory === undefined) return;
    const f = flows.get(subcategory) ?? { amount: 0, estimated: false };
    f.amount += flow.amount;
    f.estimated ||= flow.estimated;
    flows.set(subcategory, f);
  };
  const names = new Set(all.map((s) => s.source));
  for (const name of names) {
    const before = prev?.sources?.find((s) => s.source === name)?.holdings ?? [];
    const after = cur?.sources?.find((s) => s.source === name)?.holdings ?? [];
    const keys = new Set([...before, ...after].map((h) => h.key));
    for (const key of keys) {
      const b = before.find((h) => h.key === key);
      const a = after.find((h) => h.key === key);
      if (b && a && b.subcategory !== a.subcategory) {
        add(b.subcategory, holdingNetFlow(b, undefined));
        add(a.subcategory, holdingNetFlow(undefined, a));
        continue;
      }
      const traded = b && b.value !== 0 ? exact?.get(key) : undefined;
      add(
        (a ?? b)!.subcategory,
        traded !== undefined
          ? { amount: traded, estimated: false }
          : holdingNetFlow(b, a),
      );
    }
  }
  return flows;
}

/**
 * Net external flow into a category between two consecutive snapshots,
 * leaving out the `exclude`d sources (valued by another strategy): the
 * flow the snapshot writer stored, else an estimate from values alone
 * (valueOnlyFlow).
 */
export function snapshotCategoryFlow(
  prev: SnapshotCategoryEntry | undefined,
  cur: SnapshotCategoryEntry | undefined,
  exclude: ReadonlySet<string> = new Set(),
): NetFlow {
  return storedFlow(prev, cur, exclude) ?? valueOnlyFlow(prev, cur, exclude);
}

/** The stored flow less the excluded sources', null when not stored. */
function storedFlow(
  prev: SnapshotCategoryEntry | undefined,
  cur: SnapshotCategoryEntry | undefined,
  exclude: ReadonlySet<string>,
): NetFlow | null {
  if (cur?.netFlow === undefined) return null;
  if (exclude.size === 0) {
    return { amount: cur.netFlow, estimated: cur.netFlowEstimated ?? false };
  }
  if (!cur.sources) return null;
  let amount = cur.netFlow;
  let estimated = false;
  for (const s of cur.sources) {
    if (s.netFlow === undefined) return null;
    if (exclude.has(s.source)) amount -= s.netFlow;
    else estimated ||= s.netFlowEstimated ?? false;
  }
  for (const name of exclude) {
    if (cur.sources.some((s) => s.source === name)) continue;
    // Gone since the previous row: its flow was its last value going out
    amount += prev?.sources?.find((s) => s.source === name)?.value ?? 0;
  }
  return { amount, estimated };
}

/**
 * A flow estimated from values alone, for rows without a stored one: a
 * source (or, without per-source values, the category) that appears or
 * disappears is money in or out at its value; otherwise the flow is
 * assumed 0 and flagged estimated.
 */
function valueOnlyFlow(
  prev: SnapshotCategoryEntry | undefined,
  cur: SnapshotCategoryEntry | undefined,
  exclude: ReadonlySet<string>,
): NetFlow {
  const step = (before: number, after: number): NetFlow =>
    before === 0
      ? { amount: after, estimated: false }
      : after === 0
        ? { amount: -before, estimated: false }
        : { amount: 0, estimated: true };

  if ((!prev || prev.sources) && (!cur || cur.sources)) {
    const names = new Set(
      [...(prev?.sources ?? []), ...(cur?.sources ?? [])].map((s) => s.source),
    );
    let amount = 0;
    let estimated = false;
    for (const name of names) {
      if (exclude.has(name)) continue;
      const flow = step(
        prev?.sources?.find((s) => s.source === name)?.value ?? 0,
        cur?.sources?.find((s) => s.source === name)?.value ?? 0,
      );
      amount += flow.amount;
      estimated ||= flow.estimated;
    }
    return { amount, estimated };
  }

  const net = (e: SnapshotCategoryEntry | undefined) =>
    e
      ? e.value -
        [...exclude].reduce(
          (sum, name) =>
            sum + (e.sources?.find((s) => s.source === name)?.value ?? 0),
          0,
        )
      : 0;
  return step(net(prev), net(cur));
}
