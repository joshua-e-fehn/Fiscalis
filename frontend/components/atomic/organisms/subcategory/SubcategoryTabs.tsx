"use client";

/**
 * The tab bodies of a subcategory page, one component per
 * SubcategoryTabId (lib/config/subcategoryPages.ts). Each takes the page
 * config and the subcategory's data; none knows which category it is in.
 */

import type { ReactNode } from "react";
import {
  InsightsRow,
  InvestmentDashboardSection,
  PositionsAllocationChart,
} from "@/components/atomic/molecules/investments";
import { SubcategoryHoldingsTable } from "./SubcategoryHoldingsTable";
import { CapitalAccountSection } from "@/components/atomic/molecules/privateEquity/CapitalAccountSection";
import type { SubcategoryPageConfig } from "@/lib/config/subcategoryPages";
import {
  useSubcategoryInsights,
  type SubcategorySummaryResult,
} from "@/hooks/convex/subcategorySummary";
import { useSubcategoryDividends } from "@/hooks/convex/dividends";
import type { ActivitySubcategory } from "@/../services/portfolio/activity";
import { DividendFigures, UpcomingDividendsCard } from "./SubcategoryDividends";

export interface SubcategoryTabProps {
  config: SubcategoryPageConfig;
  data: SubcategorySummaryResult;
}

/** Largest holdings listed on the Overview; Holdings lists all of them */
const OVERVIEW_HOLDINGS = 5;

/**
 * KPIs, the insights, the allocation and the largest holdings; with
 * `dividends` in the config also the dividend figures and calendar
 * (SubcategoryDividends.tsx, ENG-378).
 */
export function SubcategoryOverviewTab(props: SubcategoryTabProps) {
  return props.config.dividends ? (
    <DividendsOverview {...props} />
  ) : (
    <OverviewBody {...props} />
  );
}

/** The Overview with the dividend figures below the KPIs and the calendar below the charts. */
function DividendsOverview(props: SubcategoryTabProps) {
  const { config, data } = props;
  const dividends = useSubcategoryDividends(
    config.slug as ActivitySubcategory,
    data.positions,
    data.isLoading,
  );
  return (
    <OverviewBody
      {...props}
      belowKpis={<DividendFigures dividends={dividends} />}
      belowCharts={<UpcomingDividendsCard dividends={dividends} />}
    />
  );
}

function OverviewBody({
  config,
  data,
  belowKpis,
  belowCharts,
}: SubcategoryTabProps & { belowKpis?: ReactNode; belowCharts?: ReactNode }) {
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
      showBenchmark={config.benchmark}
      customContentBelowKPIs={
        <>
          {belowKpis}
          <InsightsRow insights={insights} currency={data.currency} />
        </>
      }
      customContentBelowCharts={belowCharts}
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

/**
 * Every position of the subcategory, one row per security across brokers
 * and accounts, with a drawer per row (ENG-382, SubcategoryHoldingsTable).
 */
export function SubcategoryHoldingsTab(props: SubcategoryTabProps) {
  return <SubcategoryHoldingsTable {...props} />;
}

/**
 * Private equity's capital account (ENG-352): TVPI, DPI, RVPI, IRR,
 * paid-in against commitment and the J-curve of the subcategory's manual
 * assets, with their calls and distributions.
 */
export function SubcategoryCapitalTab() {
  return <CapitalAccountSection />;
}
