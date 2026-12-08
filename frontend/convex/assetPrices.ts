import { v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { loadFxRates } from "./fxRates";
import { getUserId } from "./lib/auth";
import { loadHoldings, type LoadedHolding } from "./lib/netWorth";
import { priceFeedFor } from "../../services/performance/config";
import { placeHolding, toHoldingCategory } from "../../services/portfolio/aggregate";
import { optionUnderlyingSymbols } from "../../services/portfolio/options";
import {
  bitpandaListingTicker,
  isBitpandaListing,
  type StoredBitpandaListing,
} from "../../services/bitpanda/securityListing";
import {
  LIVE_PRICE_MAX_AGE_MS,
  plausiblePriceMove,
  repricedBitpandaFields,
  repricedPositionFields,
  sameCurrencyUnit,
} from "../../services/pricing/livePrices";

/**
 * Live provider prices between full syncs (ENG-239,
 * services/pricing/livePrices.ts). The refresh actions
 * (convex/actions/livePrices.ts) read Bitpanda's public ticker and
 * SnapTrade quotes into `assetPrices`; the mutations here store them and
 * re-price the holdings the PRICE_FEEDS seam assigns to each feed
 * (services/performance/config.ts priceFeedFor), with the same field
 * computation the syncs use. Holdings a per-asset override values are
 * re-priced too (the override wins when net worth reads them,
 * lib/netWorth.ts), so removing an override shows a current price.
 * A Bitpanda ETF off the ticker is priced by its Xetra listing instead
 * (services/bitpanda/securityListing.ts, ENG-341).
 */

/** Holdings re-priced per mutation; the next page is scheduled. */
const REPRICE_PAGE_SIZE = 200;
/**
 * A holding at an unchanged price is rewritten only when its priceAsOf is
 * this old: every write re-runs the owner's net-worth queries.
 */
const UNCHANGED_REWRITE_MS = 60 * 60_000;

const livePriceValidator = v.object({
  symbol: v.string(),
  price: v.number(),
  currency: v.string(),
});

/** Upsert one provider price; written only when it moved or is old. */
async function storePrice(
  ctx: MutationCtx,
  provider: Doc<"assetPrices">["provider"],
  price: {
    symbol: string;
    price: number;
    currency: string;
    ticker?: string;
    quoteType?: string;
    name?: string;
  },
  now: number,
): Promise<void> {
  const existing = await ctx.db
    .query("assetPrices")
    .withIndex("by_provider_symbol", (q) =>
      q.eq("provider", provider).eq("symbol", price.symbol),
    )
    .unique();
  if (!existing) {
    await ctx.db.insert("assetPrices", { provider, ...price, fetchedAt: now });
    return;
  }
  if (
    existing.price === price.price &&
    existing.currency === price.currency &&
    existing.ticker === price.ticker &&
    existing.name === price.name &&
    now - existing.fetchedAt < LIVE_PRICE_MAX_AGE_MS / 2
  ) {
    return;
  }
  await ctx.db.patch(existing._id, { ...price, fetchedAt: now });
}

// ═══════════════════════════════════════════════════════════════
// Bitpanda ticker
// ═══════════════════════════════════════════════════════════════

/** Store a ticker read, then start re-pricing the Bitpanda holdings. */
export const storeBitpandaTicker = internalMutation({
  args: { prices: v.array(livePriceValidator) },
  handler: async (ctx, { prices: tickerPrices }) => {
    const now = Date.now();
    // Only the symbols someone holds: the v2 ticker lists every asset
    // Bitpanda trades (3,195 in 2026-11), and only reprice reads them.
    // The scan reads what one reprice pass reads anyway.
    const held = new Set<string>();
    for await (const holding of ctx.db.query("bitpandaHoldings")) {
      if (holding.assetType !== "fiat") held.add(holding.symbol.toUpperCase());
    }
    const prices = tickerPrices.filter((p) => held.has(p.symbol));
    for (const price of prices) {
      await storePrice(ctx, "bitpanda", price, now);
    }
    if (prices.length > 0) {
      await ctx.scheduler.runAfter(0, internal.assetPrices.repriceBitpandaHoldings, {
        cursor: null,
      });
    }
    return { stored: prices.length };
  },
});

/** The stored price of one provider symbol. */
function storedPrice(
  ctx: { db: QueryCtx["db"] },
  provider: Doc<"assetPrices">["provider"],
  symbol: string,
): Promise<Doc<"assetPrices"> | null> {
  return ctx.db
    .query("assetPrices")
    .withIndex("by_provider_symbol", (q) =>
      q.eq("provider", provider).eq("symbol", symbol),
    )
    .unique();
}

/**
 * The stored price of a Bitpanda holding: its ticker price, else, for an
 * ETF off the ticker, its Xetra listing's (ENG-341).
 */
async function storedHoldingPrice(
  ctx: { db: QueryCtx["db"] },
  holding: Doc<"bitpandaHoldings">,
): Promise<Doc<"assetPrices"> | null> {
  const ticker = await storedPrice(ctx, "bitpanda", holding.symbol.toUpperCase());
  if (ticker || holding.assetType !== "etf") return ticker;
  const listing = await storedPrice(ctx, "yahoo", bitpandaListingTicker(holding.symbol));
  return listing && isBitpandaListing(listing) ? listing : null;
}

/**
 * One page of Bitpanda holdings, every user, at the stored ticker price
 * (or listing price, storedHoldingPrice): only holdings a live feed
 * covers, never fiat (priced by its EUR rate), only with a fresh price and
 * a plausible move.
 */
export const repriceBitpandaHoldings = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    const now = Date.now();
    const page = await ctx.db
      .query("bitpandaHoldings")
      .paginate({ cursor, numItems: REPRICE_PAGE_SIZE });
    let repriced = 0;
    for (const holding of page.page) {
      if (holding.assetType === "fiat") continue;
      const feed = priceFeedFor(
        "bitpanda",
        toHoldingCategory(holding.investmentCategory),
        holding.investmentSubcategory,
      );
      if (!feed) continue;
      const stored = await storedHoldingPrice(ctx, holding);
      if (!stored || now - stored.fetchedAt > LIVE_PRICE_MAX_AGE_MS) continue;
      if (!plausiblePriceMove(holding.currentPrice, stored.price)) continue;
      if (
        holding.currentPrice === stored.price &&
        holding.priceStatus === "live" &&
        now - (holding.priceAsOf ?? 0) < UNCHANGED_REWRITE_MS
      ) {
        continue;
      }
      await ctx.db.patch(
        holding._id,
        repricedBitpandaFields(holding.quantity, stored.price, stored.fetchedAt),
      );
      repriced++;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.assetPrices.repriceBitpandaHoldings, {
        cursor: page.continueCursor,
      });
    }
    return { repriced };
  },
});

// ═══════════════════════════════════════════════════════════════
// SnapTrade quotes
// ═══════════════════════════════════════════════════════════════

/** A broker position a SnapTrade quote may re-price. */
function quotable(position: Doc<"brokerPositions">): boolean {
  return (
    Boolean(position.symbolId) &&
    priceFeedFor(
      "brokerPosition",
      toHoldingCategory(position.investmentCategory),
      position.investmentSubcategory,
    ) !== undefined
  );
}

/** SnapTrade users read per quoteTargets page. */
const QUOTE_TARGET_PAGE_SIZE = 50;

/**
 * Who the quote refresh calls SnapTrade for, one page of registered users
 * at a time: each user with an account under a connected (not failing or
 * reauth-pending) connection holding a quotable position, with the
 * universal symbol ids per account.
 */
export const quoteTargets = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db
      .query("snaptradeUsers")
      .paginate({ cursor, numItems: QUOTE_TARGET_PAGE_SIZE });
    const users = page.page;
    const targets: {
      userId: string;
      accounts: {
        accountId: Id<"brokerAccounts">;
        snaptradeAccountId: string;
        symbolIds: string[];
      }[];
    }[] = [];
    for (const user of users) {
      const connections = await ctx.db
        .query("brokerConnections")
        .withIndex("by_status", (q) =>
          q.eq("userId", user.userId).eq("status", "connected"),
        )
        .collect();
      if (connections.length === 0) continue;
      const connected = new Set(connections.map((c) => c._id));
      const accounts = (
        await ctx.db
          .query("brokerAccounts")
          .withIndex("by_user", (q) => q.eq("userId", user.userId))
          .collect()
      ).filter((a) => connected.has(a.connectionId));
      const withSymbols = [];
      for (const account of accounts) {
        const positions = await ctx.db
          .query("brokerPositions")
          .withIndex("by_account", (q) => q.eq("accountId", account._id))
          .collect();
        const symbolIds = [
          ...new Set(positions.filter(quotable).map((p) => p.symbolId!)),
        ];
        if (symbolIds.length > 0) {
          withSymbols.push({
            accountId: account._id,
            snaptradeAccountId: account.snaptradeAccountId,
            symbolIds,
          });
        }
      }
      if (withSymbols.length > 0) {
        targets.push({ userId: user.userId, accounts: withSymbols });
      }
    }
    return { targets, continueCursor: page.continueCursor, isDone: page.isDone };
  },
});

/**
 * Store one account's quotes and re-price its positions: a quote applies to
 * a quotable position with the same universal symbol id, in the position's
 * own currency unit, with a plausible move.
 */
export const applySnaptradeQuotes = internalMutation({
  args: {
    userId: v.string(),
    accountId: v.id("brokerAccounts"),
    quotes: v.array(
      v.object({
        symbolId: v.string(),
        ticker: v.string(),
        price: v.number(),
        currency: v.string(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const account = await ctx.db.get(args.accountId);
    if (!account || account.userId !== args.userId) return { repriced: 0 };
    const now = Date.now();
    for (const quote of args.quotes) {
      await storePrice(
        ctx,
        "snaptrade",
        {
          symbol: quote.symbolId,
          ticker: quote.ticker,
          price: quote.price,
          currency: quote.currency,
        },
        now,
      );
    }
    const bySymbolId = new Map(args.quotes.map((q) => [q.symbolId, q]));
    const rates = await loadFxRates(ctx);
    const positions = await ctx.db
      .query("brokerPositions")
      .withIndex("by_account", (q) => q.eq("accountId", args.accountId))
      .collect();
    let repriced = 0;
    for (const position of positions) {
      if (!quotable(position)) continue;
      const quote = bySymbolId.get(position.symbolId!);
      if (!quote || !sameCurrencyUnit(quote.currency, position.currency)) continue;
      if (!plausiblePriceMove(position.currentPrice, quote.price)) continue;
      if (position.currentPrice === quote.price) continue;
      await ctx.db.patch(position._id, {
        ...repricedPositionFields(position, quote.price, rates),
        lastSyncAt: now,
      });
      repriced++;
    }
    return { repriced };
  },
});

// ═══════════════════════════════════════════════════════════════
// Bank depot securities (Yahoo, actions/securityPrices.ts)
// ═══════════════════════════════════════════════════════════════

/**
 * Every ISIN a bank depot trade names (plaidTransactions.securityIsin and
 * the imported depotTrades), across users: only ISINs leave the
 * deployment, never who holds them. Reads only the tagged Plaid rows.
 */
export const heldSecurityIsins = internalQuery({
  args: {},
  handler: (ctx): Promise<string[]> => depotSecurityIsins(ctx),
});

/**
 * The ISINs bank depot trades name, of every user or of one
 * (heldSecurityIsins; the security metadata refresh after a user's sync,
 * securityMetadata.ts).
 */
export async function depotSecurityIsins(
  ctx: { db: QueryCtx["db"] },
  userId?: string,
): Promise<string[]> {
  const isins = new Set<string>();
  const rows = userId
    ? ctx.db
        .query("plaidTransactions")
        .withIndex("by_user_security", (q) =>
          q.eq("userId", userId).gt("securityIsin", ""),
        )
    : ctx.db
        .query("plaidTransactions")
        .withIndex("by_security", (q) => q.gt("securityIsin", ""));
  for await (const row of rows) {
    if (row.securityIsin) isins.add(row.securityIsin);
  }
  // Imported trades (depotTrades.ts): a few rows per user and trade
  const trades = userId
    ? ctx.db
        .query("depotTrades")
        .withIndex("by_user", (q) => q.eq("userId", userId))
    : ctx.db.query("depotTrades");
  for await (const trade of trades) {
    isins.add(trade.isin);
  }
  return [...isins].sort();
}

/** Store the chosen Yahoo listing price per ISIN (symbol = ISIN). */
export const storeSecurityPrices = internalMutation({
  args: {
    prices: v.array(
      v.object({
        isin: v.string(),
        ticker: v.string(),
        price: v.number(),
        currency: v.string(),
        quoteType: v.string(),
      }),
    ),
  },
  handler: async (ctx, { prices }) => {
    const now = Date.now();
    for (const { isin, ...price } of prices) {
      await storePrice(ctx, "yahoo", { symbol: isin, ...price }, now);
    }
    return { stored: prices.length };
  },
});

// ═══════════════════════════════════════════════════════════════
// Bitpanda ETFs off the ticker (Yahoo, services/bitpanda/securityListing.ts)
// ═══════════════════════════════════════════════════════════════

const bitpandaListingValidator = v.object({
  symbol: v.string(),
  ticker: v.string(),
  price: v.number(),
  currency: v.string(),
  quoteType: v.string(),
  name: v.optional(v.string()),
});

/** Store Bitpanda ETF listings, keyed by their Yahoo ticker. */
export const storeBitpandaListings = internalMutation({
  args: { listings: v.array(bitpandaListingValidator) },
  handler: async (ctx, { listings }) => {
    const now = Date.now();
    for (const listing of listings) {
      await storePrice(
        ctx,
        "yahoo",
        {
          symbol: listing.ticker,
          ticker: listing.ticker,
          price: listing.price,
          currency: listing.currency,
          quoteType: listing.quoteType,
          name: listing.name,
        },
        now,
      );
    }
    return { stored: listings.length };
  },
});

/**
 * The stored listings of these Bitpanda symbols, for the sync
 * (securityListing.ts applyBitpandaListings): they keep a holding filed
 * as an ETF with its name when Yahoo's read fails or Bitpanda's ticker
 * prices it.
 */
export const storedBitpandaListings = internalQuery({
  args: { symbols: v.array(v.string()) },
  handler: async (ctx, { symbols }) => {
    const found: StoredBitpandaListing[] = [];
    for (const symbol of symbols) {
      const listing = await storedPrice(ctx, "yahoo", bitpandaListingTicker(symbol));
      if (listing && isBitpandaListing(listing)) {
        found.push({
          symbol: symbol.toUpperCase(),
          price: listing.price,
          ...(listing.name ? { name: listing.name } : {}),
        });
      }
    }
    return found;
  },
});

/**
 * Every Bitpanda ETF symbol a sync priced by its listing (one is stored),
 * across users: only symbols leave the deployment, never who holds them.
 */
export const heldBitpandaListingSymbols = internalQuery({
  args: {},
  handler: async (ctx): Promise<string[]> => {
    const etfs = new Set<string>();
    for await (const holding of ctx.db.query("bitpandaHoldings")) {
      if (holding.assetType === "etf") etfs.add(holding.symbol.toUpperCase());
    }
    const listed: string[] = [];
    for (const symbol of etfs) {
      const listing = await storedPrice(ctx, "yahoo", bitpandaListingTicker(symbol));
      if (listing && isBitpandaListing(listing)) listed.push(symbol);
    }
    return listed.sort();
  },
});

// ═══════════════════════════════════════════════════════════════
// Option underlyings (Yahoo, ENG-377, services/portfolio/options.ts)
// ═══════════════════════════════════════════════════════════════

/** Whether a stored broker position is an option (override-aware). */
function isOptionPosition(position: Doc<"brokerPositions">): boolean {
  const subcategory = position.userSubcategoryOverride ?? position.investmentSubcategory;
  return subcategory === "options" || position.assetType === "option";
}

function isPlacedOption(placed: { category: string; subcategory: string }): boolean {
  return placed.category === "equities" && placed.subcategory === "options";
}

/**
 * The Yahoo symbols of the underlyings of every option position, across
 * users (optionUnderlyingSymbols): only tickers leave the deployment,
 * never who holds them.
 */
export const heldOptionUnderlyings = internalQuery({
  args: {},
  handler: async (ctx): Promise<string[]> => {
    const options: { symbol: string; name?: string }[] = [];
    for await (const position of ctx.db.query("brokerPositions")) {
      if (isOptionPosition(position)) {
        options.push({ symbol: position.symbol, name: position.name });
      }
    }
    return optionUnderlyingSymbols(options);
  },
});

/** Store the last price of option underlyings, keyed by their Yahoo symbol. */
export const storeUnderlyingQuotes = internalMutation({
  args: {
    quotes: v.array(
      v.object({
        symbol: v.string(),
        price: v.number(),
        currency: v.string(),
        quoteType: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, { quotes }) => {
    const now = Date.now();
    for (const quote of quotes) {
      await storePrice(ctx, "yahoo", { ...quote, ticker: quote.symbol }, now);
    }
    return { stored: quotes.length };
  },
});

/** The stored quote of an option underlying, as the expiry ladder reads it. */
export interface UnderlyingQuoteView {
  symbol: string;
  price: number;
  currency: string;
  fetchedAt: number;
}

/**
 * The stored quotes of the underlyings of these holdings' options (one
 * user's, or a team's in teamViews.ts): what the expiry ladder reads
 * moneyness from. Underlyings never quoted are left out.
 */
export async function optionUnderlyingQuotesView(
  ctx: { db: QueryCtx["db"] },
  holdings: readonly LoadedHolding[],
): Promise<UnderlyingQuoteView[]> {
  const options = holdings.flatMap((h) =>
    h.source === "brokerPosition" && isPlacedOption(placeHolding(h))
      ? [{ symbol: h.doc.symbol, name: h.doc.name }]
      : [],
  );
  const quotes: UnderlyingQuoteView[] = [];
  for (const symbol of optionUnderlyingSymbols(options)) {
    const stored = await storedPrice(ctx, "yahoo", symbol);
    if (stored) {
      quotes.push({
        symbol,
        price: stored.price,
        currency: stored.currency,
        fetchedAt: stored.fetchedAt,
      });
    }
  }
  return quotes;
}

/** The underlying quotes of the signed-in user's options (ENG-377). */
export const getOptionUnderlyingQuotes = query({
  args: {},
  handler: async (ctx): Promise<UnderlyingQuoteView[]> => {
    const userId = await getUserId(ctx);
    if (!userId) return [];
    return await optionUnderlyingQuotesView(ctx, await loadHoldings(ctx, userId));
  },
});
