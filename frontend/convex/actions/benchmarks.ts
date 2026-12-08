"use node";

import { v } from "convex/values";
import { internalAction } from "../_generated/server";
import { internal } from "../_generated/api";
import { describeError } from "../../../services/security/providerError";
import { chartDailyCloses, yahooChartUrl } from "../../../services/pricing/yahooQuotes";
import { benchmarkFetchRange } from "../../../services/portfolio/benchmark";
import { fetchYahooJson } from "../lib/yahoo";

/** Closes per storeCloses mutation (a five-year backfill is ~1 300). */
const STORE_BATCH = 500;

/**
 * The daily closes of every benchmark (ENG-379,
 * services/portfolio/benchmark.ts) from Yahoo's public chart endpoint into
 * benchmarkPrices: five years when a benchmark has none yet, else the
 * shortest range back past its latest close. Run by the daily sync
 * (actions/syncAll.ts scheduledDailySync); only the symbols are sent.
 * Fails softly per benchmark: its stored closes stay.
 */
export const refreshBenchmarks = internalAction({
  args: {},
  returns: v.object({ benchmarks: v.number(), written: v.number() }),
  handler: async (ctx): Promise<{ benchmarks: number; written: number }> => {
    const today = new Date().toISOString().slice(0, 10);
    const latest = await ctx.runQuery(internal.benchmarks.latestCloses, {});
    let refreshed = 0;
    let written = 0;
    for (const { symbol, latestDate } of latest) {
      try {
        const range = benchmarkFetchRange(latestDate, today);
        const closes = chartDailyCloses(await fetchYahooJson(yahooChartUrl(symbol, range)));
        if (closes.length === 0) {
          console.warn(`[BENCHMARKS] ${symbol}: no closes in ${range}`);
          continue;
        }
        for (let i = 0; i < closes.length; i += STORE_BATCH) {
          written += await ctx.runMutation(internal.benchmarks.storeCloses, {
            symbol,
            closes: closes.slice(i, i + STORE_BATCH),
          });
        }
        refreshed++;
      } catch (error) {
        console.warn(`[BENCHMARKS] ${symbol}:`, describeError(error));
      }
    }
    return { benchmarks: refreshed, written };
  },
});
