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

/** A tab of a subcategory page, in display order. */
export type SubcategoryTabId = "overview" | "holdings";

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
  /** The Overview's three KPI cards (InvestmentDashboardSection) */
  kpis: [KPICardConfig, KPICardConfig, KPICardConfig];
  allocationBy: AllocationDimension;
  entry: SubcategoryEntry;
}

/**
 * Value, P/L and the subcategory's share of its category. The YTD card
 * waits for per-subcategory history (ENG-348): the category's YTD would
 * pass for the subcategory's.
 */
const VALUE_PL_SHARE: SubcategoryPageConfig["kpis"] = [
  { type: "total-value" },
  { type: "profit-loss" },
  { type: "category-share" },
];

const SYNCED_TABS = ["overview", "holdings"] as const;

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
    kpis: VALUE_PL_SHARE,
    allocationBy: "position",
    entry: "broker",
  },
  etfs: {
    category: "equities",
    slug: "etfs",
    tabs: SYNCED_TABS,
    kpis: VALUE_PL_SHARE,
    allocationBy: "position",
    entry: "broker",
  },
  funds: {
    category: "equities",
    slug: "funds",
    tabs: SYNCED_TABS,
    kpis: VALUE_PL_SHARE,
    allocationBy: "position",
    entry: "broker",
  },
  options: {
    category: "equities",
    slug: "options",
    tabs: SYNCED_TABS,
    kpis: VALUE_PL_SHARE,
    allocationBy: "position",
    entry: "broker",
  },
  private: {
    category: "equities",
    slug: "private",
    tabs: SYNCED_TABS,
    kpis: VALUE_PL_SHARE,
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
