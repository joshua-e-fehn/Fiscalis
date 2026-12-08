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
import type {
  InvestmentCategory,
  SubcategoryByCategory,
} from "@/lib/types/classification";

/**
 * A tab of a subcategory page, in display order. "costs" is a fund tab
 * (ENG-351): TER, yearly fees and the fee projection.
 */
export type SubcategoryTabId = "overview" | "holdings" | "costs";

/** What the allocation chart on the Overview tab splits the value by. */
export type AllocationDimension = "position" | "provider";

/**
 * How positions get into this subcategory, which sets the header action
 * and the empty state: synced from a broker, or entered by hand.
 */
export type SubcategoryEntry = "broker" | "manual";

export interface SubcategoryPageConfig<
  C extends PositionCategory = PositionCategory,
> {
  category: C;
  slug: SubcategoryByCategory[C];
  tabs: readonly SubcategoryTabId[];
  /** The Overview's KPI cards (InvestmentDashboardSection), three or four */
  kpis: readonly KPICardConfig[];
  allocationBy: AllocationDimension;
  entry: SubcategoryEntry;
  /**
   * The Costs tab also shows what the positions hold underneath: combined
   * top-10 holdings, sector look-through and pairwise overlap (ENG-373)
   */
  lookThrough?: boolean;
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

const SYNCED_TABS = ["overview", "holdings"] as const;
/** Funds also have their costs (TER from Yahoo, ENG-351). */
const FUND_TABS = [...SYNCED_TABS, "costs"] as const;

/** The equities subcategory pages, one per slug. */
export const equitiesSubcategoryPages: {
  [S in SubcategoryByCategory["equities"]]: SubcategoryPageConfig<"equities"> & {
    slug: S;
  };
} = {
  stocks: {
    category: "equities",
    slug: "stocks",
    tabs: SYNCED_TABS,
    kpis: VALUE_PL_YTD_SHARE,
    allocationBy: "position",
    entry: "broker",
  },
  etfs: {
    category: "equities",
    slug: "etfs",
    tabs: FUND_TABS,
    kpis: VALUE_PL_YTD_SHARE,
    allocationBy: "position",
    entry: "broker",
    lookThrough: true,
  },
  funds: {
    category: "equities",
    slug: "funds",
    tabs: FUND_TABS,
    kpis: VALUE_PL_YTD_SHARE,
    allocationBy: "position",
    entry: "broker",
  },
  options: {
    category: "equities",
    slug: "options",
    tabs: SYNCED_TABS,
    kpis: VALUE_PL_YTD_SHARE,
    allocationBy: "position",
    entry: "broker",
  },
  private: {
    category: "equities",
    slug: "private",
    tabs: SYNCED_TABS,
    kpis: VALUE_PL_YTD_SHARE,
    allocationBy: "position",
    entry: "manual",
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
