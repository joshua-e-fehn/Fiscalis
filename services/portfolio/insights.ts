/**
 * Insights of a subcategory page (ENG-372): short alert cards about what
 * its figures leave out or what deserves a look, such as a P/L that
 * covers only some positions, a price that stopped updating, an old
 * manual valuation or one position that dominates.
 *
 * A rule is a pure function over the subcategory's positions and returns
 * zero or more insights; the page config (frontend/lib/config/
 * subcategoryPages.ts `insights`) picks which rules a subcategory runs.
 * Nothing here formats text: an insight carries a message key and the
 * ICU values for it, and the UI (InsightsRow) translates it under
 * assets.subcategoryPage.insights.
 *
 * Adding a rule:
 * 1. add its id to InsightRuleId and its message key(s) to
 *    InsightMessageKey;
 * 2. write the rule (an InsightRule) and register it in INSIGHT_RULES,
 *    which is typed so a missing entry fails tsc;
 * 3. list the id in the `insights` of the subcategory pages it applies to,
 *    and add the message in every locale.
 *
 * Framework-free: imported by the app and vitest.
 */

import { isIsoDate } from "./manualAssets";
import { partialCoveragePercent } from "./unrealizedProfitLoss";

/** How strongly a card asks for attention. */
export type InsightSeverity = "info" | "warning";

/**
 * A rule a subcategory page can run. Options expiry, ETF overlap and fee
 * drag are planned (ENG-346 follow-ups) and slot in here.
 */
export type InsightRuleId =
  | "missing-cost-basis"
  | "stale-price"
  | "stale-valuation"
  | "concentration";

/** A message under assets.subcategoryPage.insights. */
export type InsightMessageKey =
  | "missingCostBasis"
  | "missingCostBasisAll"
  | "stalePrice"
  | "staleValuation"
  | "concentration";

export interface Insight {
  /** The rule that raised it; also a stable React key */
  id: InsightRuleId;
  severity: InsightSeverity;
  messageKey: InsightMessageKey;
  /** The message's ICU arguments: counts, shares (0..1), names */
  values: Record<string, string | number>;
}

/** A position as the rules read it; see toInsightPosition. */
export interface InsightPosition {
  name: string;
  /** Its value, in any one currency shared by all positions */
  value: number;
  /** Whether its P/L is known (it has a usable cost basis) */
  hasProfitLoss: boolean;
  /**
   * When a provider last priced or synced it (ms); null for the user's
   * own records (a manual asset, a valuation override)
   */
  pricedAt: number | null;
  /**
   * The date (YYYY-MM-DD) of the user's latest own valuation: a manual
   * asset's latest valuation or a manual-price override; null otherwise
   */
  valuedOn: string | null;
}

export interface InsightContext {
  /** The subcategory's positions */
  positions: readonly InsightPosition[];
  /**
   * Share of the value (0..1) the subcategory's P/L covers
   * (CategorySummary.profitLossCoverage); null when unknown
   */
  profitLossCoverage: number | null;
  /** The time to judge staleness against (ms) */
  now: number;
}

export type InsightRule = (context: InsightContext) => Insight[];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A synced price older than this is stale. Brokers sync nightly and
 * Bitpanda every six hours, so a week covers weekends and holidays and
 * still flags a connection that stopped syncing.
 */
export const STALE_PRICE_DAYS = 7;

/** A manual valuation older than this many months is stale. */
export const STALE_VALUATION_MONTHS = 12;

/** The largest position above this share of the subcategory is flagged. */
export const CONCENTRATION_THRESHOLD = 0.25;

/** Positions that hold value; a closed or empty one says nothing. */
function held(positions: readonly InsightPosition[]): InsightPosition[] {
  return positions.filter((p) => p.value > 0);
}

/**
 * N positions have no cost basis, so the P/L is partial: with the share
 * it does cover, or, when none has one, that there is no P/L at all.
 */
export const missingCostBasis: InsightRule = ({
  positions,
  profitLossCoverage,
}) => {
  const holding = held(positions);
  const count = holding.filter((p) => !p.hasProfitLoss).length;
  if (count === 0) return [];
  if (count === holding.length || profitLossCoverage === 0) {
    return [
      {
        id: "missing-cost-basis",
        severity: "info",
        messageKey: "missingCostBasisAll",
        values: { count },
      },
    ];
  }
  // The summary's coverage is the authority; without it, the share the
  // positions with a P/L hold
  const total = holding.reduce((sum, p) => sum + p.value, 0);
  const coverage =
    profitLossCoverage ??
    holding.filter((p) => p.hasProfitLoss).reduce((s, p) => s + p.value, 0) /
      total;
  // Covering (nearly) all of it is a full P/L, as on the P/L KPI: never
  // "covers only 100 %"
  if (partialCoveragePercent(coverage) === null) return [];
  return [
    {
      id: "missing-cost-basis",
      severity: "info",
      messageKey: "missingCostBasis",
      values: { count, coverage },
    },
  ];
};

/**
 * Synced positions whose last price is older than STALE_PRICE_DAYS: how
 * many, and the age in whole days of the oldest.
 */
export const stalePrice: InsightRule = ({ positions, now }) => {
  const cutoff = now - STALE_PRICE_DAYS * DAY_MS;
  const stale = held(positions).filter(
    (p) => p.pricedAt !== null && p.pricedAt < cutoff,
  );
  if (stale.length === 0) return [];
  const oldest = Math.min(...stale.map((p) => p.pricedAt as number));
  return [
    {
      id: "stale-price",
      severity: "warning",
      messageKey: "stalePrice",
      values: {
        count: stale.length,
        days: Math.floor((now - oldest) / DAY_MS),
      },
    },
  ];
};

/**
 * The calendar day STALE_VALUATION_MONTHS before `now` (UTC), as
 * YYYY-MM-DD; a valuation dated before it is stale. A month end that
 * does not exist rolls back to the last day of that month (Feb 29 →
 * Feb 28).
 */
export function staleValuationCutoff(now: number): string {
  const today = new Date(now);
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth() - STALE_VALUATION_MONTHS;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(today.getUTCDate(), lastDay);
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

/**
 * Positions the user values by hand whose latest valuation is older than
 * STALE_VALUATION_MONTHS.
 */
export const staleValuation: InsightRule = ({ positions, now }) => {
  const cutoff = staleValuationCutoff(now);
  const count = held(positions).filter(
    (p) => p.valuedOn !== null && p.valuedOn < cutoff,
  ).length;
  if (count === 0) return [];
  return [
    {
      id: "stale-valuation",
      severity: "warning",
      messageKey: "staleValuation",
      values: { count, months: STALE_VALUATION_MONTHS },
    },
  ];
};

/**
 * The largest position and its share (0..1) of the positions' total
 * value; null with nothing held. (A full concentration breakdown lives
 * with the allocation; this is the one number the rule needs.)
 */
export function largestWeight(
  positions: readonly InsightPosition[],
): { position: InsightPosition; weight: number } | null {
  const holding = held(positions);
  const total = holding.reduce((sum, p) => sum + p.value, 0);
  if (total <= 0) return null;
  const largest = holding.reduce((a, b) => (b.value > a.value ? b : a));
  return { position: largest, weight: largest.value / total };
}

/**
 * The largest position is above CONCENTRATION_THRESHOLD of the
 * subcategory. A single position is the whole subcategory by definition,
 * so it needs at least two.
 */
export const concentration: InsightRule = ({ positions }) => {
  if (held(positions).length < 2) return [];
  const largest = largestWeight(positions);
  if (!largest || largest.weight <= CONCENTRATION_THRESHOLD) return [];
  return [
    {
      id: "concentration",
      severity: "info",
      messageKey: "concentration",
      values: { name: largest.position.name, share: largest.weight },
    },
  ];
};

/** Every rule by id: the extension point (see the module comment). */
export const INSIGHT_RULES: Record<InsightRuleId, InsightRule> = {
  "missing-cost-basis": missingCostBasis,
  "stale-price": stalePrice,
  "stale-valuation": staleValuation,
  concentration,
};

const SEVERITY_ORDER: Record<InsightSeverity, number> = {
  warning: 0,
  info: 1,
};

/**
 * The insights of `rules` (a page's config, in its order), warnings
 * first. Empty when there is nothing to say.
 */
export function evaluateInsights(
  rules: readonly InsightRuleId[],
  context: InsightContext,
): Insight[] {
  return rules
    .flatMap((id) => INSIGHT_RULES[id](context))
    .map((insight, index) => ({ insight, index }))
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.insight.severity] -
          SEVERITY_ORDER[b.insight.severity] || a.index - b.index,
    )
    .map(({ insight }) => insight);
}

/** The fields of a unified position (convex/portfolio.ts) the rules read. */
export interface InsightPositionSource {
  name: string;
  valueInBaseCurrency: number;
  unrealizedPL?: number;
  pricedAt?: number;
  metadata?: Record<string, unknown>;
  valuation?: { override?: { kind: string; asOf: string } };
}

/**
 * A unified position as the rules read it. Its P/L is known when the
 * server computed one (a holding valued at cost has a cost basis but no
 * P/L); its own valuation date is a manual asset's latest valuation
 * (metadata.valuedOn) or a manual-price override's date. A mark-to-model
 * override accrues daily, so it does not go stale.
 */
export function toInsightPosition(p: InsightPositionSource): InsightPosition {
  const valuedOn = p.metadata?.valuedOn;
  const override = p.valuation?.override;
  return {
    name: p.name,
    value: p.valueInBaseCurrency,
    hasProfitLoss: p.unrealizedPL !== undefined,
    pricedAt: p.pricedAt ?? null,
    valuedOn:
      typeof valuedOn === "string" && isIsoDate(valuedOn)
        ? valuedOn
        : override?.kind === "manualPrice" && isIsoDate(override.asOf)
          ? override.asOf
          : null,
  };
}
