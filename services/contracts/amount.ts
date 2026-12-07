/**
 * Stage 4: Decoupled amount & step-change modeling in integer minor units.
 *
 * - Tags off-level first charges (€0–€2 or < 85% of post-first median) as trial/proration.
 * - Detects 2-segment price changes (stepped) confirmed by ≥ 2 consecutive charges.
 * - Classifies streams into `fixed`, `stepped`, `fx_drift`, or `variable` (EWMA + MAD band).
 */

import { fromMinorUnits, type ContractAmountModel, type ContractTxnRole } from "./types";
import type { CanonicalTxn } from "./preprocess";

export interface AmountAnalysis {
  amountModel: ContractAmountModel;
  /** Expected per-cycle amount in major units */
  expectedAmount: number;
  amountLow?: number;
  amountHigh?: number;
  previousAmount?: number;
  priceChangedAt?: string;
  /** Robust CV used for scoring (post-change CV if stepped) */
  effectiveCv: number;
  /** Normalized amount stability score in [0, 1] */
  amountScore: number;
  /** Optional role override for the first charge (trial / proration) */
  firstChargeRoleOverride?: ContractTxnRole;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function mad(values: number[], med: number): number {
  return median(values.map((v) => Math.abs(v - med)));
}

function robustCv(values: number[]): number {
  if (values.length < 2) return 0;
  const med = median(values);
  if (med <= 0) return 0;
  return (1.4826 * mad(values, med)) / med;
}

function ewma(values: number[], alpha = 0.35): number {
  if (values.length === 0) return 0;
  let est = values[0];
  for (let i = 1; i < values.length; i++) {
    est = alpha * values[i] + (1 - alpha) * est;
  }
  return est;
}

/**
 * Analyze a chronologically sorted series of matched charge transactions.
 */
export function analyzeAmounts(
  charges: CanonicalTxn[],
  currency: string,
): AmountAnalysis {
  if (charges.length === 0) {
    return {
      amountModel: "fixed",
      expectedAmount: 0,
      effectiveCv: 0,
      amountScore: 0,
    };
  }

  if (charges.length === 1) {
    const val = fromMinorUnits(charges[0].amountMinor, currency);
    return {
      amountModel: "fixed",
      expectedAmount: val,
      effectiveCv: 0,
      amountScore: 0.7,
    };
  }

  // 1. Trial / proration detection on first charge when n >= 3
  let firstChargeRoleOverride: ContractTxnRole | undefined;
  let modelingCharges = charges;
  if (charges.length >= 3) {
    const restAmounts = charges.slice(1).map((c) => c.amountMinor);
    const restMed = median(restAmounts);
    const firstAmt = charges[0].amountMinor;
    const isTrialKeyword = /\b(?:trial|probe|test)\b/i.test(
      charges[0].descriptor.normalizedTokens,
    );
    if (firstAmt <= 200 && restMed >= 400) {
      firstChargeRoleOverride = "trial";
      modelingCharges = charges.slice(1);
    } else if (isTrialKeyword && firstAmt < restMed * 0.85) {
      firstChargeRoleOverride = "trial";
      modelingCharges = charges.slice(1);
    } else if (firstAmt < restMed * 0.85 && robustCv(restAmounts) <= 0.04) {
      firstChargeRoleOverride = "proration";
      modelingCharges = charges.slice(1);
    }
  }

  const amounts = modelingCharges.map((c) => c.amountMinor);
  const fullMed = median(amounts);
  const fullCv = robustCv(amounts);

  // 2. 1D Step-Change Detector (n >= 4): 2-segment piecewise constant confirmed by ≥ 2 post charges
  // Note: do NOT gate on fullCv > 0 because when >50% of values are at the pre-change price, MAD is 0!
  const hasVariation = amounts.some((a) => a !== amounts[0]);
  if (modelingCharges.length >= 4 && hasVariation) {
    let bestSplit = -1;
    let bestSse = Infinity;
    let bestPostCv = 0;
    let bestPreMed = 0;
    let bestPostMed = 0;

    for (let k = 2; k <= modelingCharges.length - 2; k++) {
      const pre = amounts.slice(0, k);
      const post = amounts.slice(k);
      const preCv = robustCv(pre);
      const postCv = robustCv(post);
      const preMed = median(pre);
      const postMed = median(post);
      const relJump = Math.abs(postMed - preMed) / Math.max(1, preMed);

      // Require both halves to be tight (both MAD-based CV and max deviation <= 6%)
      const preTight =
        preCv <= 0.04 &&
        pre.every((v) => Math.abs(v - preMed) / Math.max(1, preMed) <= 0.06);
      const postTight =
        postCv <= 0.04 &&
        post.every((v) => Math.abs(v - postMed) / Math.max(1, postMed) <= 0.06);

      if (preTight && postTight && relJump >= 0.04) {
        let sse = 0;
        for (const v of pre) sse += (v - preMed) ** 2;
        for (const v of post) sse += (v - postMed) ** 2;
        if (sse < bestSse) {
          bestSse = sse;
          bestPostCv = postCv;
          bestSplit = k;
          bestPreMed = preMed;
          bestPostMed = postMed;
        }
      }
    }

    if (bestSplit !== -1) {
      const expectedAmount = fromMinorUnits(Math.round(bestPostMed), currency);
      const previousAmount = fromMinorUnits(Math.round(bestPreMed), currency);
      const priceChangedAt = modelingCharges[bestSplit].effectiveIso;
      return {
        amountModel: "stepped",
        expectedAmount,
        previousAmount,
        priceChangedAt,
        effectiveCv: bestPostCv,
        amountScore: Math.exp(-6 * bestPostCv),
        firstChargeRoleOverride,
      };
    }
  }

  // 3. Fixed amount (CV <= 3%)
  if (fullCv <= 0.03) {
    return {
      amountModel: "fixed",
      expectedAmount: fromMinorUnits(Math.round(fullMed), currency),
      effectiveCv: fullCv,
      amountScore: Math.exp(-6 * fullCv),
      firstChargeRoleOverride,
    };
  }

  // 4. FX drift (3% < CV <= 10%, non-round cents)
  if (fullCv <= 0.1) {
    const recent = amounts.slice(-6);
    const est = Math.round(ewma(recent, 0.35));
    const low = Math.min(...recent);
    const high = Math.max(...recent);
    return {
      amountModel: "fx_drift",
      expectedAmount: fromMinorUnits(est, currency),
      amountLow: fromMinorUnits(low, currency),
      amountHigh: fromMinorUnits(high, currency),
      effectiveCv: fullCv,
      amountScore: Math.max(0.6, Math.exp(-4 * fullCv)),
      firstChargeRoleOverride,
    };
  }

  // 5. Variable bill (utilities, telecom, usage SaaS): EWMA + empirical min/max band
  const recent = amounts.slice(-6);
  const est = Math.round(ewma(recent, 0.35));
  const recentMed = median(recent);
  const recentMad = mad(recent, recentMed);
  const low = Math.max(1, Math.round(Math.min(...recent, recentMed - 1.5 * recentMad)));
  const high = Math.round(Math.max(...recent, recentMed + 1.5 * recentMad));

  return {
    amountModel: "variable",
    expectedAmount: fromMinorUnits(est, currency),
    amountLow: fromMinorUnits(low, currency),
    amountHigh: fromMinorUnits(high, currency),
    effectiveCv: fullCv,
    // Decoupled floor so regular variable utilities can still achieve high confidence
    amountScore: Math.max(0.45, Math.exp(-2.5 * fullCv)),
    firstChargeRoleOverride,
  };
}
