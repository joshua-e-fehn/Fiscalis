/**
 * Performance Strategy Types
 *
 * Defines the strategy interface and supporting types for
 * discrete and continuous performance calculation strategies.
 */

import type {
  TimeRange,
  TimeInterval,
  PerformanceDataPoint,
  PerformanceMetrics,
  PerformanceResult,
  ValueType,
  DataQuality,
  SnapshotData,
  HoldingData,
  PriceData,
  PricePoint,
  ContinuousSource,
  CashFlow,
  FlowCoverage,
} from "../types";

// ═══════════════════════════════════════════════════════════════
// Strategy Input Types
// ═══════════════════════════════════════════════════════════════

/**
 * Common options for all performance calculations
 */
export interface PerformanceCalculationOptions {
  /** Time range to calculate */
  timeRange: TimeRange;
  /** Override the default interval for data points */
  interval?: TimeInterval;
  /** Override the end timestamp (defaults to now) */
  endTimestamp?: number;
  /** Include detailed data points in result */
  includeDataPoints?: boolean;
  /** Interpolation gap limit in grid intervals (ValuationConfig.maxInterpolationGap) */
  maxInterpolationGap?: number;
  /** Where the changes are measured from (default "rangeStart") */
  baseline?: Baseline;
  /**
   * The measure's live value now (the overview the headline cards show).
   * The hybrid strategy ends the series at it: the point at the range end
   * is replaced by this value, so a card and a chart over the series end
   * where the live figure stands rather than at the last snapshot.
   */
  liveEnd?: LiveEnd;
}

/** A measure's live value and cost line at the range end. */
export interface LiveEnd {
  value: number;
  /** Cost line (PerformanceDataPoint.costBasis); null when unknown */
  costBasis: number | null;
}

/**
 * The point changes are measured from:
 * - rangeStart: the value at the range start; a series that starts later
 *   has insufficient history and no changes;
 * - firstPoint: the first point of the series, i.e. since tracking started
 *   when that is after the range start.
 */
export type Baseline = "rangeStart" | "firstPoint";

/**
 * The figure a snapshot series measures. Every caller names it, so a chart
 * and a card on the same page cannot silently measure different things.
 */
export type SnapshotMetric =
  | { kind: "netWorth" }
  | { kind: "totalAssets" }
  | { kind: "category"; category: string }
  /**
   * One subcategory of a category (a subcategory page, ENG-348), from the
   * snapshots' per-subcategory entries. Rows written before those existed
   * do not record it, so its history starts with the first row that does.
   */
  | { kind: "subcategory"; category: string; subcategory: string };

/**
 * What a performance widget measures: a snapshot metric, or one
 * continuously valued holding source alone (`{ kind: "source", source:
 * "vault" }`: the vault items without the rest of their category), which
 * has no snapshot part.
 */
export type PerformanceMeasure =
  | SnapshotMetric
  | { kind: "source"; source: string };

/**
 * Input for discrete (snapshot-based) performance calculation
 */
export interface DiscretePerformanceInput {
  /** Portfolio snapshots (any order) */
  snapshots: SnapshotData[];
  metric: SnapshotMetric;
  /**
   * Holding sources left out of the values because another strategy values
   * them (set by the hybrid strategy). A snapshot that cannot be split by
   * source (an entry of an excluded source's category without per-source
   * values, or no breakdown at all) keeps its full value and its points are
   * flagged `includesContinuous`. Their cost line is left out too where the
   * sources record their cost; otherwise the points are flagged
   * `costIncludesContinuous`.
   */
  excludeSources?: ContinuousSource[];
}

/**
 * Input for continuous (price-based) performance calculation
 */
export interface ContinuousPerformanceInput {
  /** Holdings to calculate value for */
  holdings: HoldingData[];
  /** Historical price data keyed by asset type (fetch from a few days before the range start) */
  prices: PriceData;
  /**
   * Live spot per asset type. The point at the range end is valued at it
   * with valueVaultItem, the function behind the Total Value cards.
   */
  livePrices?: Partial<Record<string, PricePoint>>;
  /** Currency of `prices` and `livePrices` (e.g. "eur") */
  currency?: string;
}

/**
 * Combined input for hybrid calculation: snapshots for everything except
 * `continuousSources`, which the continuous input values.
 */
export interface HybridPerformanceInput {
  discrete?: DiscretePerformanceInput;
  continuous?: ContinuousPerformanceInput;
  continuousSources: ContinuousSource[];
}

// ═══════════════════════════════════════════════════════════════
// Strategy Interface
// ═══════════════════════════════════════════════════════════════

/**
 * Core interface for performance calculation strategies
 *
 * Implementations:
 * - DiscretePerformanceStrategy: Uses portfolio snapshots
 * - ContinuousPerformanceStrategy: Uses real-time price data
 * - HybridPerformanceStrategy: Combines discrete + continuous
 */
export interface IPerformanceStrategy<TInput> {
  /** Strategy identifier */
  readonly strategyType: ValueType | "hybrid";

  /**
   * Calculate performance metrics for a time range
   */
  calculate(
    input: TInput,
    options: PerformanceCalculationOptions,
  ): PerformanceResult;

  /** Calculate on a given context, so combined strategies share one grid */
  calculateInContext(
    input: TInput,
    context: CalculationContext,
    includeDataPoints?: boolean,
  ): PerformanceResult;

  /**
   * Generate time series data points
   */
  generateDataPoints(
    input: TInput,
    options: PerformanceCalculationOptions,
  ): PerformanceDataPoint[];
}

// ═══════════════════════════════════════════════════════════════
// Typed Strategy Interfaces
// ═══════════════════════════════════════════════════════════════

/**
 * Strategy for discrete (snapshot-based) assets
 */
export type IDiscretePerformanceStrategy =
  IPerformanceStrategy<DiscretePerformanceInput>;

/**
 * Strategy for continuous (price-based) assets
 */
export type IContinuousPerformanceStrategy =
  IPerformanceStrategy<ContinuousPerformanceInput>;

/**
 * Strategy for hybrid calculation
 */
export type IHybridPerformanceStrategy =
  IPerformanceStrategy<HybridPerformanceInput>;

// ═══════════════════════════════════════════════════════════════
// Calculation Context
// ═══════════════════════════════════════════════════════════════

/**
 * Context passed to calculation helpers
 */
export interface CalculationContext {
  /** Start timestamp for the range */
  startTimestamp: number;
  /** End timestamp for the range */
  endTimestamp: number;
  /** Time range being calculated */
  timeRange: TimeRange;
  /** Interval between data points */
  interval: TimeInterval;
  /** Expected number of data points */
  expectedDataPoints: number;
  /** Interpolation gap limit in grid intervals */
  maxInterpolationGap?: number;
  /** Where the changes are measured from (default "rangeStart") */
  baseline?: Baseline;
  /** Live value the series ends at (PerformanceCalculationOptions.liveEnd) */
  liveEnd?: LiveEnd;
}

/**
 * Result of data point generation before metrics calculation
 */
export interface DataPointGenerationResult {
  dataPoints: PerformanceDataPoint[];
  /** Grid points backed by a real observation */
  actualDataPoints: number;
  interpolatedDataPoints: number;
  dataQuality: DataQuality;
  /**
   * Some values are incomplete: held assets without a price series
   * (continuous), or the first or last point rests on a snapshot taken
   * after a provider sync partly failed (discrete)
   */
  partial?: boolean;
  /**
   * Timestamps of the real snapshots (not grid points) the series was built
   * from, ascending. Discrete strategy only.
   */
  actualSnapshotTimestamps?: number[];
  /** External flows into the measured holdings, any order (may lie outside the range) */
  flows?: CashFlow[];
  /** How far the flows are known; "none" (default) when not flow-adjusted */
  flowCoverage?: FlowCoverage;
  /**
   * Timestamps of in-range flows that were assumed rather than derived.
   * The coverage is "estimated" only when one lies inside the measured span.
   */
  estimatedFlowTimestamps?: number[];
}
