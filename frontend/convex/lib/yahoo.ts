/**
 * Yahoo Finance's public, keyless endpoints (services/pricing/yahooQuotes.ts
 * builds the URLs and reads the payloads). Imported by the security price
 * refresh and the Bitpanda sync (actions/securityPrices.ts,
 * actions/bitpanda.ts), and with a cookie + crumb session by the security
 * metadata refresh (actions/securityMetadata.ts,
 * services/pricing/yahooFundMetadata.ts).
 */

import { describeError } from "../../../services/security/providerError";
import { yahooChartUrl } from "../../../services/pricing/yahooQuotes";
import {
  YAHOO_COOKIE_URL,
  YAHOO_CRUMB_URL,
  cookieHeader,
  parseCrumb,
} from "../../../services/pricing/yahooFundMetadata";
import {
  bitpandaListing,
  bitpandaListingTicker,
  type BitpandaListing,
} from "../../../services/bitpanda/securityListing";

// Yahoo answers 429 to clients without a browser-like agent
const USER_AGENT = "Mozilla/5.0";

/**
 * A Yahoo JSON response; with a session (openYahooSession) its cookie is
 * sent too. A 404 reads as its body: quoteSummary answers "Quote not
 * found" with one, which parses to no metadata.
 */
export async function fetchYahooJson(
  url: string,
  session?: YahooSession,
): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json",
      ...(session ? { Cookie: session.cookie } : {}),
    },
  });
  if (!response.ok && !(session && response.status === 404)) {
    throw new Error(`Yahoo ${response.status}`);
  }
  return await response.json();
}

/** A cookie and the crumb issued for it, for quoteSummary. */
export interface YahooSession {
  cookie: string;
  crumb: string;
}

/**
 * The cookie + crumb handshake quoteSummary needs: fc.yahoo.com sets the
 * cookie (whatever its status), getcrumb issues a crumb for it. Throws
 * when either step yields nothing.
 */
export async function openYahooSession(): Promise<YahooSession> {
  const home = await fetch(YAHOO_COOKIE_URL, {
    headers: { "User-Agent": USER_AGENT },
    redirect: "manual",
  });
  const cookie = cookieHeader(home.headers.getSetCookie());
  if (!cookie) throw new Error("Yahoo: no session cookie");
  const response = await fetch(YAHOO_CRUMB_URL, {
    headers: { "User-Agent": USER_AGENT, Cookie: cookie },
  });
  const crumb = response.ok ? parseCrumb(await response.text()) : null;
  if (!crumb) throw new Error(`Yahoo: no crumb (${response.status})`);
  return { cookie, crumb };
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
