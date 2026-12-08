import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, query } from "./_generated/server";
import {
  BENCHMARKS,
  BENCHMARK_IDS,
  isBenchmarkId,
} from "../../services/portfolio/benchmark";

/**
 * Benchmark closes (ENG-379, services/portfolio/benchmark.ts): the daily
 * closes of the benchmark ETFs in `benchmarkPrices`, written by
 * actions/benchmarks.ts (five years on the first run, then the days since
 * the last close, from the daily sync) and read by the performance chart's
 * overlay and the private equity PME. No user data: every user reads the
 * same rows.
 */

/** Guard only: about eight years of trading days. */
const MAX_CLOSES = 2_000;

const closeValidator = v.object({ date: v.string(), close: v.number() });

/** The latest stored close of each benchmark, for the refresh to start from. */
export const latestCloses = internalQuery({
  args: {},
  returns: v.array(
    v.object({ symbol: v.string(), latestDate: v.union(v.string(), v.null()) }),
  ),
  handler: async (ctx) =>
    await Promise.all(
      BENCHMARK_IDS.map(async (id) => {
        const { symbol } = BENCHMARKS[id];
        const latest = await ctx.db
          .query("benchmarkPrices")
          .withIndex("by_symbol_date", (q) => q.eq("symbol", symbol))
          .order("desc")
          .first();
        return { symbol, latestDate: latest?.date ?? null };
      }),
    ),
});

/** Upsert closes of one benchmark; a changed close is corrected. */
export const storeCloses = internalMutation({
  args: { symbol: v.string(), closes: v.array(closeValidator) },
  returns: v.number(),
  handler: async (ctx, { symbol, closes }) => {
    const fetchedAt = Date.now();
    let written = 0;
    for (const { date, close } of closes) {
      const existing = await ctx.db
        .query("benchmarkPrices")
        .withIndex("by_symbol_date", (q) => q.eq("symbol", symbol).eq("date", date))
        .unique();
      if (!existing) {
        await ctx.db.insert("benchmarkPrices", { symbol, date, close, fetchedAt });
        written++;
      } else if (existing.close !== close) {
        await ctx.db.patch(existing._id, { close, fetchedAt });
        written++;
      }
    }
    return written;
  },
});

/**
 * A benchmark's daily closes in EUR from `since` (YYYY-MM-DD) on, oldest first,
 * led by the last close before it so the series has a level on `since`
 * itself; every stored close without `since`. Empty until the first
 * refresh has run.
 */
export const getCloses = query({
  args: { benchmark: v.string(), since: v.optional(v.string()) },
  returns: v.array(closeValidator),
  handler: async (ctx, { benchmark, since }) => {
    if (!isBenchmarkId(benchmark)) {
      throw new ConvexError(`Unknown benchmark: ${benchmark}`);
    }
    const { symbol } = BENCHMARKS[benchmark];
    // Newest first, so the guard drops the oldest days
    const newestFirst = await ctx.db
      .query("benchmarkPrices")
      .withIndex("by_symbol_date", (q) =>
        since === undefined ? q.eq("symbol", symbol) : q.eq("symbol", symbol).gte("date", since),
      )
      .order("desc")
      .take(MAX_CLOSES);
    const baseline =
      since !== undefined && newestFirst.length < MAX_CLOSES
        ? await ctx.db
            .query("benchmarkPrices")
            .withIndex("by_symbol_date", (q) => q.eq("symbol", symbol).lt("date", since))
            .order("desc")
            .first()
        : null;
    const rows = newestFirst.reverse();
    return (baseline ? [baseline, ...rows] : rows).map((r) => ({
      date: r.date,
      close: r.close,
    }));
  },
});
