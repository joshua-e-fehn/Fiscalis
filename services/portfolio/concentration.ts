/**
 * Concentration of a set of holdings (ENG-350): how much of the whole
 * each one is, how much the largest ones are together, and how many
 * equally sized holdings the set is worth (the effective number of
 * holdings, 1 / HHI).
 *
 * - weights are shares of the positive total, 0..1, largest first;
 *   holdings with the same key (a symbol held at two brokers) are one
 *   holding (positionAllocations in categorySummary.ts);
 * - a holding that is not worth anything positive (a short position, a
 *   zero) has no weight and is counted in `excluded`;
 * - HHI (Herfindahl-Hirschman index) is the sum of the squared weights:
 *   1 for a single holding, 1/n for n equal ones.
 *
 * Shares are scale-invariant, so values may be in any one currency.
 * Framework-free: the subcategory pages' Concentration tab reads it, and
 * so can portfolio insights.
 */

import { positionAllocations } from "./categorySummary";

/** A holding's weight of the largest position that warrants a warning */
export const LARGEST_POSITION_WARNING = 0.2;

/** The "top N" of a concentration summary besides the largest one */
export const TOP_HOLDINGS = 5;

export interface ConcentrationInput {
  /** Holdings with the same key are merged (e.g. the upper-case symbol) */
  key: string;
  name: string;
  /** Value in any one currency; not positive means no weight */
  value: number;
}

export interface HoldingWeight {
  key: string;
  /** The first merged holding's name */
  name: string;
  value: number;
  /** Share of the positive total, 0..1 */
  weight: number;
}

/**
 * The weight of each holding of positive value, largest first; equal
 * keys merged.
 */
export function holdingWeights(holdings: ConcentrationInput[]): HoldingWeight[] {
  const shares = positionAllocations(
    holdings.filter((h) => h.value > 0),
    { thresholdPercent: 0, maxSlices: Number.POSITIVE_INFINITY },
  );
  return shares.map(({ key, name, value, percentage }) => ({
    key,
    name,
    value,
    weight: percentage / 100,
  }));
}

/** Sum of the squared weights (0..1); 0 for no weights. */
export function herfindahlIndex(weights: readonly number[]): number {
  return weights.reduce((sum, w) => sum + w * w, 0);
}

/**
 * How many equally sized holdings would be as concentrated: 1 / HHI.
 * Null for no weights.
 */
export function effectiveHoldings(weights: readonly number[]): number | null {
  const hhi = herfindahlIndex(weights);
  return hhi > 0 ? 1 / hhi : null;
}

/** The combined weight of the `n` largest (0..1). */
export function topShare(weights: readonly number[], n: number): number {
  return [...weights]
    .sort((a, b) => b - a)
    .slice(0, Math.max(0, n))
    .reduce((sum, w) => sum + w, 0);
}

export interface ConcentrationSummary {
  /** Largest first */
  weights: HoldingWeight[];
  /** Sum of the positive values */
  total: number;
  /** Null when no holding has a positive value */
  largest: HoldingWeight | null;
  hhi: number;
  /** 1 / HHI; null when no holding has a positive value */
  effectiveCount: number | null;
  /** Weight of the largest holding (0..1) */
  top1Share: number;
  /** Combined weight of the `topN` largest (0..1) */
  topNShare: number;
  topN: number;
  /** Input holdings without a positive value (shorts, zeros) */
  excluded: number;
  /** The largest weight is above `warnAbove` */
  largestAboveThreshold: boolean;
}

/**
 * Concentration of a set of holdings: weights, HHI, effective number of
 * holdings and top shares, and whether the largest holding is above
 * `warnAbove` (default LARGEST_POSITION_WARNING).
 */
export function concentration(
  holdings: ConcentrationInput[],
  options?: { topN?: number; warnAbove?: number },
): ConcentrationSummary {
  const topN = options?.topN ?? TOP_HOLDINGS;
  const warnAbove = options?.warnAbove ?? LARGEST_POSITION_WARNING;
  const weights = holdingWeights(holdings);
  const shares = weights.map((w) => w.weight);
  const largest = weights[0] ?? null;
  return {
    weights,
    total: weights.reduce((sum, w) => sum + w.value, 0),
    largest,
    hhi: herfindahlIndex(shares),
    effectiveCount: effectiveHoldings(shares),
    top1Share: largest?.weight ?? 0,
    topNShare: topShare(shares, topN),
    topN,
    excluded: holdings.filter((h) => !(h.value > 0)).length,
    largestAboveThreshold: largest !== null && largest.weight > warnAbove,
  };
}
