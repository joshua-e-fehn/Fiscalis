/**
 * Subcategory pages (ENG-346): which subcategories have their own tabbed
 * page (components/atomic/organisms/subcategory/SubcategoryPage.tsx) and
 * what each one shows. A page is the same template for every type; this
 * config is the only place a type differs. Equities are the first
 * category; another category adopts the template with an entry here and a
 * route that renders SubcategoryPage.
 *
 * Subcategories without an entry keep the generic manual-asset page
 * (app/(root)/assets/[category]/[subcategory]).
 */

import type { KPICardConfig } from "@/components/atomic/molecules/investments";
import type { PositionCategory } from "@/hooks/convex/workspace";
import type { InsightRuleId } from "@/../services/portfolio/insights";
import type {
  InvestmentCategory,
  SubcategoryByCategory,
} from "@/lib/types/classification";

/**
 * A tab of a subcategory page, in display order. "analysis" is the
 * per-type tab: what it shows is the page's `typeTab`.
 */
export type SubcategoryTabId =
  | "overview"
  | "holdings"
  | "activity"
  | "analysis";

/**
 * What a type's own "analysis" tab shows (ENG-350): the concentration of
 * a stock book, the expiry ladder of an options book, the costs of a
 * fund book (ENG-351: TER, yearly fees, the fee projection), private
 * equity's capital account (ENG-352: paid-in, distributions, TVPI/DPI/
 * RVPI, IRR and the J-curve of the manual assets that record one). Each
 * kind has its body, icon and label in SubcategoryPage's TYPE_TABS and
 * its strings under assets.subcategoryPage.<kind>; a new kind is one more
 * entry in each.
 */
export type SubcategoryTypeTab =
  | "concentration"
  | "expiry"
  | "costs"
  | "capital";

/**
 * What the allocation chart on the Overview tab splits the value by: the
 * position, the provider, or (ENG-409) a security's sector or country from
 * its Yahoo metadata (convex/securityMetadata.ts).
 */
export type AllocationDimension = "position" | "provider" | "sector" | "country";

/**
 * How positions get into this subcategory, which sets the header action
 * and the empty state: synced from a broker, or entered by hand.
 */
export type SubcategoryEntry = "broker" | "manual";

/**
 * What the Activity tab lists (ENG-349): the providers' transactions of
 * the subcategory's securities (categories.getEquitiesTransactions), or
 * the valuation history of its manual assets (manualAssets.valuationHistory),
 * for a subcategory that has no transactions of its own.
 */
export type SubcategoryActivitySource = "transactions" | "valuations";

export interface SubcategoryPageConfig<
  C extends PositionCategory = PositionCategory,
> {
  category: C;
  slug: SubcategoryByCategory[C];
  /** Include "analysis" only together with `typeTab` */
  tabs: readonly SubcategoryTabId[];
  /** What the "analysis" tab shows; without one the page has none */
  typeTab?: SubcategoryTypeTab;
  /** The Overview's KPI cards (InvestmentDashboardSection), three or four */
  kpis: readonly KPICardConfig[];
  /**
   * What the allocation chart can split by, the first being the default;
   * with more than one the chart offers a switch
   */
  allocationBy: readonly AllocationDimension[];
  entry: SubcategoryEntry;
  activity: SubcategoryActivitySource;
  /**
   * The insight rules (services/portfolio/insights.ts) whose cards the
   * Overview shows between the KPIs and the charts, in this order after
   * the warnings; none, or none that fires, shows no row
   */
  insights: readonly InsightRuleId[];
  /**
   * The Costs tab also shows what the positions hold underneath: combined
   * top-10 holdings, sector look-through and pairwise overlap (ENG-373)
   */
  lookThrough?: boolean;
  /**
   * The Overview's performance chart offers the benchmark overlay
   * (ENG-379): the subcategory's time-weighted return against MSCI World,
   * the S&P 500 or MSCI EM. Not for options, whose leverage makes an
   * index a meaningless yardstick.
   */
  benchmark?: boolean;
  /**
   * The Overview also shows the dividends (ENG-378): received over the
   * last twelve months, the forward twelve-month estimate, and the
   * dividends coming up (SubcategoryDividends.tsx)
   */
  dividends?: boolean;
  /**
   * The analysis tab also shows the sectors of these positions combined
   * with the sector look-through of the user's ETFs (ENG-409)
   */
  sectorExposure?: boolean;
}

/**
 * Value, P/L, YTD (from the snapshots' per-subcategory history, ENG-348)
 * and the subcategory's share of its category.
 */
const VALUE_PL_YTD_SHARE: SubcategoryPageConfig["kpis"] = [
  { type: "total-value" },
  { type: "profit-loss" },
  { type: "ytd-performance" },
  { type: "category-share" },
];

/** Split by position only */
const BY_POSITION: SubcategoryPageConfig["allocationBy"] = ["position"];

/** Every page's tabs, ending with its type's own tab (`typeTab`) */
const PAGE_TABS = ["overview", "holdings", "activity", "analysis"] as const;

/**
 * Synced positions: partial P/L, prices that stopped updating, a manual
 * price override gone old, and one position dominating.
 */
const SYNCED_INSIGHTS: SubcategoryPageConfig["insights"] = [
  "missing-cost-basis",
  "stale-price",
  "stale-valuation",
  "concentration",
];

/**
 * ETFs (ENG-403): the synced rules, two ETFs holding largely the same
 * top 10, a high weighted TER and the funds whose TER is unknown.
 */
const ETF_INSIGHTS: SubcategoryPageConfig["insights"] = [
  ...SYNCED_INSIGHTS,
  "etf-overlap",
  "high-ter",
  "ter-unknown",
];

/**
 * Funds (ENG-403): the synced rules and the fee rules. No overlap: Yahoo
 * reports a mutual fund's top holdings too rarely for it to say much.
 */
const FUND_INSIGHTS: SubcategoryPageConfig["insights"] = [
  ...SYNCED_INSIGHTS,
  "high-ter",
  "ter-unknown",
];

/** Options (ENG-403): the synced rules and contracts expiring soon. */
const OPTION_INSIGHTS: SubcategoryPageConfig["insights"] = [
  ...SYNCED_INSIGHTS,
  "options-expiring",
];

/** Manual assets carry no synced price, only the user's valuations. */
const MANUAL_INSIGHTS: SubcategoryPageConfig["insights"] = [
  "missing-cost-basis",
  "stale-valuation",
  "concentration",
];

/** The equities subcategory pages, one per slug. */
export const equitiesSubcategoryPages: {
  [S in SubcategoryByCategory["equities"]]: SubcategoryPageConfig<"equities"> & {
    slug: S;
  };
} = {
  stocks: {
    category: "equities",
    slug: "stocks",
    tabs: PAGE_TABS,
    typeTab: "concentration",
    kpis: VALUE_PL_YTD_SHARE,
    allocationBy: ["position", "sector", "country"],
    entry: "broker",
    activity: "transactions",
    insights: SYNCED_INSIGHTS,
    benchmark: true,
    dividends: true,
    sectorExposure: true,
  },
  etfs: {
    category: "equities",
    slug: "etfs",
    tabs: PAGE_TABS,
    typeTab: "costs",
    kpis: VALUE_PL_YTD_SHARE,
    allocationBy: BY_POSITION,
    entry: "broker",
    activity: "transactions",
    insights: ETF_INSIGHTS,
    lookThrough: true,
    benchmark: true,
    dividends: true,
  },
  funds: {
    category: "equities",
    slug: "funds",
    tabs: PAGE_TABS,
    typeTab: "costs",
    kpis: VALUE_PL_YTD_SHARE,
    allocationBy: BY_POSITION,
    entry: "broker",
    activity: "transactions",
    insights: FUND_INSIGHTS,
    benchmark: true,
  },
  options: {
    category: "equities",
    slug: "options",
    tabs: PAGE_TABS,
    typeTab: "expiry",
    kpis: VALUE_PL_YTD_SHARE,
    allocationBy: BY_POSITION,
    entry: "broker",
    activity: "transactions",
    insights: OPTION_INSIGHTS,
  },
  private: {
    category: "equities",
    slug: "private",
    tabs: PAGE_TABS,
    typeTab: "capital",
    kpis: VALUE_PL_YTD_SHARE,
    allocationBy: BY_POSITION,
    entry: "manual",
    activity: "valuations",
    insights: MANUAL_INSIGHTS,
    benchmark: true,
  },
};

const PAGES: Partial<
  Record<InvestmentCategory, Record<string, SubcategoryPageConfig>>
> = {
  equities: equitiesSubcategoryPages,
};

/** The page config of a subcategory, or null when it has no own page. */
export function getSubcategoryPage(
  category: string,
  slug: string,
): SubcategoryPageConfig | null {
  const pages = Object.hasOwn(PAGES, category)
    ? PAGES[category as InvestmentCategory]
    : undefined;
  return pages && Object.hasOwn(pages, slug) ? pages[slug] : null;
}
