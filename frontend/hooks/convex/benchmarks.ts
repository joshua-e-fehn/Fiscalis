import { useMemo } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { ChartPoint } from "@/lib/performance";
import {
  BENCHMARK_CLOSE_UTC_HOURS,
  benchmarkChoice,
  benchmarkLevelAt,
  benchmarkOverlay,
  type BenchmarkChoice,
} from "@/../services/portfolio/benchmark";
import { utcDay } from "@/../services/goals/input";
import type { DailyClose } from "@/../services/pricing/yahooQuotes";
import { useDisplayRateHistory } from "./displayCurrency";
import { useUserSettings } from "./onboarding";

/**
 * Benchmarks (ENG-379, services/portfolio/benchmark.ts): the user's pick,
 * stored in their settings (userSettings.benchmark, MSCI World until they
 * pick another or none), and the stored daily closes
 * (convex/benchmarks.ts). The closes are market data, the same in every
 * workspace; the pick is the viewer's own, in a team workspace too.
 */

/** The user's benchmark and a setter that shows the new pick at once. */
export function useBenchmarkChoice() {
  const settings = useUserSettings();
  const update = useMutation(api.onboarding.updateSettings).withOptimisticUpdate(
    (store, args) => {
      const current = store.getQuery(api.onboarding.getUserSettings, {});
      if (current && args.benchmark !== undefined) {
        store.setQuery(api.onboarding.getUserSettings, {}, {
          ...current,
          benchmark: args.benchmark,
        });
      }
    },
  );
  return {
    choice: benchmarkChoice(settings?.benchmark),
    setChoice: (choice: BenchmarkChoice) => {
      void update({ benchmark: choice });
    },
    isLoading: settings === undefined,
  };
}

/**
 * A benchmark's daily closes in EUR from `since` (YYYY-MM-DD, led by the
 * close before it), or all of them; undefined while loading or for none.
 */
export function useBenchmarkCloses(
  choice: BenchmarkChoice,
  since?: string,
): DailyClose[] | undefined {
  return useQuery(
    api.benchmarks.getCloses,
    choice === "none"
      ? "skip"
      : since === undefined
        ? { benchmark: choice }
        : { benchmark: choice, since },
  );
}

/**
 * The benchmark laid over a chart's return series (benchmarkOverlay), one
 * value per point in %, or null for none, while loading, or without a
 * return series (a measure that is not flow-adjusted). Each point is
 * compared with the last close known at its time (benchmarkLevelAt). The
 * closes are converted into the display currency at each day's rate, as the
 * snapshots the series comes from (useSnapshots).
 */
export function useBenchmarkOverlay(
  choice: BenchmarkChoice,
  points: readonly ChartPoint[],
): (number | null)[] | null {
  const active =
    choice !== "none" && points.some((p) => p.returnPercent != null);
  const first = active ? points[0]?.timestamp : undefined;
  // From the session whose close the first point holds (benchmarkLevelAt)
  const closes = useBenchmarkCloses(
    active ? choice : "none",
    first === undefined
      ? undefined
      : utcDay(first - BENCHMARK_CLOSE_UTC_HOURS * 3_600_000),
  );
  const rates = useDisplayRateHistory(first);
  const { rateOn } = rates;
  const ratesLoading = rates.isLoading;

  return useMemo(() => {
    if (!active || closes === undefined || ratesLoading) return null;
    return benchmarkOverlay(
      points.map((p) => ({
        timestamp: p.timestamp,
        returnPercent: p.returnPercent ?? null,
      })),
      (timestamp) => {
        const close = benchmarkLevelAt(closes, timestamp);
        return close === null ? null : close * rateOn(timestamp);
      },
    );
  }, [active, closes, ratesLoading, rateOn, points]);
}
