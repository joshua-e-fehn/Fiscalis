/**
 * Pure entry point for Fiscalis local/statistical contract recognition.
 *
 * Deterministic: never reads `Date.now()`; accepts an explicit `asOfIso` date.
 * Reconciles detected streams against existing contracts via transaction-ID
 * Jaccard overlap (≥ 0.5) so price hikes and descriptor drift never orphan
 * user confirmations, dismissals, or edited contract terms.
 */

import { analyzeAmounts } from "./amount";
import { detectCadence } from "./cadence";
import {
  addMonthsClamped,
  formatIsoDate,
  holidayRegionForCurrency,
  parseIsoDate,
  rollToBusinessDay,
} from "./calendar";
import { preprocessTransactions, type CanonicalTxn } from "./preprocess";
import type { ContractLearningContext } from "./learning";
import {
  evaluateSingleAnnualCandidate,
  inferLifecycleState,
  scoreStream,
} from "./scoring";
import { extractCandidateStreams } from "./subcluster";
import {
  cadenceMonthlyMultiplier,
  DEFAULT_DETECTION_CONFIG,
  type ContractSourceHealth,
  type ContractInputTransaction,
  type DetectedContract,
  type DetectedContractTxn,
  type DetectionConfig,
  type DetectionResult,
  type ExistingContractSnapshot,
  type UserContractRule,
} from "./types";

export * from "./types";
export * from "./suggestions";
export * from "./events";
export * from "./merchantEnrichment";
export * from "./learning";
export {
  bankHolidaysForYear,
  easterSunday,
  holidayRegionForCurrency,
  isBankHoliday,
  rollToBusinessDay,
  businessDayDistance,
  type HolidayRegion,
} from "./calendar";
export { normalizeDescriptor, extractSepaIdentifiers, cleanDescriptorText } from "./normalize";
export { detectCadence } from "./cadence";
export { preprocessTransactions } from "./preprocess";

function txnJaccard(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const k of setA) {
    if (setB.has(k)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

/**
 * Run the full 6-stage local/statistical contract recognition pipeline.
 */
export function detectContracts(params: {
  transactions: ContractInputTransaction[];
  sourceHealth?: ContractSourceHealth[];
  existingContracts?: ExistingContractSnapshot[];
  rules?: UserContractRule[];
  /** Explicit reference date (YYYY-MM-DD) for deterministic lifecycle evaluation */
  asOfIso: string;
  config?: Partial<DetectionConfig>;
  /** Optional closed-loop learning snapshot (Tier 1 user feedback + Tier 2 global priors) */
  learning?: ContractLearningContext;
}): DetectionResult {
  const config: DetectionConfig = {
    ...DEFAULT_DETECTION_CONFIG,
    ...params.config,
  };
  const asOfDate = parseIsoDate(params.asOfIso);
  if (!asOfDate) {
    throw new Error(`Invalid asOfIso date: ${params.asOfIso}`);
  }
  const asOfMs = Date.parse(`${params.asOfIso}T23:59:59Z`);

  const rules = params.rules ?? [];
  const mergeGroups = rules
    .filter((r) => r.kind === "merge" && r.merchantKeys.length >= 2)
    .map((r) => r.merchantKeys);
  const dismissedKeys = new Set<string>(
    rules
      .filter((r) => r.kind === "dismiss")
      .flatMap((r) => r.merchantKeys),
  );
  // Reserve transactions explicitly pinned by a split rule so other candidate streams cannot steal them
  const pinnedSplitTxnKeys = new Set<string>(
    rules
      .filter((r) => r.kind === "split" && r.pinnedTxnKeys?.length)
      .flatMap((r) => r.pinnedTxnKeys ?? []),
  );

  const sourceHealthById = new Map<string, ContractSourceHealth>();
  for (const h of params.sourceHealth ?? []) {
    sourceHealthById.set(h.sourceConnectionId, h);
  }

  // Stage 0 & 1: Preprocess, dedup, filter, normalize & fuzzy-merge
  const eligibleTxns =
    pinnedSplitTxnKeys.size > 0
      ? params.transactions.filter((t) => !pinnedSplitTxnKeys.has(t.txnKey))
      : params.transactions;
  const canonical = preprocessTransactions(eligibleTxns, mergeGroups);

  // Group by (canonicalMerchantKey, direction, currency)
  const groups = new Map<string, CanonicalTxn[]>();
  for (const txn of canonical) {
    const key = `${txn.canonicalMerchantKey}|${txn.direction}|${txn.currency}`;
    const list = groups.get(key) ?? [];
    list.push(txn);
    groups.set(key, list);
  }

  const rawDetected: DetectedContract[] = [];

  for (const groupTxns of groups.values()) {
    // Stage 2: Sub-cluster multi-contract merchants (SEPA MREF + periodicity-first + temporal-overlap)
    const streams = extractCandidateStreams(groupTxns);

    for (const stream of streams) {
      const charges = stream.txns.filter((t) => t.role === "charge");
      if (charges.length === 0) continue;

      const sample = charges[charges.length - 1];
      const direction = sample.direction;
      const currency = sample.currency;
      const merchantKey = stream.subKeySuffix
        ? `${sample.canonicalMerchantKey}#${stream.subKeySuffix}`
        : sample.canonicalMerchantKey;

      // Single-occurrence annual candidate check (locked Q3: curated local prior -> Review only)
      if (charges.length === 1) {
        const singleScore = evaluateSingleAnnualCandidate(charges[0]);
        if (!singleScore) continue;
        const charge = charges[0];
        const nextAnnual = formatIsoDate(
          rollToBusinessDay(addMonthsClamped(charge.effectiveDate, 12)),
        );
        const monthlyEq = Number((charge.amountMajor / 12).toFixed(2));
        rawDetected.push({
          direction,
          merchantKey,
          displayName: charge.descriptor.displayName,
          category: singleScore.category,
          cadence: "annual",
          anchorDay: charge.effectiveDate.day,
          amountModel: "fixed",
          expectedAmount: charge.amountMajor,
          currency,
          monthlyEquivalent: monthlyEq,
          annualEquivalent: charge.amountMajor,
          firstChargeDate: charge.effectiveIso,
          lastChargeDate: charge.effectiveIso,
          nextExpectedDate: nextAnnual,
          occurrenceCount: 1,
          lifecycleState: "candidate",
          confidence: singleScore.confidence,
          confidenceTier: "review",
          confidenceReasons: singleScore.confidenceReasons,
          sourceConnectionIds: [charge.sourceConnectionId],
          transactions: [
            {
              txnKey: charge.txnKey,
              date: charge.effectiveIso,
              amount: charge.amountMajor,
              role: "charge",
            },
          ],
        });
        continue;
      }

      // Stage 3: Best-of-3 hybrid cadence detection (with EU/UK/US bank holidays)
      const holidayRegion = holidayRegionForCurrency(currency);
      const cadenceFit = detectCadence(
        charges.map((c) => c.effectiveDate),
        holidayRegion,
      );
      if (!cadenceFit) continue;

      const matchedCharges = cadenceFit.matchedIndices.map((idx) => charges[idx]);
      if (matchedCharges.length < 2) continue;

      // Stage 4: Decoupled amount & step-change modeling
      const amount = analyzeAmounts(matchedCharges, currency);

      // Identify existing contract (if any) so Tier 1 learning excludes self-voting
      const streamKeys = matchedCharges.map((c) => c.txnKey);
      const matchedExistingForSelfExclusion = (params.existingContracts ?? []).find(
        (ex) =>
          ex.direction === direction &&
          (txnJaccard(streamKeys, ex.txnKeys) >= 0.5 ||
            (ex.merchantKey === merchantKey && ex.cadence === cadenceFit.cadence)),
      );

      // Stage 5: Calibrated scoring & tiering (with optional closed-loop learning)
      const score = scoreStream({
        txns: stream.txns,
        matchedCharges,
        direction,
        cadenceFit,
        amount,
        config,
        merchantKey,
        learning: params.learning,
        asOfMs,
        existingContractId: matchedExistingForSelfExclusion?.id,
      });

      if (score.confidenceTier === "low") continue;

      const sourceConnectionIds = [
        ...new Set(matchedCharges.map((t) => t.sourceConnectionId)),
      ];
      const lastCharge = matchedCharges[matchedCharges.length - 1];
      const firstCharge = matchedCharges[0];

      const lifecycleState = inferLifecycleState({
        cadenceFit,
        lastChargeDate: lastCharge.effectiveDate,
        asOfDate,
        asOfMs,
        occurrenceCount: matchedCharges.length,
        confidenceTier: score.confidenceTier,
        sourceConnectionIds,
        sourceHealthById,
      });

      const monthlyEq = Number(
        (amount.expectedAmount * cadenceMonthlyMultiplier(cadenceFit.cadence)).toFixed(2),
      );
      const annualEq = Number((monthlyEq * 12).toFixed(2));

      // Build transaction evidence list (matched charges + retries/refunds from the stream)
      const matchedSet = new Set(matchedCharges.map((c) => c.txnKey));
      const txnsOut: DetectedContractTxn[] = [];
      for (let i = 0; i < matchedCharges.length; i++) {
        const c = matchedCharges[i];
        txnsOut.push({
          txnKey: c.txnKey,
          date: c.effectiveIso,
          amount: c.amountMajor,
          role: i === 0 && amount.firstChargeRoleOverride ? amount.firstChargeRoleOverride : "charge",
        });
      }
      for (const extra of stream.txns) {
        if (!matchedSet.has(extra.txnKey) && (extra.role === "retry" || extra.role === "refund")) {
          txnsOut.push({
            txnKey: extra.txnKey,
            date: extra.effectiveIso,
            amount: extra.amountMajor,
            role: extra.role,
          });
        }
      }
      txnsOut.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

      rawDetected.push({
        direction,
        merchantKey,
        displayName: lastCharge.descriptor.displayName,
        category: score.category,
        cadence: cadenceFit.cadence,
        anchorDay: cadenceFit.anchorDay,
        amountModel: amount.amountModel,
        expectedAmount: amount.expectedAmount,
        amountLow: amount.amountLow,
        amountHigh: amount.amountHigh,
        previousAmount: amount.previousAmount,
        priceChangedAt: amount.priceChangedAt,
        currency,
        monthlyEquivalent: monthlyEq,
        annualEquivalent: annualEq,
        firstChargeDate: firstCharge.effectiveIso,
        lastChargeDate: lastCharge.effectiveIso,
        nextExpectedDate: cadenceFit.nextExpectedDate,
        occurrenceCount: matchedCharges.length,
        lifecycleState,
        confidence: score.confidence,
        baseConfidence: score.baseConfidence,
        learnedAdjustment: score.learnedAdjustment,
        confidenceTier: score.confidenceTier,
        confidenceReasons: score.confidenceReasons,
        sourceConnectionIds,
        transactions: txnsOut,
      });
    }
  }

  // Stage 6: Reconcile against existing contracts (Jaccard ≥ 0.5, fallback merchantKey+direction+cadence)
  const existing = params.existingContracts ?? [];
  const claimedExisting = new Set<string>();

  for (const det of rawDetected) {
    const detKeys = det.transactions.map((t) => t.txnKey);
    let bestExisting: ExistingContractSnapshot | undefined;
    let bestOverlap = 0;

    for (const ex of existing) {
      if (claimedExisting.has(ex.id)) continue;
      if (ex.direction !== det.direction) continue;
      const jac = txnJaccard(detKeys, ex.txnKeys);
      if (jac >= 0.5 && jac > bestOverlap) {
        bestOverlap = jac;
        bestExisting = ex;
      }
    }

    if (!bestExisting) {
      bestExisting = existing.find(
        (ex) =>
          !claimedExisting.has(ex.id) &&
          ex.direction === det.direction &&
          ex.merchantKey === det.merchantKey &&
          ex.cadence === det.cadence,
      );
    }

    if (bestExisting) {
      claimedExisting.add(bestExisting.id);
      det.existingId = bestExisting.id;
    }
  }

  // Filter out newly discovered series matching a dismiss rule (keep already-persisted dismissed rows so user can restore)
  const finalContracts = rawDetected.filter((c) => {
    if (c.existingId) return true;
    const baseKey = c.merchantKey.split("#")[0];
    return !dismissedKeys.has(c.merchantKey) && !dismissedKeys.has(baseKey);
  });

  // Sort deterministically: highest monthly equivalent first, then merchantKey
  finalContracts.sort((a, b) => {
    if (b.monthlyEquivalent !== a.monthlyEquivalent) {
      return b.monthlyEquivalent - a.monthlyEquivalent;
    }
    return a.merchantKey < b.merchantKey ? -1 : 1;
  });

  const unmatchedExistingIds = existing
    .filter(
      (ex) =>
        !claimedExisting.has(ex.id) &&
        ex.source === "detected" &&
        ex.userStatus === "unreviewed",
    )
    .map((ex) => ex.id);

  return {
    contracts: finalContracts,
    unmatchedExistingIds,
  };
}
