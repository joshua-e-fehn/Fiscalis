/**
 * The chart's point shape for an engine series.
 *
 * The engine already fixes the range: its first point sits exactly at the
 * range start (the baseline a range change is measured from) and its last at
 * the end, both from one clock read. A chart therefore plots the series as
 * it comes and never filters it by the range again: a second `Date.now()`
 * lies later and would cut the start point.
 */

import type { PerformanceDataPoint, ReturnPoint } from "./types";

/** One chart point; `cost` is the cost line, null (a gap) where unknown */
export interface ChartPoint {
  /** ISO date (YYYY-MM-DD) */
  date: string;
  timestamp: number;
  value: number;
  cost: number | null;
  /**
   * With a return series: the time-weighted return since the range start
   * in % (PerformanceResult.returnSeries), null where it means nothing
   */
  returnPercent?: number | null;
}

/**
 * An engine series as chart points, in time order, every point kept; with
 * the result's return series, each point carries its return.
 */
export function toChartPoints(
  points: readonly PerformanceDataPoint[],
  returnSeries?: readonly ReturnPoint[],
): ChartPoint[] {
  const returns = returnSeries && new Map(returnSeries.map((r) => [r.timestamp, r.percent]));
  return points
    .map((p) => ({
      date: new Date(p.timestamp).toISOString().slice(0, 10),
      timestamp: p.timestamp,
      value: p.value,
      cost: p.costBasis,
      ...(returns && { returnPercent: returns.get(p.timestamp) ?? null }),
    }))
    .sort((a, b) => a.timestamp - b.timestamp);
}
