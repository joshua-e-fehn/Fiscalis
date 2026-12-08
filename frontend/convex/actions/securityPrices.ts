"use node";

import { v } from "convex/values";
import { internalAction, type ActionCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { describeError } from "../../../services/security/providerError";
import {
  conservativeListing,
  securitySubcategory,
  type SecurityListing,
} from "../../../services/banking/securityTrades";
import {
  chartListing,
  searchHits,
  yahooChartUrl,
  yahooSearchUrl,
} from "../../../services/pricing/yahooQuotes";
import { fetchBitpandaListings, fetchYahooJson } from "../lib/yahoo";

/**
 * Every SECURITY_PRICE_REFRESH_HOURS: the price of each security a bank
 * depot holds (services/banking/securityTrades.ts), from Yahoo's public
 * search and chart endpoints, into assetPrices. Of the listings Yahoo has
 * for an ISIN the lowest recent price is stored (conservativeListing).
 * Fails softly per ISIN: the last stored price stays, and a holding
 * without any is valued at cost (lib/netWorth.ts).
 *
 * The scheduled run also refreshes the Bitpanda ETFs Bitpanda's ticker
 * does not price (services/bitpanda/securityListing.ts, ENG-341) and
 * re-prices those holdings, and the last price of every option's
 * underlying, which the expiry ladder reads moneyness from (ENG-377,
 * services/portfolio/options.ts).
 */

/** The quote type stored for a subcategory, read back by lib/netWorth.ts */
const QUOTE_TYPE_BY_SUBCATEGORY = {
  funds: "MUTUALFUND",
  etfs: "ETF",
  stocks: "EQUITY",
} as const;

export const refreshSecurityPrices = internalAction({
  // Only these ISINs (an import's, depotTrades.ts); every held one when absent
  args: { isins: v.optional(v.array(v.string())) },
  handler: async (
    ctx,
    args,
  ): Promise<{
    isins: number;
    stored: number;
    bitpandaListings?: number;
    optionUnderlyings?: number;
  }> => {
    // Scheduled run only: an import names its own ISINs
    const bitpandaListings = args.isins
      ? undefined
      : await refreshBitpandaListings(ctx, Date.now());
    const optionUnderlyings = args.isins
      ? undefined
      : await refreshOptionUnderlyings(ctx);
    const isins: string[] =
      args.isins ??
      (await ctx.runQuery(internal.assetPrices.heldSecurityIsins, {}));
    const now = Date.now();
    const prices = [];
    for (const isin of isins) {
      try {
        const hits = searchHits(await fetchYahooJson(yahooSearchUrl(isin)));
        const listings: SecurityListing[] = [];
        for (const hit of hits) {
          try {
            const listing = chartListing(
              await fetchYahooJson(yahooChartUrl(hit.symbol)),
              hit.quoteType,
            );
            if (listing) listings.push(listing);
          } catch (error) {
            console.warn(`[SECURITY PRICES] ${hit.symbol}:`, describeError(error));
          }
        }
        const chosen = conservativeListing(listings, now);
        if (!chosen) continue;
        prices.push({
          isin,
          ticker: chosen.symbol,
          price: chosen.price,
          currency: chosen.currency,
          quoteType:
            QUOTE_TYPE_BY_SUBCATEGORY[
              securitySubcategory(hits.map((h) => h.quoteType))
            ],
        });
      } catch (error) {
        console.warn(`[SECURITY PRICES] ${isin}:`, describeError(error));
      }
    }
    if (prices.length === 0) {
      return { isins: isins.length, stored: 0, bitpandaListings, optionUnderlyings };
    }
    const result: { stored: number } = await ctx.runMutation(
      internal.assetPrices.storeSecurityPrices,
      { prices },
    );
    return {
      isins: isins.length,
      stored: result.stored,
      bitpandaListings,
      optionUnderlyings,
    };
  },
});

/**
 * Re-read the listings of the Bitpanda ETFs a sync priced by one, store
 * them and re-price those holdings. Fails softly: a holding keeps its
 * price until the next run or sync. Returns the listings stored.
 */
async function refreshBitpandaListings(
  ctx: ActionCtx,
  now: number,
): Promise<number> {
  try {
    const symbols: string[] = await ctx.runQuery(
      internal.assetPrices.heldBitpandaListingSymbols,
      {},
    );
    const listings = await fetchBitpandaListings(symbols, now);
    if (listings.length === 0) return 0;
    await ctx.runMutation(internal.assetPrices.storeBitpandaListings, { listings });
    await ctx.runMutation(internal.assetPrices.repriceBitpandaHoldings, { cursor: null });
    return listings.length;
  } catch (error) {
    console.warn("[SECURITY PRICES] Bitpanda listings:", describeError(error));
    return 0;
  }
}

/**
 * Read and store the last price of every option's underlying (ENG-377),
 * one chart request each; only the ticker is sent. Fails softly: an
 * underlying whose read fails keeps its last quote, and a contract
 * without one shows no moneyness. Returns the quotes stored.
 */
async function refreshOptionUnderlyings(ctx: ActionCtx): Promise<number> {
  try {
    const symbols: string[] = await ctx.runQuery(
      internal.assetPrices.heldOptionUnderlyings,
      {},
    );
    const quotes = [];
    for (const symbol of symbols) {
      try {
        const listing = chartListing(await fetchYahooJson(yahooChartUrl(symbol)));
        if (listing && listing.price > 0) {
          quotes.push({
            symbol,
            price: listing.price,
            currency: listing.currency,
            ...(listing.quoteType ? { quoteType: listing.quoteType } : {}),
          });
        }
      } catch (error) {
        console.warn(`[SECURITY PRICES] underlying ${symbol}:`, describeError(error));
      }
    }
    if (quotes.length === 0) return 0;
    await ctx.runMutation(internal.assetPrices.storeUnderlyingQuotes, { quotes });
    return quotes.length;
  } catch (error) {
    console.warn("[SECURITY PRICES] option underlyings:", describeError(error));
    return 0;
  }
}
