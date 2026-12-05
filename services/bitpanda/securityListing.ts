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
 * Whether a normalized holding needs a listing: a security the ticker left
 * unpriced, under a symbol that can be a Xetra code.
 */
export function needsListing(holding: {
  assetType: string;
  symbol: string;
  currentPrice?: number;
}): boolean {
  return (
    SECURITY_ASSET_TYPES.has(holding.assetType) &&
    holding.currentPrice === undefined &&
    LISTABLE_SYMBOL.test(holding.symbol.toUpperCase())
  );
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
