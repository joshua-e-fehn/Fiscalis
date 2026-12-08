import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { query, type QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import type { InvestmentCategory } from "../lib/types/classification";
import { getOwnedDoc, getUserId } from "./lib/auth";
import { loadHoldings, type LoadedHolding } from "./lib/netWorth";
import { convertActivityRows, equitiesActivityRows } from "./lib/equityActivity";
import {
  compareActivityByDateDesc,
  pageActivity,
  type ActivityPageOptions,
} from "../../services/portfolio/activity";
import {
  aggregateNetWorth,
  CREDIT_BALANCE_SUBCATEGORY,
  placeHolding,
  profitLossCostBase,
  type CategoryAggregate,
  type HoldingSource,
  type NetWorthAggregate,
} from "../../services/portfolio/aggregate";
import type { CategoryHolding } from "../../services/portfolio/categorySummary";

// ═══════════════════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════════════════

/**
 * A position in a category, from any provider. `provider` discriminates the
 * stored document: SnapTrade broker positions carry cost basis and P&L.
 * Bitpanda holdings have no native cost or P&L; they carry the EUR cost
 * basis derived from their trades when there is one (lib/netWorth.ts).
 */
export type CategoryPosition =
  | (Doc<"brokerPositions"> & { provider: "snaptrade" })
  | (Doc<"bitpandaHoldings"> & {
      provider: "bitpanda";
      totalCostBasis?: undefined;
      unrealizedPL?: undefined;
      costBasisInBaseCurrency?: number;
      unrealizedPLInBaseCurrency?: undefined;
    });

/**
 * The user's holdings and their aggregate (lib/netWorth.ts loadHoldings,
 * services/portfolio/aggregate.ts): every category query reads through the
 * same loader as the server-side net worth, so a category page, the
 * dashboard and the snapshots always agree. Null when unauthenticated.
 */
async function loadAggregate(
  ctx: QueryCtx,
): Promise<{
  userId: string;
  holdings: LoadedHolding[];
  aggregate: NetWorthAggregate;
} | null> {
  const userId = await getUserId(ctx);
  if (!userId) return null;
  const holdings = await loadHoldings(ctx, userId);
  return { userId, holdings, aggregate: aggregateNetWorth(holdings) };
}

/** The holdings counted in a category (a credit balance counts as cash). */
function inCategory(
  holdings: LoadedHolding[],
  category: InvestmentCategory,
): LoadedHolding[] {
  return holdings.filter((h) => placeHolding(h).category === category);
}

/** The provider positions (broker, Bitpanda) among some holdings. */
function toCategoryPositions(holdings: LoadedHolding[]): CategoryPosition[] {
  const positions: CategoryPosition[] = [];
  for (const h of holdings) {
    if (h.source === "brokerPosition") {
      positions.push({ ...h.doc, provider: "snaptrade" });
    } else if (h.source === "bitpanda") {
      positions.push({ ...h.doc, provider: "bitpanda" });
    }
  }
  return positions;
}

/**
 * The manual holdings among some holdings as top-holding rows, in EUR as
 * the aggregate counts them (lib/netWorth.ts): vault items at the spot
 * mirror and cost, named like the vault pages (custom name, else the
 * catalog name), manual assets at their latest valuation, bank depot
 * securities (derived from bank transactions, no provider row) and PayPal
 * balances (one row per currency, named after the connection).
 */
async function toManualHoldings(
  ctx: QueryCtx,
  holdings: LoadedHolding[],
): Promise<CategoryHolding[]> {
  return await Promise.all(
    holdings.flatMap((h) => {
      const row = (name: string): CategoryHolding => ({
        id: h.id,
        name,
        subcategory: h.subcategory,
        value: h.valueBase,
        // None when valued at cost: its P/L is unknown
        costBasis: profitLossCostBase(h),
      });
      if (
        h.source === "manualAsset" ||
        h.source === "bankDepot" ||
        h.source === "paypal"
      ) {
        return [Promise.resolve(row(h.name))];
      }
      if (h.source !== "vault") return [];
      return [
        (async () => {
          const catalog = h.doc.catalogItemId
            ? await ctx.db.get(h.doc.catalogItemId)
            : null;
          return row(h.doc.customName || catalog?.name || h.name);
        })(),
      ];
    }),
  );
}

/** Per-subcategory count and total of a category aggregate. */
function subcategoryTotals(
  category: CategoryAggregate,
): Record<string, { count: number; total: number }> {
  return Object.fromEntries(
    Object.entries(category.bySubcategory).map(([sub, s]) => [
      sub,
      { count: s.count, total: s.value },
    ]),
  );
}

function sourceTotal(
  category: CategoryAggregate,
  sources: HoldingSource[],
): number {
  return sources.reduce((sum, s) => sum + (category.bySource[s] ?? 0), 0);
}

/**
 * All positions in a category across providers, with the category summary
 * (value, cost-covered P&L and coverage, per subcategory too) from the
 * shared aggregator. Vault items (manual metals, commodities only) and
 * manual assets have no position row and come as manualHoldings. The
 * summary also counts account-level holdings that have no row (a Plaid
 * investment account classified into the category); accountLevelValue is
 * their total, so the positions and manualHoldings sum to summary.value −
 * accountLevelValue.
 */
async function getCategoryPositions(
  ctx: QueryCtx,
  category: InvestmentCategory,
) {
  const loaded = await loadAggregate(ctx);
  if (!loaded) return null;
  return await categoryPositionsView(ctx, loaded.holdings, loaded.aggregate, category);
}

/**
 * The category view over some holdings and their aggregate: one user's
 * (getCategoryPositions) or a team's sharing members' (teamViews.ts).
 */
export async function categoryPositionsView(
  ctx: QueryCtx,
  allHoldings: LoadedHolding[],
  aggregate: NetWorthAggregate,
  category: InvestmentCategory,
) {
  const holdings = inCategory(allHoldings, category);
  const summary = aggregate.byCategory[category];
  return {
    positions: toCategoryPositions(holdings),
    manualHoldings: await toManualHoldings(ctx, holdings),
    summary,
    accountLevelValue: sourceTotal(summary, ["bank"]),
  };
}

// ═══════════════════════════════════════════════════════════════
// CASH & MONEY MARKETS
// ═══════════════════════════════════════════════════════════════

/**
 * Get all cash & money market holdings
 * Includes: checking, savings, money market, CDs, broker cash, forex
 */
export const getCashHoldings = query({
  args: {},
  handler: async (ctx) => {
    const loaded = await loadAggregate(ctx);
    if (!loaded) return null;
    return await cashHoldingsView(ctx, [loaded.userId], loaded.holdings, loaded.aggregate);
  },
});

/**
 * The cash view over the holdings of `userIds` (one user, or a team's
 * sharing members in teamViews.ts) and their aggregate.
 */
export async function cashHoldingsView(
  ctx: QueryCtx,
  userIds: readonly string[],
  holdings: LoadedHolding[],
  aggregate: NetWorthAggregate,
) {
  const cash = inCategory(holdings, "cash");
  const summary = aggregate.byCategory.cash;

  // Institution names for the bank accounts
  const plaidItems = (
    await Promise.all(
      userIds.map((userId) =>
        ctx.db
          .query("plaidItems")
          .withIndex("by_user", (q) => q.eq("userId", userId))
          .collect(),
      ),
    )
  ).flat();
  const itemToInstitution = new Map(
    plaidItems.map((item) => [item.itemId, item.institutionName]),
  );

  const bankAccounts = cash.flatMap((h) =>
    h.source === "bank" && h.category === "cash"
      ? [
          {
            ...h.doc,
            institutionName:
              itemToInstitution.get(h.doc.itemId) ?? undefined,
          },
        ]
      : [],
  );

  // A currency symbol alone cannot distinguish wallets at different brokers
  // or under different accounts. Fetch each referenced source at most once.
  const positions = toCategoryPositions(cash);
  const sourceKey = (userId: string, id: string) => `${userId}:${id}`;
  const brokerSources = new Map(
    positions.flatMap((p) =>
      p.provider === "snaptrade"
        ? [[sourceKey(p.userId, p.accountId), [p.userId, p.accountId]] as const]
        : [],
    ),
  );
  const bitpandaSources = new Map(
    positions.flatMap((p) =>
      p.provider === "bitpanda"
        ? [[sourceKey(p.userId, p.connectionId), [p.userId, p.connectionId]] as const]
        : [],
    ),
  );
  const [brokerLabels, bitpandaLabels] = await Promise.all([
    Promise.all(Array.from(brokerSources, async ([key, [userId, id]]) => {
      const account = await getOwnedDoc(ctx, userId, id);
      return [key, { institutionName: account?.institutionName, accountName: account?.name }] as const;
    })).then((rows) => new Map(rows)),
    Promise.all(Array.from(bitpandaSources, async ([key, [userId, id]]) => {
      const connection = await getOwnedDoc(ctx, userId, id);
      return [key, { institutionName: "Bitpanda", accountName: connection?.label }] as const;
    })).then((rows) => new Map(rows)),
  ]);
  const brokerCash = positions.map((position) => ({
    ...position,
    ...(position.provider === "snaptrade"
      ? brokerLabels.get(sourceKey(position.userId, position.accountId))
      : bitpandaLabels.get(sourceKey(position.userId, position.connectionId))),
  }));

  // Uninvested broker account cash, each row with its EUR amount (a
  // margin debit is a liability, see getLiabilities)
  const brokerAccountCash = cash.flatMap((h) =>
    h.source === "brokerAccount"
      ? [{ ...h.doc, cashInBaseCurrency: h.valueBase }]
      : [],
  );

  // Totals per source that reconcile with the rows: a credit balance (a
  // card or an overpaid loan, money owed to the user) is its own total
  let bankTotal = 0;
  let brokerCashTotal = 0;
  let bitpandaTotal = 0;
  let paypalTotal = 0;
  let creditBalanceTotal = 0;
  for (const h of cash) {
    const { subcategory, value } = placeHolding(h);
    if (subcategory === CREDIT_BALANCE_SUBCATEGORY) creditBalanceTotal += value;
    else if (h.source === "bank") bankTotal += value;
    else if (h.source === "brokerAccount" || h.source === "brokerPosition")
      brokerCashTotal += value;
    else if (h.source === "bitpanda") bitpandaTotal += value;
    else if (h.source === "paypal") paypalTotal += value;
  }

  return {
    bankAccounts,
    brokerCash,
    brokerAccountCash,
    // Manual assets recorded as cash (treasury bills) and PayPal
    // balances, in EUR
    manualHoldings: await toManualHoldings(ctx, cash),
    summary: {
      totalValue: summary.value,
      bankTotal,
      brokerCashTotal,
      bitpandaTotal,
      paypalTotal,
      creditBalanceTotal,
      accountCount: summary.count,
      bySubcategory: subcategoryTotals(summary),
    },
  };
}

// ═══════════════════════════════════════════════════════════════
// LIABILITIES
// ═══════════════════════════════════════════════════════════════

/** One liability row: the amount owed in EUR (positive). */
export interface LiabilityRow {
  id: string;
  source: HoldingSource;
  name: string;
  subcategory: string;
  owedInBaseCurrency: number;
}

/**
 * Get all liability holdings: Plaid credit and loan accounts, broker margin
 * debits and liability positions, Bitpanda liabilities and manual loans
 * (active and defaulted). Totals come from the shared aggregator, so they
 * equal the dashboard's and the snapshots' liabilities; a credit balance
 * counts as cash there, not as negative debt.
 */
export const getLiabilities = query({
  args: {},
  handler: async (ctx) => {
    const loaded = await loadAggregate(ctx);
    if (!loaded) return null;
    return liabilitiesView(loaded.holdings, loaded.aggregate);
  },
});

/** The liabilities view over some holdings and their aggregate (see cashHoldingsView). */
export function liabilitiesView(
  holdings: LoadedHolding[],
  aggregate: NetWorthAggregate,
) {
  const summary = aggregate.byCategory.liabilities;

  const rows: LiabilityRow[] = inCategory(
    holdings,
    "liabilities",
  ).map((h) => ({
    id: h.id,
    source: h.source,
    name: h.name,
    subcategory: h.subcategory,
    owedInBaseCurrency: h.valueBase,
  }));

  return {
    rows,
    summary: {
      totalLiabilities: summary.value,
      // Non-loan liabilities; loans are counted in loansCount
      accountCount: aggregate.liabilityAccountsCount,
      loansCount: aggregate.loansCount,
      monthlyPayment: aggregate.monthlyLoanPayment,
      bySubcategory: subcategoryTotals(summary),
    },
  };
}

// ═══════════════════════════════════════════════════════════════
// EQUITIES
// ═══════════════════════════════════════════════════════════════

/**
 * Get all equity holdings (stocks, ETFs, funds, options) across providers
 */
export const getEquities = query({
  args: {},
  handler: (ctx) => getCategoryPositions(ctx, "equities"),
});

// ═══════════════════════════════════════════════════════════════
// BONDS
// ═══════════════════════════════════════════════════════════════

/**
 * Get all bond holdings across providers
 */
export const getBonds = query({
  args: {},
  handler: (ctx) => getCategoryPositions(ctx, "bonds"),
});

// ═══════════════════════════════════════════════════════════════
// CRYPTO
// ═══════════════════════════════════════════════════════════════

/**
 * Get all crypto holdings across providers
 */
export const getCrypto = query({
  args: {},
  handler: (ctx) => getCategoryPositions(ctx, "crypto"),
});

// ═══════════════════════════════════════════════════════════════
// COMMODITIES
// ═══════════════════════════════════════════════════════════════

/**
 * Get all commodity holdings: vault metals valued at the spot mirror, plus
 * Bitpanda and broker metals and other commodities, so the commodities page
 * covers the same holdings as the dashboard and the snapshots (M-A1)
 */
export const getCommodities = query({
  args: {},
  handler: (ctx) => getCategoryPositions(ctx, "commodities"),
});

// ═══════════════════════════════════════════════════════════════
// REAL ESTATE
// ═══════════════════════════════════════════════════════════════

/**
 * Get all real estate holdings: REITs across providers, and physical
 * property recorded as manual assets
 */
export const getRealEstate = query({
  args: {},
  handler: (ctx) => getCategoryPositions(ctx, "real-estate"),
});

// ═══════════════════════════════════════════════════════════════
// COLLECTIBLES
// ═══════════════════════════════════════════════════════════════

/**
 * Get all collectibles: manual assets (art, watches, wine, ...) and any
 * provider position classified as a collectible
 */
export const getCollectibles = query({
  args: {},
  handler: (ctx) => getCategoryPositions(ctx, "collectibles"),
});

// ═══════════════════════════════════════════════════════════════
// CRYPTO TRANSACTIONS (unified: Bitpanda + broker crypto)
// ═══════════════════════════════════════════════════════════════

/**
 * Get unified crypto transactions for the current user, newest first, a
 * page at a time (ENG-401, services/portfolio/activity.ts pageActivity).
 * Sources Bitpanda transactions whose symbol is a held crypto asset, plus
 * broker (SnapTrade) transactions for symbols classified as crypto.
 */
export const getCryptoTransactions = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return pageActivity([], args.paginationOpts);

    const userId = identity.subject;

    // Fallback only: symbols currently held as crypto on Bitpanda. Used to
    // classify transactions synced before assetType was stored on them.
    const bitpandaCryptoHoldings = await ctx.db
      .query("bitpandaHoldings")
      .withIndex("by_category", (q) =>
        q.eq("userId", userId).eq("investmentCategory", "crypto"),
      )
      .collect();
    const bitpandaCryptoSymbols = new Set(
      bitpandaCryptoHoldings.map((h) => h.symbol.toUpperCase()),
    );

    // Symbols held as crypto via brokers
    const brokerCryptoPositions = await ctx.db
      .query("brokerPositions")
      .withIndex("by_category", (q) =>
        q.eq("userId", userId).eq("investmentCategory", "crypto"),
      )
      .collect();
    const brokerCryptoSymbols = new Set(
      brokerCryptoPositions.map((p) => p.symbol.toUpperCase()),
    );

    const unified: Array<{
      _id: string;
      id: string;
      provider: "bitpanda" | "snaptrade";
      type: string;
      symbol: string;
      quantity: number;
      value: number;
      currency: string;
      date: string;
    }> = [];

    const bitpandaTransactions = await ctx.db
      .query("bitpandaTransactions")
      .withIndex("by_date", (q) => q.eq("userId", userId))
      .order("desc")
      .collect();
    for (const tx of bitpandaTransactions) {
      // Prefer the asset class stored on the transaction (independent of
      // current holdings); fall back to the held-symbol set for rows synced
      // before assetType was recorded.
      const isCrypto = tx.assetType
        ? tx.assetType === "crypto"
        : bitpandaCryptoSymbols.has(tx.symbol.toUpperCase());
      if (!isCrypto) continue;
      unified.push({
        _id: tx._id,
        id: tx._id,
        provider: "bitpanda",
        type: tx.type,
        symbol: tx.symbol,
        quantity: tx.quantity,
        value: tx.amount,
        currency: tx.currency,
        date: tx.transactionDate,
      });
    }

    const brokerTransactions = await ctx.db
      .query("brokerTransactions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    for (const tx of brokerTransactions) {
      const symbol = tx.symbol?.toUpperCase();
      // Held as crypto, or (sold out) typed as a coin at sync (ENG-400)
      if (
        !symbol ||
        !(brokerCryptoSymbols.has(symbol) || tx.assetType === "cryptocurrency")
      ) {
        continue;
      }
      unified.push({
        _id: tx._id,
        id: tx._id,
        provider: "snaptrade",
        type: tx.type,
        symbol: tx.symbol ?? "",
        quantity: tx.quantity ?? 0,
        value: tx.amount,
        currency: tx.currency,
        date: tx.tradeDate,
      });
    }

    // Bitpanda's cross-endpoint copies are removed once, at sync time
    // (services/bitpanda/normalize.ts dedupeAcrossEndpoints); every stored
    // row is a transaction of its own. Most recent first.
    unified.sort(compareActivityByDateDesc);
    return pageActivity(unified, activityPageOptions(args.paginationOpts));
  },
});

// ═══════════════════════════════════════════════════════════════
// EQUITIES TRANSACTIONS (unified: SnapTrade + Bitpanda + bank depot)
// ═══════════════════════════════════════════════════════════════

/** Most activity rows one page returns. */
export const MAX_ACTIVITY_ROWS = 500;

/** The arguments of getEquitiesTransactions and its team view. */
export const equitiesTransactionsArgs = {
  /** One subcategory's rows ("unknown": those no holding places); all when absent */
  subcategory: v.optional(
    v.union(
      v.literal("stocks"),
      v.literal("etfs"),
      v.literal("funds"),
      v.literal("options"),
      v.literal("private"),
      v.literal("unknown"),
    ),
  ),
  paginationOpts: paginationOptsValidator,
};

/** A page request with its size capped at MAX_ACTIVITY_ROWS. */
export function activityPageOptions(options: ActivityPageOptions): ActivityPageOptions {
  return {
    ...options,
    numItems: Math.max(0, Math.min(MAX_ACTIVITY_ROWS, Math.floor(options.numItems))),
  };
}

/**
 * The user's equities activity (ENG-349), newest first, a page at a time
 * (ENG-401, services/portfolio/activity.ts pageActivity: the cursor is a
 * row's date and id, so a page holds still as new rows sync): SnapTrade
 * activities, Bitpanda stock/ETF trades and bank depot trades, each with
 * its native amount and that amount in EUR at the rate of its date
 * (lib/equityActivity.ts). Optionally one subcategory's. Empty when
 * signed out.
 */
export const getEquitiesTransactions = query({
  args: equitiesTransactionsArgs,
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) return pageActivity([], args.paginationOpts);
    const holdings = await loadHoldings(ctx, userId);
    const rows = await equitiesActivityRows(ctx, userId, holdings, args.subcategory);
    const result = pageActivity(rows, activityPageOptions(args.paginationOpts));
    return { ...result, page: await convertActivityRows(ctx, result.page) };
  },
});
