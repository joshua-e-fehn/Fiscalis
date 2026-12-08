/**
 * Closed-loop learning engine for Fiscalis contract recognition (ENG-388 / ENG-389).
 *
 * Pure & deterministic: never reads Date.now() or Convex DB. All time decay is
 * computed strictly from `asOfIso`.
 *
 * Best-of-3 Hybrid design (GPT-6.2 Astra Ultra + Claude Fable 5.2 + Gemini 4 Neon):
 * - Event-sourced from `contractFeedback` (latest effective verdict per contractId
 *   wins -> exact undo/restore and exact GDPR erasure).
 * - Learn-from-surprise Empirical Bayes log-odds residual centered on the engine's
 *   own `baseConfidence` (prevents confirmation-bias ratchets).
 * - Tier 1 (Per-user): H=180d, m=6, gate N >= 3 excluding current contract,
 *   clamped [-0.45, +0.45].
 * - Tier 2 (Global `merchantPriors`): 1 vote per (userId, globalKey, direction),
 *   k-anonymity K >= 5 distinct users, H=365d, m=20, clamped [-0.80, +0.59],
 *   positive cap Δmax = max(0, 1.25 * (0.92 - sSem)) (zero double-counting on
 *   curated merchants).
 */

import { redactMerchantLabel } from "./merchantEnrichment";
import type {
  ContractAmountModel,
  ContractCadence,
  ContractCategory,
  ContractDirection,
} from "./types";

export const LEARNING_CONSTANTS = {
  USER_HALF_LIFE_DAYS: 180,
  USER_PRIOR_STRENGTH: 6,
  USER_MIN_WEIGHT: 3,
  USER_MAX_ABS_DELTA: 0.45,

  GLOBAL_HALF_LIFE_DAYS: 365,
  GLOBAL_PRIOR_STRENGTH: 20,
  GLOBAL_K_MIN: 5,
  GLOBAL_CONSENSUS_PLURALITY: 0.7,
  GLOBAL_MIN_DELTA: -0.8,
  GLOBAL_MAX_DELTA: 0.59,

  COMBINED_MIN_DELTA: -1.2,
  REASON_THRESHOLD: 0.12,
} as const;

export type ContractFeedbackOutcome =
  | "confirm"
  | "dismiss"
  | "restore"
  | "merge"
  | "split"
  | "override"
  | "cancel";

export interface FeedbackEvent {
  userId?: string;
  contractId: string;
  outcome: ContractFeedbackOutcome;
  merchantKey?: string;
  globalKey?: string;
  direction?: ContractDirection;
  category?: ContractCategory;
  amountModel?: ContractAmountModel;
  confidence: number;
  baseConfidence?: number;
  overrideCategory?: ContractCategory;
  overrideCadence?: ContractCadence;
  createdAt: number;
}

export interface GlobalMerchantPrior {
  globalKey: string;
  direction: ContractDirection;
  distinctUsers: number;
  n: number;
  confirm: number;
  expected: number;
  consensusCategory?: ContractCategory;
  consensusCadence?: ContractCadence;
  computedAt: number;
}

export interface ContractLearningContext {
  userFeedback: readonly FeedbackEvent[];
  globalPriors: readonly GlobalMerchantPrior[];
}

export interface LearnedAdjustmentResult {
  delta: number;
  deltaUser: number;
  deltaGlobal: number;
  learnedCategory?: ContractCategory;
  reasons: string[];
}

const MS_PER_DAY = 86_400_000;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function logit(p: number): number {
  const safe = clamp(p, 1e-4, 1 - 1e-4);
  return Math.log(safe / (1 - safe));
}

function decayWeight(ageMs: number, halfLifeDays: number): number {
  if (ageMs <= 0) return 1;
  const ageDays = ageMs / MS_PER_DAY;
  return Math.pow(2, -ageDays / halfLifeDays);
}

export function stripMerchantSuffix(merchantKey: string): string {
  return merchantKey.split("#")[0].trim();
}

/**
 * Zero-PII eligibility gate for global merchant priors and third-party LLM enrichment.
 *
 * Returns a sanitized base key ONLY when safe for shared/external use, or `null`
 * for P2P transfers (e.g. landlord names), income, manual entries, split keys,
 * opaque facilitators, or keys containing emails/IBANs/4+ digit references.
 */
export function globalKeyFor(params: {
  merchantKey: string;
  source?: "detected" | "manual";
  direction?: ContractDirection;
  reasons?: readonly string[];
  allowIncome?: boolean;
}): string | null {
  if (params.source === "manual") return null;
  if (!params.allowIncome && params.direction === "income") return null;
  if (params.reasons?.includes("p2p_rent_candidate")) return null;
  if (params.merchantKey.includes("#split:")) return null;

  const base = stripMerchantSuffix(params.merchantKey);
  if (base.length < 3 || base.length > 64) return null;
  if (base.startsWith("manual:") || base.startsWith("fac:")) return null;

  const validPrefix =
    base.startsWith("plaid:") ||
    base.startsWith("cp:") ||
    base.startsWith("sepa:") ||
    base.startsWith("tok:");
  if (!validPrefix) return null;

  const payload = base.slice(base.indexOf(":") + 1);
  if (payload.length < 2) return null;

  // Structured institutional/provider IDs (plaid:, cp:, sepa:) contain digits by design;
  // validate strict token characters and run PII scrubber on free-text tok: keys.
  if (base.startsWith("tok:")) {
    if (redactMerchantLabel(payload) !== payload.replace(/\s+/g, " ").trim()) {
      return null;
    }
  } else if (!/^[A-Za-z0-9._-]{2,56}$/.test(payload)) {
    return null;
  }

  return base;
}

/**
 * Learn-from-surprise Empirical Bayes log-odds shift.
 * Returns 0 when observed outcomes match the engine's own expected base confidence.
 */
export function evidenceShift(
  n: number,
  confirm: number,
  expected: number,
  priorStrength: number,
): number {
  if (n <= 0 || priorStrength <= 0) return 0;
  const rho = clamp(expected / n, 0.05, 0.95);
  const posterior = (confirm + priorStrength * rho) / (n + priorStrength);
  return logit(posterior) - logit(rho);
}

interface EffectiveContractDecision {
  contractId: string;
  merchantKey?: string;
  direction?: ContractDirection;
  category?: ContractCategory;
  amountClass: "stable" | "variable";
  verdict: "confirm" | "dismiss" | null;
  baseConfidence: number;
  decidedAt: number;
  overrideCategory?: ContractCategory;
}

function reducePerContract(
  events: readonly FeedbackEvent[],
): Map<string, EffectiveContractDecision> {
  const sorted = [...events].sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    if (a.contractId !== b.contractId) {
      return a.contractId < b.contractId ? -1 : 1;
    }
    return a.outcome < b.outcome ? -1 : a.outcome > b.outcome ? 1 : 0;
  });

  const byContract = new Map<string, EffectiveContractDecision>();
  for (const ev of sorted) {
    const prev = byContract.get(ev.contractId);
    const amountClass: "stable" | "variable" =
      ev.amountModel === "variable" ? "variable" : (prev?.amountClass ?? "stable");
    const isVerdictEvent =
      ev.outcome === "confirm" || ev.outcome === "dismiss";
    const baseConfidence = clamp(
      !isVerdictEvent && prev
        ? prev.baseConfidence
        : (ev.baseConfidence ?? ev.confidence),
      0.01,
      0.99,
    );
    const merchantKey = ev.merchantKey
      ? stripMerchantSuffix(ev.merchantKey)
      : prev?.merchantKey;
    const direction = ev.direction ?? prev?.direction;
    const category = ev.category ?? prev?.category;

    let verdict = prev?.verdict ?? null;
    let decidedAt = prev?.decidedAt ?? ev.createdAt;
    let overrideCategory = prev?.overrideCategory;

    switch (ev.outcome) {
      case "confirm":
        verdict = "confirm";
        decidedAt = ev.createdAt;
        break;
      case "dismiss":
        verdict = "dismiss";
        decidedAt = ev.createdAt;
        break;
      case "restore":
        // Retract prior dismissal cleanly back to neutral (no synthetic positive)
        if (verdict === "dismiss") {
          verdict = null;
        }
        break;
      case "override":
        if (ev.overrideCategory) {
          overrideCategory = ev.overrideCategory;
        }
        break;
      case "merge":
      case "split":
      case "cancel":
        // Grouping / lifecycle events do not manufacture recurrence votes
        break;
    }

    byContract.set(ev.contractId, {
      contractId: ev.contractId,
      merchantKey,
      direction,
      category,
      amountClass,
      verdict,
      baseConfidence,
      decidedAt,
      overrideCategory,
    });
  }
  return byContract;
}

/**
 * Aggregate anonymized global merchant priors from surviving `contractFeedback` rows.
 *
 * Guarantees:
 * - Strictly 1 active vote per (userId, globalKey, direction) (Sybil-resistant).
 * - Enforces k-anonymity gate (`distinctUsers >= 5`); sub-threshold keys are omitted.
 * - Re-computes from scratch so GDPR deletion and `restore` are exact.
 */
export function aggregateGlobalMerchantPriors(
  events: readonly FeedbackEvent[],
  asOfMs: number,
): GlobalMerchantPrior[] {
  // Group ALL events per userId before checking globalKey so retractions (`restore`)
  // without a globalKey still cancel an earlier dismissal on the same contractId.
  const byUser = new Map<string, FeedbackEvent[]>();
  for (const ev of events) {
    if (!ev.userId) continue;
    const list = byUser.get(ev.userId) ?? [];
    list.push(ev);
    byUser.set(ev.userId, list);
  }

  interface BucketAcc {
    globalKey: string;
    direction: ContractDirection;
    userVotes: Map<
      string,
      {
        verdict: "confirm" | "dismiss";
        baseConfidence: number;
        decidedAt: number;
      }
    >;
    categoryVotes: Map<string, ContractCategory>;
    cadenceVotes: Map<string, ContractCadence>;
  }

  const buckets = new Map<string, BucketAcc>();

  for (const [userId, userEvents] of byUser.entries()) {
    const reduced = reducePerContract(userEvents);

    // Map each contractId back to its globalKey & latest overrideCadence
    const metaByContract = new Map<
      string,
      {
        globalKey: string;
        direction: ContractDirection;
        overrideCadence?: ContractCadence;
      }
    >();
    for (const ev of userEvents) {
      if (!ev.globalKey) continue;
      const prev = metaByContract.get(ev.contractId);
      metaByContract.set(ev.contractId, {
        globalKey: ev.globalKey,
        direction: ev.direction ?? prev?.direction ?? "expense",
        overrideCadence: ev.overrideCadence ?? prev?.overrideCadence,
      });
    }

    for (const [contractId, decision] of reduced.entries()) {
      const meta = metaByContract.get(contractId);
      if (!meta) continue;
      const key = `${meta.globalKey}|${meta.direction}`;
      let acc = buckets.get(key);
      if (!acc) {
        acc = {
          globalKey: meta.globalKey,
          direction: meta.direction,
          userVotes: new Map(),
          categoryVotes: new Map(),
          cadenceVotes: new Map(),
        };
        buckets.set(key, acc);
      }

      if (decision.verdict) {
        const existingVote = acc.userVotes.get(userId);
        if (!existingVote || decision.decidedAt >= existingVote.decidedAt) {
          acc.userVotes.set(userId, {
            verdict: decision.verdict,
            baseConfidence: decision.baseConfidence,
            decidedAt: decision.decidedAt,
          });
        }
      }

      if (decision.overrideCategory) {
        acc.categoryVotes.set(userId, decision.overrideCategory);
      }
      if (meta.overrideCadence) {
        acc.cadenceVotes.set(userId, meta.overrideCadence);
      }
    }
  }

  const out: GlobalMerchantPrior[] = [];
  for (const acc of buckets.values()) {
    const distinctUsers = acc.userVotes.size;
    if (distinctUsers < LEARNING_CONSTANTS.GLOBAL_K_MIN) continue;

    let n = 0;
    let confirm = 0;
    let expected = 0;
    for (const vote of acc.userVotes.values()) {
      const w = decayWeight(
        Math.max(0, asOfMs - vote.decidedAt),
        LEARNING_CONSTANTS.GLOBAL_HALF_LIFE_DAYS,
      );
      n += w;
      if (vote.verdict === "confirm") confirm += w;
      expected += w * vote.baseConfidence;
    }

    const consensusCategory = computeConsensus(
      acc.categoryVotes,
      LEARNING_CONSTANTS.GLOBAL_K_MIN,
      LEARNING_CONSTANTS.GLOBAL_CONSENSUS_PLURALITY,
    );
    const consensusCadence = computeConsensus(
      acc.cadenceVotes,
      LEARNING_CONSTANTS.GLOBAL_K_MIN,
      LEARNING_CONSTANTS.GLOBAL_CONSENSUS_PLURALITY,
    );

    out.push({
      globalKey: acc.globalKey,
      direction: acc.direction,
      distinctUsers,
      n: Number(n.toFixed(4)),
      confirm: Number(confirm.toFixed(4)),
      expected: Number(expected.toFixed(4)),
      ...(consensusCategory ? { consensusCategory } : {}),
      ...(consensusCadence ? { consensusCadence } : {}),
      computedAt: asOfMs,
    });
  }

  out.sort((a, b) =>
    a.globalKey === b.globalKey
      ? a.direction.localeCompare(b.direction)
      : a.globalKey.localeCompare(b.globalKey),
  );
  return out;
}

function computeConsensus<T extends string>(
  votesByUser: Map<string, T>,
  minUsers: number,
  plurality: number,
): T | undefined {
  if (votesByUser.size < minUsers) return undefined;
  const counts = new Map<T, number>();
  for (const v of votesByUser.values()) {
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  let bestVal: T | undefined;
  let bestCount = 0;
  for (const [val, cnt] of counts.entries()) {
    if (cnt > bestCount) {
      bestVal = val;
      bestCount = cnt;
    }
  }
  if (bestVal && bestCount / votesByUser.size >= plurality) {
    return bestVal;
  }
  return undefined;
}

/**
 * Compute the bounded log-odds adjustment Δ for a candidate stream from
 * Tier 1 (user feedback) and Tier 2 (global anonymized merchant priors).
 */
export function computeLearnedAdjustment(params: {
  learning?: ContractLearningContext;
  merchantKey: string;
  direction: ContractDirection;
  category: ContractCategory;
  amountModel: ContractAmountModel;
  sSem: number;
  reasons: readonly string[];
  existingContractId?: string;
  asOfMs: number;
}): LearnedAdjustmentResult {
  const { learning } = params;
  if (
    !learning ||
    (learning.userFeedback.length === 0 && learning.globalPriors.length === 0)
  ) {
    return { delta: 0, deltaUser: 0, deltaGlobal: 0, reasons: [] };
  }

  const baseKey = stripMerchantSuffix(params.merchantKey);
  const amountClass: "stable" | "variable" =
    params.amountModel === "variable" ? "variable" : "stable";

  // ── Tier 1: Per-user feedback (excluding current contract lineage) ──
  const reducedUser = reducePerContract(learning.userFeedback);
  let mN = 0;
  let mC = 0;
  let mE = 0;
  let aN = 0;
  let aC = 0;
  let aE = 0;
  let userOverrideCategory: ContractCategory | undefined;

  for (const dec of reducedUser.values()) {
    if (params.existingContractId && dec.contractId === params.existingContractId) {
      continue;
    }
    if (
      dec.merchantKey === baseKey &&
      dec.direction === params.direction &&
      dec.overrideCategory
    ) {
      userOverrideCategory = dec.overrideCategory;
    }
    if (!dec.verdict) continue;
    const w = decayWeight(
      Math.max(0, params.asOfMs - dec.decidedAt),
      LEARNING_CONSTANTS.USER_HALF_LIFE_DAYS,
    );
    const y = dec.verdict === "confirm" ? 1 : 0;

    if (dec.merchantKey === baseKey && dec.direction === params.direction) {
      mN += w;
      mC += w * y;
      mE += w * dec.baseConfidence;
    }
    if (
      dec.direction === params.direction &&
      dec.category === params.category &&
      dec.amountClass === amountClass
    ) {
      aN += w;
      aC += w * y;
      aE += w * dec.baseConfidence;
    }
  }

  let deltaUser = 0;
  if (mN >= LEARNING_CONSTANTS.USER_MIN_WEIGHT) {
    deltaUser = evidenceShift(
      mN,
      mC,
      mE,
      LEARNING_CONSTANTS.USER_PRIOR_STRENGTH,
    );
  } else if (aN >= LEARNING_CONSTANTS.USER_MIN_WEIGHT) {
    deltaUser = evidenceShift(
      aN,
      aC,
      aE,
      LEARNING_CONSTANTS.USER_PRIOR_STRENGTH,
    );
  }
  deltaUser = clamp(
    deltaUser,
    -LEARNING_CONSTANTS.USER_MAX_ABS_DELTA,
    LEARNING_CONSTANTS.USER_MAX_ABS_DELTA,
  );

  // ── Tier 2: Global anonymized merchant priors (k >= 5) ──
  let deltaGlobal = 0;
  let globalCategory: ContractCategory | undefined;
  const gKey = globalKeyFor({
    merchantKey: params.merchantKey,
    source: "detected",
    direction: params.direction,
    reasons: params.reasons,
  });
  if (gKey) {
    const prior = learning.globalPriors.find(
      (p) => p.globalKey === gKey && p.direction === params.direction,
    );
    if (prior && prior.distinctUsers >= LEARNING_CONSTANTS.GLOBAL_K_MIN) {
      const rawShift = evidenceShift(
        prior.n,
        prior.confirm,
        prior.expected,
        LEARNING_CONSTANTS.GLOBAL_PRIOR_STRENGTH,
      );
      deltaGlobal = clamp(
        rawShift,
        LEARNING_CONSTANTS.GLOBAL_MIN_DELTA,
        LEARNING_CONSTANTS.GLOBAL_MAX_DELTA,
      );
      if (prior.consensusCategory && params.category === "other") {
        globalCategory = prior.consensusCategory;
      }
    }
  }

  // Positive ceiling prevents double-counting curated merchants (sSem >= 0.92 => Δmax = 0)
  const deltaMax = Math.max(0, 1.25 * (0.92 - params.sSem));
  const delta = clamp(
    deltaUser + deltaGlobal,
    LEARNING_CONSTANTS.COMBINED_MIN_DELTA,
    deltaMax,
  );

  const reasons: string[] = [];
  if (deltaUser >= LEARNING_CONSTANTS.REASON_THRESHOLD) {
    reasons.push("learned_user_boost");
  } else if (deltaUser <= -LEARNING_CONSTANTS.REASON_THRESHOLD) {
    reasons.push("learned_user_penalty");
  }
  if (deltaGlobal >= LEARNING_CONSTANTS.REASON_THRESHOLD) {
    reasons.push("learned_community_boost");
  } else if (deltaGlobal <= -LEARNING_CONSTANTS.REASON_THRESHOLD) {
    reasons.push("learned_community_penalty");
  }

  return {
    delta: Number(delta.toFixed(4)),
    deltaUser: Number(deltaUser.toFixed(4)),
    deltaGlobal: Number(deltaGlobal.toFixed(4)),
    learnedCategory: userOverrideCategory ?? globalCategory,
    reasons,
  };
}
