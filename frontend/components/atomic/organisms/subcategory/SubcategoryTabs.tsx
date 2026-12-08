"use client";

/**
 * The tab bodies of a subcategory page, one component per
 * SubcategoryTabId (lib/config/subcategoryPages.ts). Each takes the page
 * config and the subcategory's data; none knows which category it is in.
 */

import { useTranslations } from "next-intl";
import {
  InsightsRow,
  InvestmentDashboardSection,
  PositionsAllocationChart,
  UnifiedPositionsTable,
} from "@/components/atomic/molecules/investments";
import { CapitalAccountSection } from "@/components/atomic/molecules/privateEquity/CapitalAccountSection";
import type { SubcategoryPageConfig } from "@/lib/config/subcategoryPages";
import {
  useSubcategoryInsights,
  type SubcategorySummaryResult,
} from "@/hooks/convex/subcategorySummary";

export interface SubcategoryTabProps {
  config: SubcategoryPageConfig;
  data: SubcategorySummaryResult;
}

/** Largest holdings listed on the Overview; Holdings lists all of them */
const OVERVIEW_HOLDINGS = 5;

/** KPIs, the insights, the allocation and the largest holdings. */
export function SubcategoryOverviewTab({ config, data }: SubcategoryTabProps) {
  const insights = useSubcategoryInsights(config.insights, data);
  return (
    <InvestmentDashboardSection
      category={config.category}
      summary={data.summary}
      currency={data.currency}
      isLoading={data.isLoading}
      kpiCards={config.kpis}
      subcategoryScope={{
        subcategory: config.slug,
        categoryValue: data.categoryValue,
      }}
      maxHoldingsPerSubcategory={OVERVIEW_HOLDINGS}
      customContentBelowKPIs={
        <InsightsRow insights={insights} currency={data.currency} />
      }
      customAllocationChart={
        <PositionsAllocationChart
          positions={data.positions}
          by={config.allocationBy}
          isLoading={data.isLoading}
        />
      }
    />
  );
}

/** Every position of the subcategory, with search, sort and row menus. */
export function SubcategoryHoldingsTab({ config }: SubcategoryTabProps) {
  const t = useTranslations("assets.subcategoryPage");
  return (
    <UnifiedPositionsTable
      category={config.category}
      subcategory={config.slug}
      emptyHint={
        config.entry === "manual" ? t("emptyManual") : t("emptyBroker")
      }
    />
  );
}

/**
 * Private equity's capital account (ENG-352): TVPI, DPI, RVPI, IRR,
 * paid-in against commitment and the J-curve of the subcategory's manual
 * assets, with their calls and distributions.
 */
export function SubcategoryCapitalTab() {
  return <CapitalAccountSection />;
}
