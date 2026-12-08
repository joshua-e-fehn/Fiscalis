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
 * Every limit a rule judges by is a per-user setting (ENG-402,
 * services/settings/investmentSettings.ts) and reaches the rules as
 * `context.thresholds`; the constants here are its defaults.
 *
 * Adding a rule:
 * 1. add its id to InsightRuleId and its message key(s) to
 *    InsightMessageKey;
 * 2. write the rule (an InsightRule) and register it in INSIGHT_RULES,
 *    which is typed so a missing entry fails tsc; a rule that reads the
 *    Yahoo metadata (ter, topHoldings) also goes in METADATA_RULES, so the
 *    page waits for it instead of reporting every TER unknown;
 * 3. a threshold it needs goes in InsightThresholds and in the user's
 *    investment settings;
 * 4. list the id in the `insights` of the subcategory pages it applies to,
 *    and add the message in every locale.
 *
 * Framework-free: imported by the app and vitest.
 */

import type { FundHolding } from "../pricing/yahooFundMetadata";
import { concentration as concentrationOf } from "./concentration";
import { pairOverlap } from "./etfOverlap";
import { fundCostSummary } from "./fundCosts";
import { isIsoDate } from "./manualAssets";
import {
  EXPIRING_SOON_DAYS,
  exchangeToday,
  expiryLadder,
} from "./options";
import { partialCoveragePercent } from "./unrealizedProfitLoss";

/** How strongly a card asks for attention. */
export type InsightSeverity = "info" | "warning";

/** A rule a subcategory page can run. */
export type InsightRuleId =
  | "missing-cost-basis"
  | "stale-price"
  | "stale-valuation"
  | "concentration"
  | "options-expiring"
  | "etf-overlap"
  | "high-ter"
  | "ter-unknown";

/** A message under assets.subcategoryPage.insights. */
export type InsightMessageKey =
  | "missingCostBasis"
  | "missingCostBasisAll"
  | "stalePrice"
  | "staleValuation"
  | "concentration"
  | "optionsExpiring"
  | "etfOverlap"
  | "etfOverlapMore"
  | "highTer"
  | "terUnknown";

export interface Insight {
  /** The rule that raised it; also a stable React key */
  id: InsightRuleId;
  severity: InsightSeverity;
  messageKey: InsightMessageKey;
  /** The message's ICU arguments: counts, shares (0..1), names */
  values: Record<string, string | number>;
  /**
   * Money arguments, in the positions' currency: the UI formats each in
   * the display currency and passes it as a string argument of the same
   * name (ICU cannot take a currency only known at runtime)
   */
  amounts?: Record<string, number>;
}

/** A position as the rules read it; see toInsightPosition. */
export interface InsightPosition {
  /**
   * Identity for weighting: positions with the same key (the same symbol
   * at two brokers) count as one holding, as on the Concentration tab
   */
  key: string;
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
  /** The raw symbol and name, for the option contract they describe */
  symbol?: string;
  /** Units held; negative for a short position */
  quantity?: number;
  /**
   * The fund's total expense ratio (Yahoo); null when unknown. Read only
   * by METADATA_RULES, which run once the metadata has loaded
   */
  ter?: number | null;
  /** The fund's top holdings (Yahoo); empty or absent when unknown */
  topHoldings?: readonly FundHolding[];
}

/** The limits the rules judge by: the user's investment settings. */
export interface InsightThresholds {
  concentrationThreshold: number;
  stalePriceDays: number;
  staleValuationMonths: number;
  expiringSoonDays: number;
  etfOverlapThreshold: number;
  highTerThreshold: number;
}

export interface InsightContext {
  /** The subcategory's positions */
  positions: readonly InsightPosition[];
  /**
   * Share of the value (0..1) the subcategory's P/L covers
   * (CategorySummary.profitLossCoverage); null when unknown
   */
  profitLossCoverage: number | null;
  /** The time to judge staleness and expiry against (ms) */
  now: number;
  /** The user's limits; DEFAULT_INSIGHT_THRESHOLDS when absent */
  thresholds?: InsightThresholds;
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

/**
 * Two ETFs whose top-10 overlap (etfOverlap.ts pairOverlap) is above this
 * are flagged. The top 10 of a broad index ETF is a fifth to a half of
 * it, so a fifth in common means their largest holdings are largely the
 * same companies: MSCI World and S&P 500 trackers reach it, a world and
 * an emerging-markets ETF do not.
 */
export const ETF_OVERLAP_THRESHOLD = 0.2;

/**
 * A weighted TER above this is flagged: 0.5 % a year, several times what
 * a broad index ETF costs (fundCosts.ts REFERENCE_TER, 0.12 %).
 */
export const HIGH_TER_THRESHOLD = 0.005;

export const DEFAULT_INSIGHT_THRESHOLDS: Readonly<InsightThresholds> = {
  concentrationThreshold: CONCENTRATION_THRESHOLD,
  stalePriceDays: STALE_PRICE_DAYS,
  staleValuationMonths: STALE_VALUATION_MONTHS,
  expiringSoonDays: EXPIRING_SOON_DAYS,
  etfOverlapThreshold: ETF_OVERLAP_THRESHOLD,
  highTerThreshold: HIGH_TER_THRESHOLD,
};

const thresholdsOf = (context: InsightContext): InsightThresholds =>
  context.thresholds ?? DEFAULT_INSIGHT_THRESHOLDS;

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
 * Synced positions whose last price is older than the stale-price days
 * (STALE_PRICE_DAYS by default): how many, and the age in whole days of
 * the oldest.
 */
export const stalePrice: InsightRule = (context) => {
  const { positions, now } = context;
  const cutoff = now - thresholdsOf(context).stalePriceDays * DAY_MS;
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
 * The calendar day `months` (STALE_VALUATION_MONTHS by default) before
 * `now` (UTC), as YYYY-MM-DD; a valuation dated before it is stale. A
 * month end that does not exist rolls back to the last day of that month
 * (Feb 29 → Feb 28).
 */
export function staleValuationCutoff(
  now: number,
  months: number = STALE_VALUATION_MONTHS,
): string {
  const today = new Date(now);
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth() - months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(today.getUTCDate(), lastDay);
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

/**
 * Positions the user values by hand whose latest valuation is older than
 * the stale-valuation months (STALE_VALUATION_MONTHS by default).
 */
export const staleValuation: InsightRule = (context) => {
  const { positions, now } = context;
  const months = thresholdsOf(context).staleValuationMonths;
  const cutoff = staleValuationCutoff(now, months);
  const count = held(positions).filter(
    (p) => p.valuedOn !== null && p.valuedOn < cutoff,
  ).length;
  if (count === 0) return [];
  return [
    {
      id: "stale-valuation",
      severity: "warning",
      messageKey: "staleValuation",
      values: { count, months },
    },
  ];
};

/**
 * The largest holding is above the concentration threshold
 * (CONCENTRATION_THRESHOLD by default) of the subcategory, weighted as on
 * the Concentration tab (services/portfolio/concentration.ts: same-key
 * positions merged). A single holding is the whole subcategory by
 * definition, so it needs at least two.
 */
export const concentration: InsightRule = (context) => {
  const summary = concentrationOf([...context.positions], {
    warnAbove: thresholdsOf(context).concentrationThreshold,
  });
  if (summary.weights.length < 2 || !summary.largestAboveThreshold) return [];
  return [
    {
      id: "concentration",
      severity: "info",
      messageKey: "concentration",
      values: { name: summary.largest!.name, share: summary.largest!.weight },
    },
  ];
};

/**
 * Option contracts that expire within the expiring-soon window
 * (EXPIRING_SOON_DAYS by default), counted from today on the exchange's
 * calendar (options.ts exchangeToday), as on the Expiry tab: how many,
 * and in how many days the first one expires. Expired contracts and
 * those whose expiry cannot be read are left out.
 */
export const optionsExpiring: InsightRule = (context) => {
  const days = thresholdsOf(context).expiringSoonDays;
  const ladder = expiryLadder(
    context.positions.map((p) => ({
      id: p.key,
      symbol: p.symbol ?? "",
      name: p.name,
      quantity: p.quantity ?? 0,
      value: p.value,
    })),
    exchangeToday(context.now),
    { soonDays: days },
  );
  const soon = ladder.filter((g) => g.status === "soon");
  if (soon.length === 0) return [];
  return [
    {
      id: "options-expiring",
      severity: "warning",
      messageKey: "optionsExpiring",
      values: {
        count: soon.reduce((n, g) => n + g.rows.length, 0),
        days,
        soonest: soon[0].daysToExpiry ?? 0,
      },
    },
  ];
};

/**
 * Funds by key with a positive value: the same fund at two brokers is one
 * fund (its values summed), so it never overlaps with itself.
 */
function fundsByKey(positions: readonly InsightPosition[]): InsightPosition[] {
  const byKey = new Map<string, InsightPosition>();
  for (const p of held(positions)) {
    const seen = byKey.get(p.key);
    if (!seen) byKey.set(p.key, { ...p });
    else {
      seen.value += p.value;
      if (!seen.topHoldings?.length) seen.topHoldings = p.topHoldings;
      if (seen.ter == null) seen.ter = p.ter;
    }
  }
  return [...byKey.values()];
}

/**
 * Two ETFs whose top-10 holdings overlap (etfOverlap.ts pairOverlap) by
 * more than the overlap threshold (ETF_OVERLAP_THRESHOLD by default): the
 * pair with the largest overlap, and how many more pairs are above it.
 * Top 10 only, so the overlap is a lower bound, as on the Costs tab.
 */
export const etfOverlap: InsightRule = (context) => {
  const threshold = thresholdsOf(context).etfOverlapThreshold;
  const funds = fundsByKey(context.positions).filter(
    (f) => (f.topHoldings?.length ?? 0) > 0,
  );
  const pairs: { first: string; second: string; overlap: number }[] = [];
  for (let i = 0; i < funds.length; i++) {
    for (let j = i + 1; j < funds.length; j++) {
      const overlap = pairOverlap(funds[i].topHoldings!, funds[j].topHoldings!);
      if (overlap > threshold) {
        pairs.push({ first: funds[i].name, second: funds[j].name, overlap });
      }
    }
  }
  if (pairs.length === 0) return [];
  const [top] = pairs.sort((a, b) => b.overlap - a.overlap);
  const more = pairs.length - 1;
  return [
    {
      id: "etf-overlap",
      severity: "info",
      messageKey: more > 0 ? "etfOverlapMore" : "etfOverlap",
      values: { ...top, ...(more > 0 ? { more } : {}) },
    },
  ];
};

/**
 * The funds' weighted TER (fundCosts.ts fundCostSummary, over the funds
 * with a known TER) is above the high-TER threshold (HIGH_TER_THRESHOLD
 * by default): the TER, the yearly fees it costs and the threshold.
 */
export const highTer: InsightRule = (context) => {
  const threshold = thresholdsOf(context).highTerThreshold;
  const summary = fundCostSummary(
    fundsByKey(context.positions).map((p) => ({
      key: p.key,
      value: p.value,
      ter: p.ter ?? null,
    })),
  );
  if (summary.weightedTer === null || !(summary.weightedTer > threshold)) {
    return [];
  }
  return [
    {
      id: "high-ter",
      severity: "info",
      messageKey: "highTer",
      values: { ter: summary.weightedTer, threshold },
      amounts: { fees: summary.yearlyFees },
    },
  ];
};

/**
 * Funds whose TER Yahoo does not know: how many, and the share of the
 * value the costs therefore leave out (never counted as free).
 */
export const terUnknown: InsightRule = (context) => {
  const summary = fundCostSummary(
    fundsByKey(context.positions).map((p) => ({
      key: p.key,
      value: p.value,
      ter: p.ter ?? null,
    })),
  );
  if (summary.unknown.count === 0 || summary.totalValue <= 0) return [];
  return [
    {
      id: "ter-unknown",
      severity: "info",
      messageKey: "terUnknown",
      values: {
        count: summary.unknown.count,
        share: summary.unknown.value / summary.totalValue,
      },
    },
  ];
};

/** Every rule by id: the extension point (see the module comment). */
export const INSIGHT_RULES: Record<InsightRuleId, InsightRule> = {
  "missing-cost-basis": missingCostBasis,
  "stale-price": stalePrice,
  "stale-valuation": staleValuation,
  concentration,
  "options-expiring": optionsExpiring,
  "etf-overlap": etfOverlap,
  "high-ter": highTer,
  "ter-unknown": terUnknown,
};

/**
 * The rules that read the Yahoo metadata (InsightPosition.ter,
 * topHoldings): a page that runs one waits for the metadata to load.
 */
export const METADATA_RULES: ReadonlySet<InsightRuleId> = new Set([
  "etf-overlap",
  "high-ter",
  "ter-unknown",
]);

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
  id: string;
  symbol?: string;
  name: string;
  quantity?: number;
  valueInBaseCurrency: number;
  unrealizedPL?: number;
  pricedAt?: number;
  metadata?: Record<string, unknown>;
  valuation?: { override?: { kind: string; asOf: string } };
}

/** The Yahoo metadata of a position the rules read (PositionMetadata). */
export interface InsightMetadataSource {
  ter?: number;
  topHoldings?: readonly FundHolding[];
}

/**
 * A unified position as the rules read it. Its P/L is known when the
 * server computed one (a holding valued at cost has a cost basis but no
 * P/L); its own valuation date is a manual asset's latest valuation
 * (metadata.valuedOn) or a manual-price override's date. A mark-to-model
 * override accrues daily, so it does not go stale. `fund` is the
 * position's Yahoo metadata, when it has a row: without one its TER is
 * unknown.
 */
export function toInsightPosition(
  p: InsightPositionSource,
  fund?: InsightMetadataSource,
): InsightPosition {
  const valuedOn = p.metadata?.valuedOn;
  const override = p.valuation?.override;
  return {
    key: p.symbol ? p.symbol.toUpperCase() : p.id,
    name: p.name,
    symbol: p.symbol,
    quantity: p.quantity,
    ter: fund?.ter ?? null,
    topHoldings: fund?.topHoldings ?? [],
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
