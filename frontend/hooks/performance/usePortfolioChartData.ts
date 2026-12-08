/**
 * Chart data: adapts the performance engine's total-assets, net-worth or
 * category series to the chart's point shape. The engine owns the grid,
 * the values, the vault's continuous valuation and the cost line, and ends
 * the series at the overview's live figure when given one; nothing is
 * drawn before the first known point.
 */

import { useMemo } from "react";
import type { InvestmentCurrency } from "@/lib/types/investments";

import {
  toChartPoints,
  type ChartPoint,
  type TimeRange,
} from "@/lib/performance";

import {
  categoryMeasure,
  portfolioLiveEnd,
  useCategoryPerformance,
  type LivePortfolioTotals,
} from "./useCategoryPerformance";

/** What the chart plots: gross assets, or assets less debt */
export type PortfolioChartMetric = "totalAssets" | "netWorth";

export interface UsePortfolioChartDataOptions {
  timeRange: TimeRange;
  /** Default "totalAssets" */
  metric?: PortfolioChartMetric;
  /** The overview's live totals: the series ends at them (PF-05) */
  live?: LivePortfolioTotals;
  enabled?: boolean;
}

export interface UsePortfolioChartDataResult {
  dataPoints: ChartPoint[];
  /** Some values are incomplete (a missing price, a partly failed sync) */
  partial: boolean;
  /** The display currency the values are in */
  currency: InvestmentCurrency;
  isLoading: boolean;
}

const MEASURES = {
  totalAssets: { kind: "totalAssets" },
  netWorth: { kind: "netWorth" },
} as const;

export function usePortfolioChartData(
  options: UsePortfolioChartDataOptions,
): UsePortfolioChartDataResult {
  const { timeRange, metric = "totalAssets", live, enabled = true } = options;
  const liveEnd = live && portfolioLiveEnd(metric, live);
  const { dataPoints, metrics, currency, isLoading } = useCategoryPerformance(
    MEASURES[metric],
    timeRange,
    { includeDataPoints: true, enabled, liveEnd },
  );

  return useMemo(
    () => ({
      dataPoints: toChartPoints(dataPoints),
      partial: metrics?.partial ?? false,
      currency,
      isLoading,
    }),
    [dataPoints, metrics, currency, isLoading],
  );
}

export interface CategoryChartDataResult {
  dataPoints: ChartPoint[];
  /** Some values are incomplete (a missing price, a partly failed sync) */
  partial: boolean;
  /** The display currency the values are in */
  currency: InvestmentCurrency;
  isLoading: boolean;
}

/**
 * A category page's chart: the engine's series for the category over the
 * range, from the snapshots' categoryBreakdown (and the vault at spot for
 * commodities), with its per-point cost line. With a subcategory, the
 * series of that subcategory alone (a subcategory page). For a
 * flow-adjusted category each point also carries its time-weighted return
 * since the range start (ChartPoint.returnPercent), which a benchmark is
 * laid over (useBenchmarkOverlay).
 */
export function useCategoryChartData(
  category: string,
  timeRange: TimeRange,
  options?: { enabled?: boolean; subcategory?: string },
): CategoryChartDataResult {
  const subcategory = options?.subcategory;
  const measure = useMemo(
    () => categoryMeasure(category, subcategory),
    [category, subcategory],
  );
  const { dataPoints, returnSeries, metrics, currency, isLoading } =
    useCategoryPerformance(measure, timeRange, {
      includeDataPoints: true,
      enabled: options?.enabled ?? true,
    });
  return useMemo(
    () => ({
      dataPoints: toChartPoints(dataPoints, returnSeries),
      partial: metrics?.partial ?? false,
      currency,
      isLoading,
    }),
    [dataPoints, returnSeries, metrics, currency, isLoading],
  );
}
