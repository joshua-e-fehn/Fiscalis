/**
 * ETF look-through and overlap (ENG-373): what a set of ETFs holds
 * underneath, and how much any two of them hold in common.
 *
 * The holdings are each ETF's **top 10 only**, as Yahoo reports them
 * (services/pricing/yahooFundMetadata.ts FundHolding). Every figure here
 * is therefore a lower bound over the top 10, never the full portfolio:
 * a stock outside an ETF's top 10 counts 0 for it, and the overlap of two
 * broad index funds is far larger than their top 10 share. The UI says
 * so wherever it shows them.
 *
 * - Look-through exposure of an underlying holding = Σ over ETFs of
 *   (the ETF's weight among the user's ETFs × the holding's weight in it),
 *   combined across ETFs by issuer (issuers.ts, ENG-410: GOOGL and GOOG
 *   are one Alphabet).
 * - Pairwise overlap of ETFs A and B = Σ over the issuers in both top 10s
 *   of min(wA_i, wB_i), each issuer's share classes summed first.
 * - Sector look-through = Σ over ETFs of (ETF weight × sector weight),
 *   from the full sector weights (not top-10 bound), over the ETFs that
 *   report them.
 *
 * Framework-free: imported by the app and vitest.
 */

import type { FundHolding } from "../pricing/yahooFundMetadata";
import { issuerResolver, normalizeSymbol, type IssuerResolver } from "./issuers";

/** One ETF the user holds, with what it holds. */
export interface LookThroughFund {
  /** Unique per ETF (the position's key) */
  key: string;
  /** Current value; only positive values count */
  value: number;
  /** Its top holdings (weights 0..1); empty when unknown */
  holdings: readonly FundHolding[];
  /** Sector → share 0..1; empty when unknown */
  sectorWeights?: Readonly<Record<string, number>>;
}

/** An underlying issuer, combined over the user's ETFs and share classes. */
export interface UnderlyingExposure {
  /** Stable key of the issuer (issuers.ts) */
  key: string;
  /** Its upper-case symbols, as the ETFs list them, in first-seen order */
  symbols: string[];
  /** The issuer's name, without a share class */
  name: string;
  /** Share of the user's ETFs, 0..1 */
  weight: number;
  /** weight × the ETFs' total value, in the caller's currency */
  value: number;
  /** The ETFs it is in, by key */
  funds: string[];
}

export interface LookThrough {
  /** Value of the ETFs counted (positive values) */
  totalValue: number;
  /** Value of the ETFs that report holdings */
  coveredValue: number;
  /** Underlying holdings, largest exposure first */
  holdings: UnderlyingExposure[];
  /** Σ holdings' weight: the share of the ETFs the top 10s explain */
  explainedWeight: number;
}

/** One resolver over every holding of these funds. */
const resolverOf = (funds: readonly { holdings: readonly FundHolding[] }[]) =>
  issuerResolver(funds.flatMap((f) => f.holdings));

/** The ETFs that count, with their weight among them (0..1). */
function weighted(
  funds: readonly LookThroughFund[],
): { fund: LookThroughFund; weight: number }[] {
  const counted = funds.filter((f) => Number.isFinite(f.value) && f.value > 0);
  const total = counted.reduce((sum, f) => sum + f.value, 0);
  return total > 0 ? counted.map((fund) => ({ fund, weight: fund.value / total })) : [];
}

/** Look-through exposure to each underlying issuer, its share classes combined. */
export function lookThroughHoldings(funds: readonly LookThroughFund[]): LookThrough {
  const counted = weighted(funds);
  const issuers = resolverOf(counted.map((c) => c.fund));
  const totalValue = counted.reduce((sum, c) => sum + c.fund.value, 0);
  const byIssuer = new Map<string, UnderlyingExposure>();
  let coveredValue = 0;
  for (const { fund, weight } of counted) {
    if (fund.holdings.length > 0) coveredValue += fund.value;
    for (const h of fund.holdings) {
      if (!(h.weight > 0)) continue;
      const issuer = issuers.of(h);
      const symbol = normalizeSymbol(h.symbol);
      const exposure = weight * h.weight;
      const seen = byIssuer.get(issuer.key);
      if (seen) {
        seen.weight += exposure;
        if (!seen.symbols.includes(symbol)) seen.symbols.push(symbol);
        if (!seen.funds.includes(fund.key)) seen.funds.push(fund.key);
      } else {
        byIssuer.set(issuer.key, {
          key: issuer.key,
          symbols: [symbol],
          name: issuer.name,
          weight: exposure,
          value: 0,
          funds: [fund.key],
        });
      }
    }
  }
  const holdings = [...byIssuer.values()]
    .map((h) => ({ ...h, value: h.weight * totalValue }))
    .sort((a, b) => b.weight - a.weight || a.key.localeCompare(b.key));
  return {
    totalValue,
    coveredValue,
    holdings,
    explainedWeight: holdings.reduce((sum, h) => sum + h.weight, 0),
  };
}

/**
 * Σ min(wA_i, wB_i) over the issuers both top 10s name (0..1). An
 * issuer's share classes (and a symbol listed twice) are summed first, so
 * GOOGL in one ETF overlaps GOOG in another. `issuers` must cover both
 * lists; by default it is built over them.
 */
export function pairOverlap(
  a: readonly FundHolding[],
  b: readonly FundHolding[],
  issuers: IssuerResolver = issuerResolver([...a, ...b]),
): number {
  const sum = (holdings: readonly FundHolding[]) => {
    const out = new Map<string, number>();
    for (const h of holdings) {
      if (!(h.weight > 0)) continue;
      const key = issuers.of(h).key;
      out.set(key, (out.get(key) ?? 0) + h.weight);
    }
    return out;
  };
  const wa = sum(a);
  const wb = sum(b);
  let overlap = 0;
  for (const [key, weight] of wa) {
    const other = wb.get(key);
    if (other !== undefined) overlap += Math.min(weight, other);
  }
  return overlap;
}

export interface OverlapMatrix {
  /** The ETFs with holdings, in the order given */
  keys: string[];
  /** cells[i][j] = pairOverlap(i, j); the diagonal is each top 10's total */
  cells: number[][];
}

/** The pairwise overlap of the ETFs that report holdings. */
export function overlapMatrix(funds: readonly LookThroughFund[]): OverlapMatrix {
  const withHoldings = funds.filter((f) => f.holdings.length > 0);
  // One resolver over all of them: share classes group the same in every pair
  const issuers = resolverOf(withHoldings);
  return {
    keys: withHoldings.map((f) => f.key),
    cells: withHoldings.map((a) =>
      withHoldings.map((b) => pairOverlap(a.holdings, b.holdings, issuers)),
    ),
  };
}

/**
 * Sector look-through: each sector's share of the ETFs that report sector
 * weights (renormalised over them, so ETFs without sectors do not dilute
 * it), largest first.
 */
export function lookThroughSectors(
  funds: readonly LookThroughFund[],
): { sector: string; weight: number }[] {
  const reporting = weighted(
    funds.filter((f) => f.sectorWeights && Object.keys(f.sectorWeights).length > 0),
  );
  const bySector = new Map<string, number>();
  for (const { fund, weight } of reporting) {
    for (const [sector, share] of Object.entries(fund.sectorWeights ?? {})) {
      if (!(share > 0)) continue;
      bySector.set(sector, (bySector.get(sector) ?? 0) + weight * share);
    }
  }
  return [...bySector.entries()]
    .map(([sector, weight]) => ({ sector, weight }))
    .sort((a, b) => b.weight - a.weight || a.sector.localeCompare(b.sector));
}
