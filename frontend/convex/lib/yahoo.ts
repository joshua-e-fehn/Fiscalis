/**
 * Yahoo Finance's public, keyless endpoints (services/pricing/yahooQuotes.ts
 * builds the URLs and reads the payloads). Imported by the security price
 * refresh and the Bitpanda sync (actions/securityPrices.ts,
 * actions/bitpanda.ts).
 */

import { describeError } from "../../../services/security/providerError";
import { yahooChartUrl } from "../../../services/pricing/yahooQuotes";
import {
  bitpandaListing,
  bitpandaListingTicker,
  type BitpandaListing,
} from "../../../services/bitpanda/securityListing";

export async function fetchYahooJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    // Yahoo answers 429 to clients without a browser-like agent
    headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
  });
  if (!response.ok) throw new Error(`Yahoo ${response.status}`);
  return await response.json();
}

/**
 * The Xetra listings of these Bitpanda symbols that are ETFs priced in EUR
 * (securityListing.ts). One chart request each; only the symbol is sent.
 * A failed read is logged and skipped.
 */
export async function fetchBitpandaListings(
  symbols: readonly string[],
  now: number,
): Promise<BitpandaListing[]> {
  const listings: BitpandaListing[] = [];
  for (const symbol of symbols) {
    const ticker = bitpandaListingTicker(symbol);
    try {
      const listing = bitpandaListing(
        symbol,
        await fetchYahooJson(yahooChartUrl(ticker)),
        now,
      );
      if (listing) listings.push(listing);
    } catch (error) {
      console.warn(`[SECURITY PRICES] ${ticker}:`, describeError(error));
    }
  }
  return listings;
}
