/**
 * What a set of funds costs per year, and what that cost compounds to
 * (ENG-351). Each fund's total expense ratio (TER) comes from Yahoo
 * (services/pricing/yahooFundMetadata.ts); the values are the positions'
 * own, in whatever single currency the caller works in (the app passes
 * the display currency).
 *
 * A fund whose TER is unknown is reported apart (count and value) and is
 * never counted as free: its fees are left out of the yearly total and
 * its value out of the weighted TER, so both describe the covered funds
 * only and say how much they cover.
 *
 * The projection is a deliberately simple model: the covered value
 * compounds at an assumed gross return, less the TER, each year
 * ((1 + r − TER)ⁿ), with no contributions, taxes or trading costs. It is
 * compared with the same value at the gross return alone (what the fees
 * take) and at a low-cost reference TER (what a cheaper fund would save).
 *
 * A TER the user enters for a security (ENG-375, convex/terOverrides.ts)
 * replaces Yahoo's: resolveTer says which one counts and where it is from.
 *
 * Framework-free: imported by the app, Convex functions and vitest.
 */

import { MAX_TER } from "../pricing/yahooFundMetadata";

/** Gross yearly return the projection assumes until the user changes it. */
export const DEFAULT_GROSS_RETURN = 0.06;

/** A broad, cheap index ETF's TER, the projection's reference (0.12%). */
export const REFERENCE_TER = 0.0012;

/** Horizons the projection is shown for, in years. */
export const PROJECTION_YEARS = [10, 20, 30] as const;

export interface CostPosition {
  /** Unique per position */
  key: string;
  /** Current value; only positive values count */
  value: number;
  /** Total expense ratio per year as a fraction; null when unknown */
  ter: number | null;
}

export interface PositionCost {
  key: string;
  value: number;
  ter: number | null;
  /** value × TER; null when the TER is unknown */
  yearlyFee: number | null;
  /** This position's share of the covered funds' yearly fees, 0..1 */
  feeShare: number | null;
}

export interface FundCostSummary {
  /** Value of every position counted */
  totalValue: number;
  /** Value of the positions with a known TER */
  coveredValue: number;
  /** Σ value × TER over the positions with a known TER */
  yearlyFees: number;
  /** yearlyFees / coveredValue; null when nothing is covered */
  weightedTer: number | null;
  /** coveredValue / totalValue (0..1); null when there is no value */
  coverage: number | null;
  /** Positions whose TER is unknown, never counted as 0 */
  unknown: { count: number; value: number };
  /** Every position, largest yearly fee first, unknown TERs last */
  positions: PositionCost[];
}

/** Yearly fees and the weighted TER of a set of positions. */
export function fundCostSummary(positions: readonly CostPosition[]): FundCostSummary {
  const counted = positions.filter((p) => Number.isFinite(p.value) && p.value > 0);
  let totalValue = 0;
  let coveredValue = 0;
  let yearlyFees = 0;
  const unknown = { count: 0, value: 0 };
  for (const p of counted) {
    totalValue += p.value;
    if (p.ter === null || !Number.isFinite(p.ter) || p.ter < 0) {
      unknown.count++;
      unknown.value += p.value;
    } else {
      coveredValue += p.value;
      yearlyFees += p.value * p.ter;
    }
  }
  const rows = counted.map((p): PositionCost => {
    const known = p.ter !== null && Number.isFinite(p.ter) && p.ter >= 0;
    const yearlyFee = known ? p.value * p.ter! : null;
    return {
      key: p.key,
      value: p.value,
      ter: known ? p.ter : null,
      yearlyFee,
      feeShare: yearlyFee !== null && yearlyFees > 0 ? yearlyFee / yearlyFees : null,
    };
  });
  rows.sort((a, b) =>
    a.yearlyFee === null
      ? b.yearlyFee === null
        ? b.value - a.value
        : 1
      : b.yearlyFee === null
        ? -1
        : b.yearlyFee - a.yearlyFee,
  );
  return {
    totalValue,
    coveredValue,
    yearlyFees,
    weightedTer: coveredValue > 0 ? yearlyFees / coveredValue : null,
    coverage: totalValue > 0 ? coveredValue / totalValue : null,
    unknown,
    positions: rows,
  };
}

export interface FeeProjectionPoint {
  years: number;
  /** The value with no fees at all: value × (1 + r)ⁿ */
  withoutFees: number;
  /** At the funds' weighted TER: value × (1 + r − TER)ⁿ */
  atCurrentTer: number;
  /** At the reference TER: value × (1 + r − reference)ⁿ */
  atReferenceTer: number;
  /** What the fees cost by then: withoutFees − atCurrentTer */
  costDrag: number;
  /** What the reference would leave more (negative when it costs more) */
  savingsVsReference: number;
}

/**
 * The covered value compounded over each horizon at the gross return,
 * with the current and the reference TER taken off every year.
 */
export function feeProjection(input: {
  value: number;
  ter: number;
  grossReturn: number;
  referenceTer?: number;
  years?: readonly number[];
}): FeeProjectionPoint[] {
  const {
    value,
    ter,
    grossReturn,
    referenceTer = REFERENCE_TER,
    years = PROJECTION_YEARS,
  } = input;
  const grow = (rate: number, n: number) => value * Math.pow(Math.max(0, 1 + rate), n);
  return years.map((n) => {
    const withoutFees = grow(grossReturn, n);
    const atCurrentTer = grow(grossReturn - ter, n);
    const atReferenceTer = grow(grossReturn - referenceTer, n);
    return {
      years: n,
      withoutFees,
      atCurrentTer,
      atReferenceTer,
      costDrag: withoutFees - atCurrentTer,
      savingsVsReference: atReferenceTer - atCurrentTer,
    };
  });
}

// ═══════════════════════════════════════════════════════════════
// The user's TER (ENG-375)
// ═══════════════════════════════════════════════════════════════

/** The equities subcategories a TER can be entered for. */
export const TER_SUBCATEGORIES: ReadonlySet<string> = new Set(["etfs", "funds"]);

/** Where a position's TER comes from. */
export type TerSource = "user" | "yahoo";

const isTer = (ter: number | null | undefined): ter is number =>
  typeof ter === "number" && Number.isFinite(ter) && ter >= 0 && ter < MAX_TER;

/**
 * The TER that counts: the user's when they entered one, else Yahoo's;
 * null (unknown, never 0) when neither is a plausible TER.
 */
export function resolveTer(
  yahoo: number | null | undefined,
  user: number | null | undefined,
): { ter: number | null; source: TerSource | null } {
  if (isTer(user)) return { ter: user, source: "user" };
  if (isTer(yahoo)) return { ter: yahoo, source: "yahoo" };
  return { ter: null, source: null };
}

/**
 * Why a TER the user typed (a fraction) cannot be stored, or null: it
 * must be 0 or more and below MAX_TER (10%), as a TER read from Yahoo.
 */
export function validateTer(ter: number): "terInvalid" | null {
  return isTer(ter) ? null : "terInvalid";
}
