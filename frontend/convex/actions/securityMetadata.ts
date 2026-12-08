"use node";

import { v } from "convex/values";
import { internalAction } from "../_generated/server";
import { internal } from "../_generated/api";
import { describeError } from "../../../services/security/providerError";
import { searchHits, yahooSearchUrl } from "../../../services/pricing/yahooQuotes";
import {
  SECURITY_METADATA_FRESH_MS,
  hasFundDetail,
  metadataCandidates,
  parseFundMetadata,
  storedFundMetadata,
  yahooQuoteSummaryUrl,
  type FundMetadata,
} from "../../../services/pricing/yahooFundMetadata";
import { fetchYahooJson, openYahooSession, type YahooSession } from "../lib/yahoo";
import type { MetadataTarget } from "../securityMetadata";
import type { Infer } from "convex/values";
import type { securityMetadataRowValidator } from "../lib/securityMetadataValidators";

/**
 * Fund and security metadata from Yahoo (ENG-351,
 * services/pricing/yahooFundMetadata.ts) into `securityMetadata`.
 *
 * Weekly (crons.ts) for every security anyone holds, and after a user's
 * sync (syncAll.ts) for that user's, skipping rows fetched in the last
 * SECURITY_METADATA_FRESH_MS. Each security is resolved to Yahoo symbols
 * as the price refresh does: the listings already known for it (a bank
 * depot ISIN's stored listing, a Bitpanda ETF's Xetra code), then Yahoo's
 * search for its ISIN or ticker (yahooSearchUrl / searchHits). The first
 * symbol whose quoteSummary says something is stored.
 *
 * Fails softly: a security Yahoo cannot describe, or whose read fails,
 * keeps its last row; no session (Yahoo refuses the crumb) stores nothing.
 */
export const refreshSecurityMetadata = internalAction({
  args: {
    // Only this user's securities (after their sync); every held one when absent
    userId: v.optional(v.string()),
    // Re-read rows still fresh (the weekly run)
    force: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    { userId, force },
  ): Promise<{ securities: number; read: number; stored: number }> => {
    const now = Date.now();
    const targets: MetadataTarget[] = await ctx.runQuery(
      internal.securityMetadata.heldSecurities,
      { userId },
    );
    const due = targets.filter(
      (t) => force || t.fetchedAt === undefined || now - t.fetchedAt > SECURITY_METADATA_FRESH_MS,
    );
    if (due.length === 0) return { securities: targets.length, read: 0, stored: 0 };

    let session: YahooSession;
    try {
      session = await openYahooSession();
    } catch (error) {
      console.warn("[SECURITY METADATA] session:", describeError(error));
      return { securities: targets.length, read: 0, stored: 0 };
    }

    const rows: Infer<typeof securityMetadataRowValidator>[] = [];
    for (const target of due) {
      try {
        const found = await readSecurity(target, session);
        if (!found) continue;
        rows.push({
          key: target.key,
          symbol: found.symbol,
          ...(target.isin ? { isin: target.isin } : {}),
          ...storedFundMetadata(found.metadata),
        });
      } catch (error) {
        console.warn(`[SECURITY METADATA] ${target.key}:`, describeError(error));
      }
    }
    if (rows.length === 0) return { securities: targets.length, read: due.length, stored: 0 };
    const result: { stored: number } = await ctx.runMutation(
      internal.securityMetadata.storeSecurityMetadata,
      { rows },
    );
    return { securities: targets.length, read: due.length, stored: result.stored };
  },
});

/**
 * The first candidate symbol whose metadata says something beyond its
 * type; null when none does. A failed candidate, or a failed search, is
 * logged and skipped (the known listings are still tried).
 */
async function readSecurity(
  target: MetadataTarget,
  session: YahooSession,
): Promise<{ symbol: string; metadata: FundMetadata } | null> {
  // A failed search still leaves the known listings to try
  let hits: ReturnType<typeof searchHits> = [];
  try {
    hits = searchHits(await fetchYahooJson(yahooSearchUrl(target.query)));
  } catch (error) {
    console.warn(`[SECURITY METADATA] search ${target.query}:`, describeError(error));
  }
  for (const symbol of metadataCandidates(target.known, hits)) {
    try {
      const metadata = parseFundMetadata(
        await fetchYahooJson(yahooQuoteSummaryUrl(symbol, session.crumb), session),
      );
      if (metadata && hasFundDetail(metadata)) return { symbol, metadata };
    } catch (error) {
      console.warn(`[SECURITY METADATA] ${symbol}:`, describeError(error));
    }
  }
  return null;
}
