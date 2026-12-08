/**
 * Stage 5: Semantic priors, calibrated logistic scoring, and stale-safe lifecycle.
 *
 * - Curated local priors for DE/EU + US expenses & recurring income (zero LLM calls).
 * - Curated n=1 annual prior -> Needs Review only.
 * - Strict retail suppression + P2P/standing-order rent routed to Needs Review.
 * - Orthogonal lifecycle state machine with `stale` freeze when source is unhealthy.
 */

import { daysBetween, parseIsoDate, type CivilDate } from "./calendar";
import type { AmountAnalysis } from "./amount";
import type { CadenceFit } from "./cadence";
import {
  computeLearnedAdjustment,
  type ContractLearningContext,
} from "./learning";
import type { CanonicalTxn } from "./preprocess";
import {
  cadenceNominalDays,
  type ContractCategory,
  type ContractConfidenceTier,
  type ContractDirection,
  type ContractLifecycleState,
  type ContractSourceHealth,
  type DetectionConfig,
} from "./types";

interface SemanticPrior {
  category: ContractCategory;
  /** Semantic strength in [0, 1] */
  priorScore: number;
  isKnownMerchant: boolean;
  isStrongAnnualPrior: boolean;
}

const EXPENSE_RULES: Array<{
  category: ContractCategory;
  pattern: RegExp;
  prior: number;
  annual?: boolean;
}> = [
  {
    category: "subscriptions",
    pattern:
      /\b(?:netflix|spotify|disney\+?|apple\s*one|icloud|youtube\s*premium|amazon\s*prime|prime\s*video|audible|hbo|max|paramount|dazn|wow\s*tv|sky\s*deutschland|rtl\+|crunchyroll|nytimes|spiegel|zeit\s*online|medium|substack|patreon)\b/i,
    prior: 0.92,
  },
  {
    category: "software",
    pattern:
      /\b(?:openai|chatgpt|anthropic|claude|github|vercel|hetzner|cloudflare|aws|amazon\s*web|google\s*cloud|microsoft\s*365|adobe|figma|notion|linear|1password|bitwarden|proton|dropbox|slack|zoom|jetbrains|cursor|replit|supabase|convex|digitalocean|namecheap|godaddy|strato|ionos)\b/i,
    prior: 0.9,
    annual: true,
  },
  {
    category: "telecom",
    pattern:
      /\b(?:telekom|vodafone|o2\s*telefonica|telefonica|congstar|fraenk|alditalk|aldi\s+talk|1&1|drillisch|freenet|pyur|verizon|at&t|t-mobile|comcast|xfinity|spectrum|orange|swisscom)\b/i,
    prior: 0.92,
  },
  {
    category: "utilities",
    pattern:
      /\b(?:vattenfall|e\.on|eon|enbw|stadtwerke|rwe|yello|lichtblick|octopus\s*energy|tibber|gasag|swm|rheinenergie|strom|gasversorgung|wasserwerke|fernwaerme|pg&e|con\s*edison|duke\s*energy|electric|water\s*utility)\b/i,
    prior: 0.92,
  },
  {
    category: "insurance",
    pattern:
      /\b(?:allianz|huk[-\s]?coburg|huk24|axa|ergo|generali|devk|debeka|signal\s*iduna|techniker\s*krankenkasse|aok|barmer|dak|hansemerkur|zurich|check24\s*vers|getsafe|feather|versicherung|haftpflicht|kfz|geico|progressive|state\s*farm|lemonade|insurance)\b/i,
    prior: 0.93,
    annual: true,
  },
  {
    category: "housing",
    pattern:
      /\b(?:miete|kaltmiete|warmmiete|nebenkosten|hausgeld|hausverwaltung|vermieter|wohnungsbau|vonovia|deutsche\s*wohnen|leg\s*wohnen|rent|landlord|apartment|hoa)\b/i,
    prior: 0.9,
  },
  {
    category: "memberships",
    pattern:
      /\b(?:mcfit|fitx|urban\s*sports|john\s*reed|fitness\s*first|equinox|peloton|planet\s*fitness|adac|bahncard|verein|mitgliedsbeitrag|gym|club\s*membership|costco\s*membership)\b/i,
    prior: 0.88,
    annual: true,
  },
  {
    category: "transport",
    pattern:
      /\b(?:deutschlandticket|db\s*vertrieb|bvg|mvg|hvv|kvb|vbb|rmv|s-bahn|leasing|sixt\s*plus|finn\s*auto|miles\s*pass)\b/i,
    prior: 0.88,
  },
  {
    category: "public_fees",
    pattern:
      /\b(?:rundfunk|ard\s*zdf|beitragsservice|gez|kfz-steuer|grundsteuer|finanzamt|stadtkasse|muellabfuhr|abfallwirtschaft)\b/i,
    prior: 0.92,
    annual: true,
  },
  {
    category: "loans",
    pattern:
      /\b(?:darlehen|kreditrate|baufinanzierung|tilgung|hypothek|mortgage|auto\s*loan|student\s*loan|kfw|santander|targobank\s*kredit)\b/i,
    prior: 0.9,
  },
  {
    category: "charity",
    pattern:
      /\b(?:unicef|drk|rotes\s*kreuz|greenpeace|wwf|amnesty|aerzte\s*ohne\s*grenzen|spende|donation|wikipedia|wikimedia)\b/i,
    prior: 0.85,
  },
];

const INCOME_RULES: Array<{
  category: ContractCategory;
  pattern: RegExp;
  prior: number;
}> = [
  {
    category: "salary",
    pattern:
      /\b(?:gehalt|lohn|bezuege|entgelt|salary|payroll|wages|direct\s*deposit|arbeitsentgelt|vergütung|verguetung)\b/i,
    prior: 0.94,
  },
  {
    category: "rental_income",
    pattern: /\b(?:mieteinnahmen|mietzahlung|miete|rent\s*received|tenant|mieter)\b/i,
    prior: 0.88,
  },
  {
    category: "retainer",
    pattern:
      /\b(?:retainer|honorar|beratung|consulting|invoice|rechnung|freelance|monatspauschale|payout|stripe\s*payout)\b/i,
    prior: 0.85,
  },
];

const ANNUAL_KEYWORD_RE =
  /\b(?:annual|yearly|jahresbeitrag|jahresabo|jahresgebuehr|jahrespraemie|domain\s*renewal|mitgliedsbeitrag|bahncard|adac)\b/i;

export function inferSemanticPrior(
  txns: CanonicalTxn[],
  direction: ContractDirection,
): SemanticPrior {
  const sample = txns[txns.length - 1];
  const combined = [
    sample.descriptor.normalizedTokens,
    sample.descriptor.displayName,
    sample.pfcPrimary ?? "",
    sample.pfcDetailed ?? "",
  ].join(" ");

  if (direction === "income") {
    for (const rule of INCOME_RULES) {
      if (rule.pattern.test(combined)) {
        return {
          category: rule.category,
          priorScore: rule.prior,
          isKnownMerchant: true,
          isStrongAnnualPrior: false,
        };
      }
    }
    if (sample.pfcPrimary === "INCOME") {
      return {
        category:
          sample.pfcDetailed === "INCOME_WAGES" ? "salary" : "retainer",
        priorScore: 0.82,
        isKnownMerchant: false,
        isStrongAnnualPrior: false,
      };
    }
    return {
      category: "other",
      priorScore: 0.45,
      isKnownMerchant: false,
      isStrongAnnualPrior: false,
    };
  }

  // Expense semantic rules
  const hasAnnualKeyword = ANNUAL_KEYWORD_RE.test(combined);
  for (const rule of EXPENSE_RULES) {
    if (rule.pattern.test(combined)) {
      return {
        category: rule.category,
        priorScore: rule.prior,
        isKnownMerchant: true,
        isStrongAnnualPrior: Boolean(rule.annual || hasAnnualKeyword),
      };
    }
  }

  // Plaid personal_finance_category fallback
  const pfcD = sample.pfcDetailed ?? "";
  const pfcP = sample.pfcPrimary ?? "";
  if (pfcD.includes("INSURANCE")) {
    return {
      category: "insurance",
      priorScore: 0.88,
      isKnownMerchant: false,
      isStrongAnnualPrior: true,
    };
  }
  if (pfcD.includes("INTERNET") || pfcD.includes("TELEPHONE")) {
    return {
      category: "telecom",
      priorScore: 0.86,
      isKnownMerchant: false,
      isStrongAnnualPrior: false,
    };
  }
  if (pfcD.includes("RENT")) {
    return {
      category: "housing",
      priorScore: 0.88,
      isKnownMerchant: false,
      isStrongAnnualPrior: false,
    };
  }
  if (pfcP === "RENT_AND_UTILITIES") {
    return {
      category: "utilities",
      priorScore: 0.85,
      isKnownMerchant: false,
      isStrongAnnualPrior: false,
    };
  }
  if (pfcP === "LOAN_PAYMENTS") {
    return {
      category: "loans",
      priorScore: 0.85,
      isKnownMerchant: false,
      isStrongAnnualPrior: false,
    };
  }
  if (pfcD.includes("GYMS") || pfcD.includes("FITNESS")) {
    return {
      category: "memberships",
      priorScore: 0.82,
      isKnownMerchant: false,
      isStrongAnnualPrior: hasAnnualKeyword,
    };
  }
  if (pfcP === "ENTERTAINMENT") {
    return {
      category: "subscriptions",
      priorScore: 0.68,
      isKnownMerchant: false,
      isStrongAnnualPrior: hasAnnualKeyword,
    };
  }

  return {
    category: "other",
    priorScore: hasAnnualKeyword ? 0.72 : 0.45,
    isKnownMerchant: false,
    isStrongAnnualPrior: hasAnnualKeyword,
  };
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export interface ScoreResult {
  confidence: number;
  baseConfidence: number;
  learnedAdjustment: number;
  confidenceTier: ContractConfidenceTier;
  confidenceReasons: string[];
  category: ContractCategory;
}

/**
 * Calibrated logistic confidence score & tier assignment.
 */
export function scoreStream(params: {
  txns: CanonicalTxn[];
  matchedCharges: CanonicalTxn[];
  direction: ContractDirection;
  cadenceFit: CadenceFit;
  amount: AmountAnalysis;
  config: DetectionConfig;
  merchantKey?: string;
  learning?: ContractLearningContext;
  asOfMs?: number;
  existingContractId?: string;
}): ScoreResult {
  const { txns, matchedCharges, direction, cadenceFit, amount, config } = params;
  const n = matchedCharges.length;
  const prior = inferSemanticPrior(matchedCharges, direction);
  const reasons: string[] = [];

  // Feature 1: timingScore in [0, 1]
  const sTime = cadenceFit.timingScore;
  if (sTime >= 0.78) reasons.push("stable_cadence");

  // Feature 2: amountScore in [0, 1]
  const sAmt = amount.amountScore;
  if (amount.amountModel === "fixed") reasons.push("exact_amount");
  else if (amount.amountModel === "stepped") reasons.push("price_changed");
  else if (amount.amountModel === "fx_drift") reasons.push("fx_drift");
  else reasons.push("variable_amount");

  // Feature 3: semantic prior in [0, 1]
  const sSem = prior.priorScore;
  if (prior.isKnownMerchant) reasons.push("known_merchant");

  // Feature 4: observation support saturation in [0, 1]
  const satScale = cadenceFit.cadence === "annual" ? 0.8 : 2.2;
  const sCount = 1 - Math.exp(-(n - 1) / satScale);
  if (n === 2) reasons.push("only_2_charges");

  // Feature 5: Poisson null-model bonus in [0, 1]
  const sPoisson = Math.max(0, Math.min(1, (cadenceFit.poissonLlr + 0.2) / 1.4));

  // Feature 6: SEPA mandate bonus
  const hasSepaMandate = matchedCharges.some(
    (t) => Boolean(t.descriptor.sepa.creditorId || t.descriptor.sepa.mandateRef),
  );
  if (hasSepaMandate) reasons.push("sepa_mandate");

  // Negative penalties (strict retail suppression + P2P rent routing)
  let sNeg = 0;
  const isRetail = matchedCharges.some((t) => t.isRetailLike);
  const isP2pRent = matchedCharges.some((t) => t.isP2pRentCandidate);
  const isOpaque = matchedCharges.some((t) => t.descriptor.isOpaqueFacilitator);

  if (isRetail) {
    // Allow strictly fixed + tight-phase exceptions (e.g. fixed gym POS), penalize groceries/coffee heavily
    const strictFixedAndTight =
      amount.effectiveCv < 0.02 && cadenceFit.circularConcentration >= 0.85;
    if (!strictFixedAndTight) {
      sNeg += 0.95;
      reasons.push("retail_penalty");
    }
  }

  // Unscheduled-visit chance baseline penalty (e.g., coffee bought 5x/week)
  if (cadenceFit.slotMatchRatio < 0.55) {
    sNeg += 0.5;
    reasons.push("off_cycle_noise");
  }

  // Opaque facilitator with variable amounts is risky
  if (isOpaque && amount.amountModel === "variable") {
    sNeg += 0.45;
  }

  if (isP2pRent) {
    reasons.push("p2p_rent_candidate");
  }

  // Logistic combination
  const baseLogit =
    -2.9 +
    2.4 * sTime +
    1.35 * sAmt +
    1.25 * sSem +
    1.15 * sCount +
    0.65 * sPoisson +
    (hasSepaMandate ? 0.35 : 0) -
    3.0 * sNeg;

  const baseConfidence = Number(sigmoid(baseLogit).toFixed(4));

  // Helper to evaluate tier honoring locked strict auto-display structural gates
  const minNeeded =
    cadenceFit.cadence === "annual" ? 2 : config.minAutoOccurrences;
  const assignTier = (conf: number): ContractConfidenceTier => {
    if (
      conf >= config.highConfidenceThreshold &&
      n >= minNeeded &&
      !isP2pRent &&
      !reasons.includes("retail_penalty")
    ) {
      return "high";
    }
    if (
      conf >= config.reviewConfidenceThreshold ||
      (isP2pRent &&
        cadenceFit.cadence === "monthly" &&
        n >= 2 &&
        amount.effectiveCv <= 0.03)
    ) {
      return "review";
    }
    return "low";
  };

  const baseTier = assignTier(baseConfidence);

  // Closed-loop learning adjustment (0 when learning context is absent/empty)
  const learned =
    params.learning && params.merchantKey !== undefined
      ? computeLearnedAdjustment({
          learning: params.learning,
          merchantKey: params.merchantKey,
          direction,
          category: prior.category,
          amountModel: amount.amountModel,
          sSem,
          reasons,
          existingContractId: params.existingContractId,
          asOfMs: params.asOfMs ?? 0,
        })
      : { delta: 0, deltaUser: 0, deltaGlobal: 0, reasons: [] };

  const confidence =
    learned.delta === 0
      ? baseConfidence
      : Number(sigmoid(baseLogit + learned.delta).toFixed(4));

  let confidenceTier = assignTier(confidence);
  // Review floor: learning can demote high -> review, never silently hide a stream
  if (baseTier !== "low" && confidenceTier === "low") {
    confidenceTier = "review";
  }

  for (const r of learned.reasons) {
    reasons.push(r);
  }

  // Keep unique reasons
  return {
    confidence,
    baseConfidence,
    learnedAdjustment: learned.delta,
    confidenceTier,
    confidenceReasons: [...new Set(reasons)],
    category: learned.learnedCategory ?? prior.category,
  };
}

/**
 * Evaluate a single-occurrence (n=1) transaction as a cold-start annual candidate.
 * Only surfaces in `review` when backed by a strong local annual prior (never auto-active).
 */
export function evaluateSingleAnnualCandidate(
  txn: CanonicalTxn,
): ScoreResult | null {
  if (txn.direction !== "expense") return null;
  if (txn.isRetailLike || txn.isP2pRentCandidate) return null;
  // Require meaningful annual amount (>= 15 major units) to avoid tiny one-off purchases
  if (txn.amountMajor < 15) return null;

  const prior = inferSemanticPrior([txn], "expense");
  if (!prior.isStrongAnnualPrior || prior.priorScore < 0.72) {
    return null;
  }

  return {
    confidence: 0.52,
    baseConfidence: 0.52,
    learnedAdjustment: 0,
    confidenceTier: "review",
    confidenceReasons: ["possible_annual", "single_charge", ...(prior.isKnownMerchant ? ["known_merchant"] : [])],
    category: prior.category,
  };
}

/**
 * Orthogonal lifecycle state machine with EU/Plaid `stale` freeze.
 * Never downgrades a contract to `overdue` or `ended` while its source item is
 * unhealthy (`error` / `pending_reauth` / `needs_reauth`) or unsynced past `nextExpectedDate`.
 */
export function inferLifecycleState(params: {
  cadenceFit: CadenceFit;
  lastChargeDate: CivilDate;
  asOfDate: CivilDate;
  asOfMs: number;
  occurrenceCount: number;
  confidenceTier: ContractConfidenceTier;
  sourceConnectionIds: string[];
  sourceHealthById: Map<string, ContractSourceHealth>;
}): ContractLifecycleState {
  const {
    cadenceFit,
    lastChargeDate,
    asOfDate,
    occurrenceCount,
    confidenceTier,
    sourceConnectionIds,
    sourceHealthById,
  } = params;

  const nominal = cadenceNominalDays(cadenceFit.cadence);
  const daysSinceLast = daysBetween(lastChargeDate, asOfDate);
  const grace = Math.max(cadenceFit.toleranceDays, 4);

  // Check source health: if any backing connection is unhealthy or last synced before nextExpectedDate -> stale
  const nextExpected = parseIsoDate(cadenceFit.nextExpectedDate);
  for (const connId of sourceConnectionIds) {
    const health = sourceHealthById.get(connId);
    if (!health) continue;
    if (
      health.status === "error" ||
      health.status === "pending_reauth" ||
      health.status === "needs_reauth" ||
      health.status === "disconnected"
    ) {
      return "stale";
    }
    if (health.lastSyncedAt && nextExpected) {
      const syncedIso = new Date(health.lastSyncedAt).toISOString().slice(0, 10);
      const syncedDate = parseIsoDate(syncedIso);
      if (
        syncedDate &&
        daysBetween(nextExpected, asOfDate) > grace &&
        daysBetween(syncedDate, nextExpected) > 0
      ) {
        return "stale";
      }
    }
  }

  if (confidenceTier === "review" && occurrenceCount < 3) {
    return "candidate";
  }

  // Annual ended threshold: 1.25 * P + 30d; others: 2 * P + grace
  const endedThreshold =
    cadenceFit.cadence === "annual"
      ? nominal * 1.25 + 30
      : nominal * 2 + grace;
  const overdueThreshold = nominal + grace;

  if (daysSinceLast > endedThreshold) return "ended";
  if (daysSinceLast > overdueThreshold) return "overdue";
  return "active";
}
