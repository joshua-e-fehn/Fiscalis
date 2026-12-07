/**
 * Multi-contract sub-clustering (Locked Q2 design):
 *   1. Split first on distinct SEPA `mandateRef` when multiple mandates exist for a creditor.
 *   2. Periodicity-first: test the whole merchant stream before splitting by amount
 *      (protects variable utility bills from being wrongly split).
 *   3. If multimodal (high amount spread or opaque facilitator like APPLE.COM/BILL),
 *      run 1D log-amount clustering with a temporal-overlap guard:
 *      - Concurrent tiers (same calendar months, e.g. Apple €2.99 + €19.95) -> SPLIT.
 *      - Strictly non-overlapping tiers (e.g. Netflix €12.99 before Apr, €15.99 after)
 *        -> KEEP TOGETHER for step-change detection.
 */

import { detectCadence } from "./cadence";
import type { CanonicalTxn } from "./preprocess";

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function robustCv(amounts: number[]): number {
  const med = median(amounts);
  if (med <= 0) return 0;
  const mad = median(amounts.map((a) => Math.abs(a - med)));
  return (1.4826 * mad) / med;
}

function monthKey(t: CanonicalTxn): string {
  return `${t.effectiveDate.year}-${String(t.effectiveDate.month).padStart(2, "0")}`;
}

/**
 * Simple 1D gap-based clustering on log(amountMinor).
 * Splits whenever consecutive sorted log-amounts jump by more than `logGapThreshold`.
 */
function clusterByLogAmount(
  txns: CanonicalTxn[],
  logGapThreshold = 0.22, // ~25% jump separates distinct subscription price tiers
): CanonicalTxn[][] {
  const sorted = [...txns].sort((a, b) => a.amountMinor - b.amountMinor);
  const clusters: CanonicalTxn[][] = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const prevLog = Math.log(sorted[i - 1].amountMinor);
    const curLog = Math.log(sorted[i].amountMinor);
    if (curLog - prevLog > logGapThreshold) {
      clusters.push([sorted[i]]);
    } else {
      clusters[clusters.length - 1].push(sorted[i]);
    }
  }
  // Restore chronological order inside each cluster
  for (const c of clusters) {
    c.sort((a, b) =>
      a.effectiveIso < b.effectiveIso ? -1 : a.effectiveIso > b.effectiveIso ? 1 : 0,
    );
  }
  return clusters;
}

/** Check whether two clusters overlap in calendar months (concurrent subscriptions). */
function clustersOverlapInTime(a: CanonicalTxn[], b: CanonicalTxn[]): boolean {
  const aMonths = new Set(a.map(monthKey));
  let shared = 0;
  for (const t of b) {
    if (aMonths.has(monthKey(t))) shared++;
  }
  if (shared >= 1) return true;
  // Also check interleaved date ranges: aStart <= bEnd && bStart <= aEnd
  const aStart = a[0].effectiveIso;
  const aEnd = a[a.length - 1].effectiveIso;
  const bStart = b[0].effectiveIso;
  const bEnd = b[b.length - 1].effectiveIso;
  return aStart <= bEnd && bStart <= aEnd;
}

export interface SubclusterStream {
  /** Sub-key suffix (e.g. SEPA MREF or amount bucket) so split contracts have distinct merchantKeys */
  subKeySuffix?: string;
  txns: CanonicalTxn[];
}

/**
 * Partition a single `(canonicalMerchantKey, direction, currency)` group into
 * one or more candidate contract streams.
 */
export function extractCandidateStreams(txns: CanonicalTxn[]): SubclusterStream[] {
  const activeCharges = txns.filter((t) => t.role === "charge");
  if (activeCharges.length < 2) {
    return [{ txns }];
  }

  // Step 1: Split on distinct SEPA mandate references when ≥ 2 mandates exist
  const mandateGroups = new Map<string, CanonicalTxn[]>();
  const noMandate: CanonicalTxn[] = [];
  for (const t of txns) {
    const mref = t.descriptor.sepa.mandateRef;
    if (mref) {
      const list = mandateGroups.get(mref) ?? [];
      list.push(t);
      mandateGroups.set(mref, list);
    } else {
      noMandate.push(t);
    }
  }
  if (mandateGroups.size >= 2) {
    const results: SubclusterStream[] = [];
    for (const [mref, group] of mandateGroups.entries()) {
      results.push({ subKeySuffix: `mref:${mref}`, txns: group });
    }
    if (noMandate.length > 0) {
      results.push({ txns: noMandate });
    }
    return results;
  }

  // Step 2: Periodicity-first check (protects variable utility bills from splitting)
  const isOpaque = activeCharges.some((t) => t.descriptor.isOpaqueFacilitator);
  const wholeDates = activeCharges.map((t) => t.effectiveDate);
  const wholeFit = detectCadence(wholeDates);
  const wholeCv = robustCv(activeCharges.map((t) => t.amountMinor));

  if (
    !isOpaque &&
    wholeFit &&
    wholeFit.timingScore >= 0.72 &&
    wholeFit.slotMatchRatio >= 0.8
  ) {
    // Whole stream already forms one clean periodic series (e.g. variable utility or stepped Netflix)
    return [{ txns }];
  }

  // Step 3: Multimodal log-amount sub-clustering with temporal-overlap guard
  if (activeCharges.length >= 4 && (wholeCv > 0.12 || isOpaque)) {
    const rawClusters = clusterByLogAmount(activeCharges);
    const viableClusters = rawClusters.filter((c) => c.length >= 2);

    if (viableClusters.length >= 2) {
      // Check if at least two viable clusters overlap in time (concurrent subscriptions)
      let anyOverlap = false;
      for (let i = 0; i < viableClusters.length; i++) {
        for (let j = i + 1; j < viableClusters.length; j++) {
          if (clustersOverlapInTime(viableClusters[i], viableClusters[j])) {
            anyOverlap = true;
            break;
          }
        }
        if (anyOverlap) break;
      }

      if (anyOverlap) {
        // Attach non-charge rows (retries/refunds) to nearest amount cluster
        const nonCharges = txns.filter((t) => t.role !== "charge");
        return viableClusters.map((cluster) => {
          const med = Math.round(median(cluster.map((t) => t.amountMinor)));
          const extras = nonCharges.filter(
            (nc) => Math.abs(nc.amountMinor - med) / Math.max(1, med) <= 0.1,
          );
          const merged = [...cluster, ...extras].sort((a, b) =>
            a.effectiveIso < b.effectiveIso ? -1 : a.effectiveIso > b.effectiveIso ? 1 : 0,
          );
          return {
            subKeySuffix: `amt:${med}`,
            txns: merged,
          };
        });
      }
    }
  }

  return [{ txns }];
}
