/**
 * Bitpanda securities its public ticker does not price (ENG-341).
 *
 * Some savings-plan ETFs (seen 2026-12: IS3N, the iShares Core MSCI EM IMI
 * UCITS ETF) are in a user's `/asset-wallets` but on neither Bitpanda's
 * ticker nor its public asset catalog. Their symbol is the Xetra code, so
 * Yahoo's Xetra listing (`<SYMBOL>.DE`) prices them, in EUR, and its
 * instrument type and long name say what they are: the holding is filed
 * as an ETF with its fund name, whatever wallet group it arrived in.
 *
 * Only an exact `<SYMBOL>.DE` listing that Yahoo calls an ETF, quoted in
 * EUR with a recent price, is accepted. A stock missing from the ticker is
 * left alone: a Xetra code equal to a Bitpanda stock symbol may be another
 * company, and an unpriced holding counts at its cost
 * (portfolio/categorySummary.ts bitpandaValuation), which is the safer
 * error.
 *
 * Framework-free: used by the Bitpanda sync and the security price refresh
 * (frontend/convex/actions/bitpanda.ts, actions/securityPrices.ts) and by
 * the re-pricing in frontend/convex/assetPrices.ts.
 */

import { LISTING_MAX_AGE_MS } from "../banking/securityTrades";
import { roundMoney } from "../finance/financeService";
import { chartListing } from "../pricing/yahooQuotes";
import type { BitpandaHolding } from "./normalize";

/** Yahoo's suffix for Xetra listings. */
const XETRA_SUFFIX = ".DE";

/** The only quote type and currency a listing is accepted in. */
const LISTING_QUOTE_TYPE = "ETF";
const LISTING_CURRENCY = "EUR";

/** Wallet groups a security can arrive in (normalize.ts normalizeAssetClass). */
const SECURITY_ASSET_TYPES = new Set(["stock", "etf"]);

/** A Bitpanda symbol that can be a Xetra code: letters and digits only. */
const LISTABLE_SYMBOL = /^[A-Z0-9]{2,12}$/;

/** The Yahoo ticker of a Bitpanda symbol's Xetra listing. */
export function bitpandaListingTicker(symbol: string): string {
  return `${symbol.toUpperCase()}${XETRA_SUFFIX}`;
}

/**
 * Whether a normalized holding can have a listing: a security, priced or
 * not, under a symbol that can be a Xetra code.
 */
export function isListable(holding: { assetType: string; symbol: string }): boolean {
  return (
    SECURITY_ASSET_TYPES.has(holding.assetType) &&
    LISTABLE_SYMBOL.test(holding.symbol.toUpperCase())
  );
}

/**
 * Whether a normalized holding needs a listing read: a listable security
 * the ticker left unpriced.
 */
export function needsListing(holding: {
  assetType: string;
  symbol: string;
  currentPrice?: number;
}): boolean {
  return isListable(holding) && holding.currentPrice === undefined;
}

/** A Bitpanda security's Xetra listing. */
export interface BitpandaListing {
  /** The Bitpanda symbol */
  symbol: string;
  /** The Yahoo ticker, `<SYMBOL>.DE` */
  ticker: string;
  /** EUR per unit */
  price: number;
  currency: string;
  quoteType: string;
  /** The fund's long name */
  name?: string;
}

/**
 * The listing in a Yahoo chart response for a Bitpanda symbol; null unless
 * it is that symbol's Xetra listing, an ETF in EUR with a price set within
 * LISTING_MAX_AGE_MS.
 */
export function bitpandaListing(
  symbol: string,
  chartPayload: unknown,
  now: number,
): BitpandaListing | null {
  const ticker = bitpandaListingTicker(symbol);
  const listing = chartListing(chartPayload);
  if (
    !listing ||
    listing.symbol.toUpperCase() !== ticker ||
    listing.quoteType?.toUpperCase() !== LISTING_QUOTE_TYPE ||
    listing.currency !== LISTING_CURRENCY ||
    !Number.isFinite(listing.price) ||
    listing.price <= 0 ||
    now - listing.marketTime > LISTING_MAX_AGE_MS
  ) {
    return null;
  }
  return {
    symbol: symbol.toUpperCase(),
    ticker,
    price: listing.price,
    currency: listing.currency,
    quoteType: LISTING_QUOTE_TYPE,
    ...(listing.name ? { name: listing.name } : {}),
  };
}

/**
 * Whether a stored listing (assetPrices, provider yahoo) can price or file
 * a Bitpanda holding: an ETF quoted in EUR.
 */
export function isBitpandaListing(stored: {
  quoteType?: string;
  currency: string;
}): boolean {
  return (
    stored.quoteType?.toUpperCase() === LISTING_QUOTE_TYPE &&
    stored.currency === LISTING_CURRENCY
  );
}

/**
 * A holding as its listing describes it: an ETF, named after the fund,
 * valued at the listing's price when one is given. Without a price (the
 * listing was read on an earlier run) only the type and name change, and
 * the sync keeps the holding's last price (holdingPrice.ts).
 */
export function withListing(
  holding: BitpandaHolding,
  listing: { name?: string; price?: number },
): BitpandaHolding {
  const priced =
    listing.price !== undefined && Number.isFinite(listing.price) && listing.price > 0;
  return {
    ...holding,
    assetType: "etf",
    name: listing.name ?? holding.name,
    ...(priced
      ? {
          currentPrice: listing.price,
          marketValue: roundMoney(holding.quantity * listing.price!),
        }
      : {}),
  };
}

/**
 * How far a ticker price may lie from a stored listing's price for the
 * listing to file the ticker-priced holding (applyBitpandaListings): the
 * same fund quotes the same EUR price on Bitpanda and Xetra, while a
 * stock under the same code as a Xetra ETF almost never does.
 */
const SAME_FUND_MAX_DEVIATION = 0.25;

function sameFundPrice(tickerPrice: number, listingPrice: number | undefined): boolean {
  if (listingPrice === undefined || !(listingPrice > 0) || !(tickerPrice > 0)) {
    return false;
  }
  return Math.abs(tickerPrice / listingPrice - 1) <= SAME_FUND_MAX_DEVIATION;
}

/** A stored listing (assetPrices, provider yahoo) of a Bitpanda symbol. */
export interface StoredBitpandaListing {
  symbol: string;
  name?: string;
  price?: number;
}

/** What applyBitpandaListings reads and writes, injected by the sync. */
export interface BitpandaListingIo {
  /** Read the live listings of these symbols (lib/yahoo.ts fetchBitpandaListings) */
  fetchListings(symbols: string[]): Promise<BitpandaListing[]>;
  /** Store live listings for the price refresh (assetPrices.storeBitpandaListings) */
  storeListings(listings: BitpandaListing[]): Promise<void>;
  /** The stored listings of these symbols (assetPrices.storedBitpandaListings) */
  storedListings(symbols: string[]): Promise<StoredBitpandaListing[]>;
  /** Report a failed step; the sync goes on without it */
  warn(step: string, error: unknown): void;
}

/**
 * The holdings with their Xetra listings (ENG-341). Never throws: a step
 * that fails is reported and skipped.
 *
 * - A security the ticker left unpriced is read live; a live listing
 *   types, names and prices it, and is stored for the price refresh. When
 *   the read finds nothing, a stored listing still types and names it,
 *   and the sync keeps its last price (holdingPrice.ts).
 * - A ticker-priced security keeps its ticker price, but a stored ETF
 *   listing at about the same price keeps it typed and named as that ETF.
 *   So an ETF Bitpanda files under a stock key stays an ETF, under the
 *   same holding key, if Bitpanda's ticker starts pricing it.
 */
export async function applyBitpandaListings(
  holdings: BitpandaHolding[],
  io: BitpandaListingIo,
): Promise<BitpandaHolding[]> {
  const listable = [
    ...new Set(holdings.filter(isListable).map((h) => h.symbol.toUpperCase())),
  ];
  if (listable.length === 0) return holdings;
  const unpriced = [
    ...new Set(holdings.filter(needsListing).map((h) => h.symbol.toUpperCase())),
  ];

  const live = new Map<string, BitpandaListing>();
  if (unpriced.length > 0) {
    try {
      for (const listing of await io.fetchListings(unpriced)) {
        live.set(listing.symbol.toUpperCase(), listing);
      }
    } catch (error) {
      io.warn("read", error);
    }
  }
  if (live.size > 0) {
    // Applied whether or not it is stored: only the refresh needs the row
    try {
      await io.storeListings([...live.values()]);
    } catch (error) {
      io.warn("store", error);
    }
  }

  const stored = new Map<string, StoredBitpandaListing>();
  const unread = listable.filter((symbol) => !live.has(symbol));
  if (unread.length > 0) {
    try {
      for (const listing of await io.storedListings(unread)) {
        stored.set(listing.symbol.toUpperCase(), listing);
      }
    } catch (error) {
      io.warn("stored", error);
    }
  }

  return holdings.map((h) => {
    if (!isListable(h)) return h;
    const symbol = h.symbol.toUpperCase();
    const fresh = live.get(symbol);
    if (fresh && h.currentPrice === undefined) {
      return withListing(h, { name: fresh.name, price: fresh.price });
    }
    const kept = stored.get(symbol);
    if (!kept) return h;
    if (h.currentPrice === undefined) return withListing(h, { name: kept.name });
    return sameFundPrice(h.currentPrice, kept.price)
      ? withListing(h, { name: kept.name })
      : h;
  });
}
