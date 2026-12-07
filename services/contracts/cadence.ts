/**
 * Best-of-3 Hybrid Cadence Detector:
 *  - Civil-calendar bounded DP slot matching with Huber loss (Astra)
 *  - Periodic mixture vs. memoryless Poisson (Exp) log-likelihood ratio (Fable 5.2)
 *  - Circular day-of-month concentration R̄ & weekday stability (Neon 4)
 *  - Unscheduled-visit chance baseline (Astra)
 */

import {
  addDays,
  addMonthsClamped,
  businessDayDistance,
  dayOfMonthCircularConcentration,
  dayOfWeek,
  daysBetween,
  formatIsoDate,
  rollToBusinessDay,
  type CivilDate,
  type HolidayRegion,
} from "./calendar";
import {
  cadenceNominalDays,
  type ContractCadence,
} from "./types";

export interface CadenceFit {
  cadence: ContractCadence;
  /** Composite timing fit score in [0, 1] */
  timingScore: number;
  /** Log-likelihood ratio of periodic mixture vs. memoryless Poisson null model */
  poissonLlr: number;
  /** Circular day-of-month concentration R̄ ∈ [0, 1] */
  circularConcentration: number;
  /** Fraction of merchant visits that match the periodic slots (chance baseline) */
  slotMatchRatio: number;
  /** Fraction of expected observable cycles that had a charge */
  cycleCoverage: number;
  /** Indices into the sorted input dates that matched the cadence slots */
  matchedIndices: number[];
  /** Median absolute business-day residual */
  medianResidualDays: number;
  /** Anchor day of month (for monthly+) or day of week (for weekly/biweekly/four_weekly) */
  anchorDay: number;
  /** Predicted next expected charge date (YYYY-MM-DD) */
  nextExpectedDate: string;
  /** Observed timing tolerance in days (for lifecycle overdue/ended windows) */
  toleranceDays: number;
}

interface CadenceSpec {
  cadence: ContractCadence;
  kind: "days" | "months" | "semi_monthly";
  step: number; // days or months
  toleranceDays: number;
  huberDelta: number;
  maxSkipCycles: number;
}

const CADENCE_SPECS: CadenceSpec[] = [
  { cadence: "weekly", kind: "days", step: 7, toleranceDays: 2, huberDelta: 1, maxSkipCycles: 2 },
  { cadence: "biweekly", kind: "days", step: 14, toleranceDays: 3, huberDelta: 1.5, maxSkipCycles: 2 },
  { cadence: "semi_monthly", kind: "semi_monthly", step: 15, toleranceDays: 3, huberDelta: 1.5, maxSkipCycles: 2 },
  { cadence: "four_weekly", kind: "days", step: 28, toleranceDays: 3, huberDelta: 1.5, maxSkipCycles: 2 },
  { cadence: "monthly", kind: "months", step: 1, toleranceDays: 4, huberDelta: 2, maxSkipCycles: 3 },
  { cadence: "bi_monthly", kind: "months", step: 2, toleranceDays: 5, huberDelta: 2.5, maxSkipCycles: 2 },
  { cadence: "quarterly", kind: "months", step: 3, toleranceDays: 7, huberDelta: 3, maxSkipCycles: 2 },
  { cadence: "semi_annual", kind: "months", step: 6, toleranceDays: 10, huberDelta: 4, maxSkipCycles: 1 },
  { cadence: "annual", kind: "months", step: 12, toleranceDays: 15, huberDelta: 5, maxSkipCycles: 1 },
];

function huberLoss(residual: number, delta: number): number {
  const a = Math.abs(residual);
  return a <= delta ? 0.5 * a * a : delta * (a - 0.5 * delta);
}

function advanceSlot(anchor: CivilDate, spec: CadenceSpec, k: number): CivilDate {
  if (spec.kind === "days") {
    return addDays(anchor, k * spec.step);
  }
  if (spec.kind === "months") {
    return addMonthsClamped(anchor, k * spec.step);
  }
  // semi_monthly: alternates roughly +15d / next month's anchor
  const wholeMonths = Math.floor(k / 2);
  const half = k % 2;
  const base = addMonthsClamped(anchor, wholeMonths);
  return half === 0 ? base : addDays(base, 15);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Compute log-likelihood ratio of a periodic gap mixture (k=1..3 around P)
 * vs. a memoryless Poisson process (exponential inter-arrival gaps).
 * Positive values strongly favor true periodicity over random frequent visits.
 */
function computePoissonLlr(gaps: number[], period: number, sigma: number): number {
  if (gaps.length === 0) return 0;
  const meanGap = gaps.reduce((s, g) => s + Math.max(1, g), 0) / gaps.length;
  const lambda = 1 / Math.max(1, meanGap);

  const weights = [0.78, 0.14, 0.05];
  const noiseFloor = 0.03 / Math.max(30, period * 2);
  const normConst = 1 / (sigma * Math.sqrt(2 * Math.PI));

  let llPeriodic = 0;
  let llPoisson = 0;

  for (const rawGap of gaps) {
    const g = Math.max(1, rawGap);
    let pPeriodic = noiseFloor;
    for (let k = 1; k <= 3; k++) {
      const z = (g - k * period) / sigma;
      pPeriodic += weights[k - 1] * normConst * Math.exp(-0.5 * z * z);
    }
    const pPoisson = Math.max(1e-12, lambda * Math.exp(-lambda * g));
    llPeriodic += Math.log(Math.max(1e-12, pPeriodic));
    llPoisson += Math.log(pPoisson);
  }

  return (llPeriodic - llPoisson) / gaps.length;
}

/**
 * Bounded DP matching sorted dates to civil-calendar slots for one anchor.
 * Maximizes supported cycles while penalizing Huber residual and skipped cycles.
 */
function matchWithBoundedDp(
  dates: CivilDate[],
  anchorIdx: number,
  spec: CadenceSpec,
  holidayRegion?: HolidayRegion,
): { matchedIndices: number[]; residuals: number[]; expectedCycles: number } {
  const n = dates.length;
  const anchor = dates[anchorIdx];
  const nominal = cadenceNominalDays(spec.cadence);

  // DP state: best score & chain ending at index i
  const score = new Array<number>(n).fill(-Infinity);
  const prev = new Array<number>(n).fill(-1);
  const prevResidual = new Array<number>(n).fill(0);
  const slotOf = new Array<number>(n).fill(0);

  score[anchorIdx] = 1.0;
  slotOf[anchorIdx] = 0;

  for (let i = anchorIdx + 1; i < n; i++) {
    const rawFromAnchor = daysBetween(anchor, dates[i]);
    const estSlot = Math.max(1, Math.round(rawFromAnchor / nominal));
    const expectedDate = advanceSlot(anchor, spec, estSlot);
    const res = businessDayDistance(dates[i], expectedDate, holidayRegion);
    if (Math.abs(res) > spec.toleranceDays) continue;

    const lossPenalty =
      huberLoss(res, spec.huberDelta) / (spec.toleranceDays * spec.toleranceDays);

    let bestScore = -Infinity;
    let bestPrev = -1;

    for (let p = anchorIdx; p < i; p++) {
      if (score[p] === -Infinity) continue;
      const deltaSlots = estSlot - slotOf[p];
      if (deltaSlots < 1 || deltaSlots > spec.maxSkipCycles + 1) continue;
      const skipPenalty = (deltaSlots - 1) * 0.45;
      const candidate = score[p] + 1.0 - lossPenalty * 0.6 - skipPenalty;
      if (candidate > bestScore) {
        bestScore = candidate;
        bestPrev = p;
      }
    }

    if (bestPrev !== -1) {
      score[i] = bestScore;
      prev[i] = bestPrev;
      prevResidual[i] = res;
      slotOf[i] = estSlot;
    }
  }

  // Pick best terminal node
  let bestEnd = anchorIdx;
  for (let i = anchorIdx + 1; i < n; i++) {
    if (score[i] > score[bestEnd]) bestEnd = i;
  }

  const matchedIndices: number[] = [];
  const residuals: number[] = [];
  let cur = bestEnd;
  while (cur !== -1) {
    matchedIndices.push(cur);
    if (prev[cur] !== -1) residuals.push(prevResidual[cur]);
    cur = prev[cur];
  }
  matchedIndices.reverse();
  residuals.reverse();

  const expectedCycles = slotOf[bestEnd] + 1;
  return { matchedIndices, residuals, expectedCycles };
}

/**
 * Infer the best cadence for a sorted array of civil dates.
 * Returns `null` if fewer than 2 dates or no cadence fits within tolerance.
 */
export function detectCadence(
  dates: CivilDate[],
  holidayRegion?: HolidayRegion,
): CadenceFit | null {
  if (dates.length < 2) return null;

  const totalSpanDays = daysBetween(dates[0], dates[dates.length - 1]);
  if (totalSpanDays < 5) return null;

  // Try up to 4 candidate starting anchors (handles an off-cycle first purchase or noise)
  const candidateAnchors: number[] = [0];
  if (dates.length >= 3) candidateAnchors.push(1);
  if (dates.length >= 5) candidateAnchors.push(2);
  if (dates.length >= 8) candidateAnchors.push(Math.floor(dates.length / 3));

  let bestFit: CadenceFit | null = null;
  let bestObjective = -Infinity;

  for (const spec of CADENCE_SPECS) {
    const nominal = cadenceNominalDays(spec.cadence);
    // Require span to be at least ~75% of one cycle
    if (totalSpanDays < nominal * 0.75) continue;

    let bestForSpec: {
      matchedIndices: number[];
      residuals: number[];
      expectedCycles: number;
    } | null = null;

    for (const anchorIdx of candidateAnchors) {
      const res = matchWithBoundedDp(dates, anchorIdx, spec, holidayRegion);
      if (
        !bestForSpec ||
        res.matchedIndices.length > bestForSpec.matchedIndices.length ||
        (res.matchedIndices.length === bestForSpec.matchedIndices.length &&
          median(res.residuals.map(Math.abs)) <
            median(bestForSpec.residuals.map(Math.abs)))
      ) {
        bestForSpec = res;
      }
    }

    if (!bestForSpec || bestForSpec.matchedIndices.length < 2) continue;

    const matchedDates = bestForSpec.matchedIndices.map((idx) => dates[idx]);
    const matchedCount = matchedDates.length;
    const cycleCoverage = Math.min(1, matchedCount / Math.max(2, bestForSpec.expectedCycles));
    const slotMatchRatio = matchedCount / dates.length;
    const absResiduals = bestForSpec.residuals.map(Math.abs);
    const medRes = median(absResiduals);

    // Consecutive gaps of matched dates for Poisson LLR
    const gaps: number[] = [];
    for (let i = 1; i < matchedDates.length; i++) {
      gaps.push(daysBetween(matchedDates[i - 1], matchedDates[i]));
    }
    const sigma = Math.max(1.5, spec.toleranceDays * 0.65);
    const poissonLlr = computePoissonLlr(gaps, nominal, sigma);
    const circularConcentration = dayOfMonthCircularConcentration(matchedDates);

    // Weekday stability (used to disambiguate four_weekly vs monthly)
    const dowCounts = new Map<number, number>();
    for (const d of matchedDates) {
      const dow = dayOfWeek(d);
      dowCounts.set(dow, (dowCounts.get(dow) ?? 0) + 1);
    }
    const maxDowShare = Math.max(...dowCounts.values()) / matchedCount;

    // Residual score in [0, 1]
    const residualScore = Math.exp(-medRes / Math.max(1.5, spec.toleranceDays));
    // Phase bonus: monthly+ rewards circular day-of-month concentration; weekly/four_weekly rewards weekday
    const phaseScore =
      spec.kind === "months"
        ? 0.5 + 0.5 * circularConcentration
        : spec.kind === "days"
          ? 0.5 + 0.5 * maxDowShare
          : 0.75;

    const timingScore = Math.max(
      0,
      Math.min(
        1,
        residualScore *
          Math.pow(cycleCoverage, 0.7) *
          phaseScore *
          (0.4 + 0.6 * slotMatchRatio),
      ),
    );

    // Objective favors fundamental (shorter) period when coverage & fit are equal (harmonic disambiguation)
    const harmonicTieBreak =
      spec.cadence === "monthly"
        ? 0.04
        : spec.cadence === "weekly" || spec.cadence === "biweekly"
          ? 0.02
          : 0;
    const objective =
      timingScore * 1.4 +
      Math.min(1.5, Math.max(-1, poissonLlr)) * 0.25 +
      Math.min(matchedCount, 12) * 0.04 +
      harmonicTieBreak;

    if (objective > bestObjective) {
      bestObjective = objective;
      const lastMatched = matchedDates[matchedDates.length - 1];
      const anchor = matchedDates[0];
      const nextSlotIndex = bestForSpec.expectedCycles;
      const nextRaw = advanceSlot(anchor, spec, nextSlotIndex);
      const nextExpected =
        daysBetween(lastMatched, nextRaw) <= 0
          ? advanceSlot(lastMatched, spec, 1)
          : nextRaw;

      const anchorDay =
        spec.kind === "days"
          ? dayOfWeek(lastMatched)
          : Math.round(median(matchedDates.map((d) => d.day)));

      bestFit = {
        cadence: spec.cadence,
        timingScore,
        poissonLlr,
        circularConcentration,
        slotMatchRatio,
        cycleCoverage,
        matchedIndices: bestForSpec.matchedIndices,
        medianResidualDays: medRes,
        anchorDay,
        nextExpectedDate: formatIsoDate(
          rollToBusinessDay(nextExpected, holidayRegion),
        ),
        toleranceDays: spec.toleranceDays,
      };
    }
  }

  return bestFit;
}
