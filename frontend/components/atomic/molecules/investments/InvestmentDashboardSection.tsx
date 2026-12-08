"use client";

/**
 * Investment Dashboard Section
 *
 * A flexible, unified dashboard section for all investment category pages.
 * Supports configurable KPI cards that can be customized per category.
 *
 * Layout:
 * - Row 1: 3 configurable KPI cards
 *   (optional: custom content below them, e.g. a subcategory's insights)
 * - Row 2: Allocation chart + Performance chart
 * - Row 3: Largest Holdings (optional, only shown when there are holdings)
 */

import { ReactNode, useMemo, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import type { Messages } from "@/i18n/messages";
import { cn } from "@/lib/utils";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/shadcn/card";
import {
  CategorySummary,
  InvestmentCurrency,
  InvestmentCategory,
} from "@/lib/types/investments";
import { formatCurrency, formatPercent } from "@/lib/utils/currency";
import { useDisplayCurrency } from "@/hooks/convex/displayCurrency";
import {
  useBenchmarkChoice,
  useBenchmarkOverlay,
} from "@/hooks/convex/benchmarks";
import {
  useCategoryChartData,
  useCategoryYTD,
  useCategoryProfitLoss,
} from "@/hooks/performance";
import { TIME_RANGE_LABEL_MAP } from "@/lib/performance";
import type { ChartTimeRange } from "@/components/atomic/molecules/metals/PortfolioChart";
import { CategoryAllocationChart } from "./CategoryAllocationChart";
import { CategoryPerformanceChart } from "./CategoryPerformanceChart";
import { TopHoldingsList } from "./TopHoldingsList";
import {
  TrendingUp,
  TrendingDown,
  Minus,
  Wallet,
  PieChart,
  Building2,
  type LucideIcon,
} from "lucide-react";
import { partialCoveragePercent } from "@/../services/portfolio/unrealizedProfitLoss";

/** A KPI card title in the catalogue (dashboard.section) */
export type KPITitleKey = Extract<
  keyof Messages["dashboard"]["section"],
  | "totalValue"
  | "totalCash"
  | "profitLoss"
  | "ytdChange"
  | "ytdReturn"
  | "ytdReturnEstimated"
  | "portfolioAllocation"
  | "activeAccounts"
>;

/**
 * The YTD card's title (D2): a return when it is net of purchases and
 * deposits, else a plain change.
 */
function ytdTitleKey(
  flowAdjusted: boolean,
  flowsEstimated: boolean,
): KPITitleKey {
  if (!flowAdjusted) return "ytdChange";
  return flowsEstimated ? "ytdReturnEstimated" : "ytdReturn";
}

// ═══════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════

export type KPICardType =
  | "total-value"
  | "profit-loss"
  | "ytd-performance"
  | "portfolio-allocation"
  | "accounts-count"
  | "category-share"
  | "custom";

export interface KPICardConfig {
  type: KPICardType;
  /** Custom title override */
  title?: string;
  /** Title override from the catalogue (dashboard.section) */
  titleKey?: KPITitleKey;
  /** Custom icon override */
  icon?: LucideIcon;
  /** For custom cards: render function */
  render?: (props: KPICardRenderProps) => ReactNode;
}

export interface KPICardRenderProps {
  summary: CategorySummary | null;
  currency: InvestmentCurrency;
  isLoading: boolean;
  // Computed values available for custom cards
  totalPortfolioAssets?: number;
  profitLoss?: number | null;
  profitLossPercent?: number | null;
  ytdProfitLoss?: number | null;
  ytdProfitLossPercent?: number | null;
  costBasis?: number | null;
}

export interface InvestmentDashboardSectionProps {
  /** The category identifier (used for YTD/P&L calculations) */
  category: InvestmentCategory;
  /** Summary data from the category hook */
  summary: CategorySummary | null;
  /**
   * Currency the summary is in; defaults to the display currency, which
   * the summary hooks return their figures in
   */
  currency?: InvestmentCurrency;
  /** Loading state */
  isLoading?: boolean;
  /** Whether to show the top holdings section */
  showTopHoldings?: boolean;
  /** Maximum holdings per subcategory in top holdings list */
  maxHoldingsPerSubcategory?: number;
  /** KPI card configurations (defaults to standard: value, P/L, YTD); three or four */
  kpiCards?: readonly KPICardConfig[];
  /** Total portfolio assets (for allocation percentage calculations) */
  totalPortfolioAssets?: number;
  /**
   * When the summary covers one subcategory of `category` (a subcategory
   * page): which one, for the history (YTD, chart, P/L since tracking) of
   * that subcategory alone, and the category's value for the
   * "category-share" card.
   */
  subcategoryScope?: { subcategory: string; categoryValue: number };
  /** Custom KPI cards row (replaces the entire KPI cards section) */
  customKPICards?: ReactNode;
  /** Custom content between the KPI cards and the charts (e.g., insights) */
  customContentBelowKPIs?: ReactNode;
  /** Custom allocation chart component (replaces default CategoryAllocationChart) */
  customAllocationChart?: ReactNode;
  /** Custom performance chart component (replaces default CategoryPerformanceChart) */
  customPerformanceChart?: ReactNode;
  /** Custom content to show between charts and holdings (e.g., metal type cards) */
  customContentBelowCharts?: ReactNode;
  /** Custom holdings component (replaces default TopHoldingsList) */
  customHoldingsSection?: ReactNode;
  /** Custom chart title */
  performanceChartTitle?: string;
  /**
   * Offer the benchmark overlay on the default performance chart
   * (ENG-379): the user's pick against the series' time-weighted return
   */
  showBenchmark?: boolean;
  /**
   * Colour a rise as a loss and a fall as a gain (a debt going down is
   * good). Defaults to true for the liabilities category.
   */
  invertColors?: boolean;
  /** Additional class name */
  className?: string;
}

// ═══════════════════════════════════════════════════════════════
// KPI Card Presets
// ═══════════════════════════════════════════════════════════════

/** Standard KPI cards: Total Value, P/L, YTD */
export const STANDARD_KPI_CARDS: [KPICardConfig, KPICardConfig, KPICardConfig] =
  [
    { type: "total-value" },
    { type: "profit-loss" },
    { type: "ytd-performance" },
  ];

/** Cash KPI cards: Total Cash, Portfolio %, Accounts */
export const CASH_KPI_CARDS: [KPICardConfig, KPICardConfig, KPICardConfig] = [
  { type: "total-value", titleKey: "totalCash", icon: Wallet },
  { type: "portfolio-allocation" },
  { type: "accounts-count" },
];

// ═══════════════════════════════════════════════════════════════
// Loading Skeleton Component
// ═══════════════════════════════════════════════════════════════

function KPICardSkeleton({ title }: { title: string }) {
  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="h-9 w-40 bg-muted animate-pulse rounded" />
        <div className="h-4 w-24 bg-muted animate-pulse rounded mt-2" />
      </CardContent>
    </Card>
  );
}

// ═══════════════════════════════════════════════════════════════
// KPI Card Components
// ═══════════════════════════════════════════════════════════════

interface TotalValueCardProps {
  totalValue: number;
  currency: InvestmentCurrency;
  isLoading: boolean;
  title?: string;
  icon?: LucideIcon;
}

function TotalValueCard({
  totalValue,
  currency,
  isLoading,
  title: titleOverride,
  icon: Icon = TrendingUp,
}: TotalValueCardProps) {
  const t = useTranslations("dashboard.section");
  const title = titleOverride ?? t("totalValue");
  if (isLoading) {
    return <KPICardSkeleton title={title} />;
  }

  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          <Icon className="h-4 w-4" />
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <span className="text-3xl font-bold">
          {formatCurrency(totalValue, currency)}
        </span>
      </CardContent>
    </Card>
  );
}

interface ProfitLossCardProps {
  profitLoss: number | null;
  profitLossPercent: number | null;
  currency: InvestmentCurrency;
  isLoading: boolean;
  hasHoldings: boolean;
  title?: string;
  /** Shown under the figure, e.g. what it is measured since */
  note?: string | null;
  /** A rise is bad (liabilities) */
  invertColors?: boolean;
}

/**
 * A return in percent, signed and coloured by its own sign: a time-weighted
 * return can fall while the money P/L rises (a loss, then a deposit that
 * grows), so it never takes the amount's sign.
 */
function SignedPercent({
  percent,
  invertColors = false,
}: {
  percent: number;
  invertColors?: boolean;
}) {
  // A loss that rounds to 0.00 shows as +0.00, not -0.00
  const isGain = percent >= 0 || Math.abs(percent) < 0.005;
  return (
    <span
      className={cn(
        "text-xl font-semibold",
        isGain !== invertColors ? "text-profit" : "text-loss",
      )}
    >
      ({formatPercent(isGain ? Math.abs(percent) : percent, true)})
    </span>
  );
}

function ProfitLossCard({
  profitLoss,
  profitLossPercent,
  currency,
  isLoading,
  hasHoldings,
  title: titleOverride,
  note = null,
  invertColors = false,
}: ProfitLossCardProps) {
  const t = useTranslations("dashboard.section");
  const title = titleOverride ?? t("profitLoss");
  if (isLoading) {
    return <KPICardSkeleton title={title} />;
  }

  const hasData = hasHoldings && profitLoss !== null;
  const isProfit = (profitLoss ?? 0) >= 0;

  const formattedValue = hasData
    ? formatCurrency(profitLoss!, currency, { showSign: true })
    : null;


  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          {hasData ? (
            isProfit ? (
              <TrendingUp className="h-4 w-4" />
            ) : (
              <TrendingDown className="h-4 w-4" />
            )
          ) : (
            <Minus className="h-4 w-4" />
          )}
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {hasData ? (
          <>
            <div className="flex items-baseline gap-2 flex-wrap">
              <span
                className={cn(
                  "text-3xl font-bold",
                  isProfit !== invertColors ? "text-profit" : "text-loss",
                )}
              >
                {formattedValue}
              </span>
              {profitLossPercent !== null && (
                <SignedPercent
                  percent={profitLossPercent}
                  invertColors={invertColors}
                />
              )}
            </div>
            {note && (
              <p className="text-xs text-muted-foreground mt-1">{note}</p>
            )}
          </>
        ) : (
          <div className="text-muted-foreground text-sm">
            {hasHoldings ? t("addCostData") : t("noHoldings")}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface YTDPerformanceCardProps {
  ytdProfitLoss: number | null;
  ytdProfitLossPercent: number | null;
  /** First known value when there is none at 1 Jan */
  trackingSince: number | null;
  /** Some values are incomplete (a missing price, a partly failed sync) */
  partial: boolean;
  currency: InvestmentCurrency;
  isLoading: boolean;
  hasHoldings: boolean;
  title: string;
  /** A rise is bad (liabilities) */
  invertColors?: boolean;
}

function YTDPerformanceCard({
  ytdProfitLoss,
  ytdProfitLossPercent,
  trackingSince,
  partial,
  currency,
  isLoading,
  hasHoldings,
  title,
  invertColors = false,
}: YTDPerformanceCardProps) {
  const t = useTranslations("dashboard.section");
  const format = useFormatter();
  if (isLoading) {
    return <KPICardSkeleton title={title} />;
  }

  const hasData = hasHoldings && ytdProfitLoss !== null;
  const isProfit = (ytdProfitLoss ?? 0) >= 0;

  const formattedValue = hasData
    ? formatCurrency(ytdProfitLoss!, currency, { showSign: true })
    : null;


  // 1 January of the current year, for "Since …". A calendar date, so it is
  // built at UTC midnight and formatted with the UTC-pinned dateOnly format;
  // the configured time zone could otherwise shift it to 31 December.
  const yearStart = format.dateTime(
    Date.UTC(new Date().getFullYear(), 0, 1),
    "dateOnly",
  );

  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          {hasData ? (
            isProfit ? (
              <TrendingUp className="h-4 w-4" />
            ) : (
              <TrendingDown className="h-4 w-4" />
            )
          ) : (
            <Minus className="h-4 w-4" />
          )}
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {hasData ? (
          <>
            <div className="flex items-baseline gap-2 flex-wrap">
              <span
                className={cn(
                  "text-3xl font-bold",
                  isProfit !== invertColors ? "text-profit" : "text-loss",
                )}
              >
                {formattedValue}
              </span>
              {ytdProfitLossPercent !== null && (
                <SignedPercent
                  percent={ytdProfitLossPercent}
                  invertColors={invertColors}
                />
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {partial
                ? t("sincePartial", { date: yearStart })
                : t("since", { date: yearStart })}
            </p>
          </>
        ) : (
          <div className="text-muted-foreground text-sm">
            {!hasHoldings
              ? t("noHoldings")
              : trackingSince !== null
                ? t("trackedSince", {
                    date: format.dateTime(trackingSince, "date"),
                  })
                : t("noDataThisYear")}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface ShareCardProps {
  title: string;
  /** The part and the whole it is a share of; no share without a whole */
  value: number;
  total: number;
  /** Under the share, given the share in percent */
  caption: (percent: number) => string;
  /** In place of the share when there is no whole */
  emptyLabel: string;
  isLoading: boolean;
}

/** A share of a whole: cash of the portfolio, a subcategory of its category. */
function ShareCard({
  title,
  value,
  total,
  caption,
  emptyLabel,
  isLoading,
}: ShareCardProps) {
  if (isLoading) {
    return <KPICardSkeleton title={title} />;
  }
  // A share of a whole is only meaningful for a positive part (a net
  // short options book has none)
  const percent = total > 0 && value >= 0 ? (value / total) * 100 : null;

  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          <PieChart className="h-4 w-4" />
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {percent !== null ? (
          <>
            <span className="text-3xl font-bold">
              {formatPercent(percent, false, 1, 1)}
            </span>
            <p className="text-xs text-muted-foreground mt-1">
              {caption(percent)}
            </p>
          </>
        ) : (
          <div className="text-muted-foreground text-sm">{emptyLabel}</div>
        )}
      </CardContent>
    </Card>
  );
}

interface AccountsCountCardProps {
  accountsCount: number;
  isLoading: boolean;
}

function AccountsCountCard({
  accountsCount,
  isLoading,
}: AccountsCountCardProps) {
  const t = useTranslations("dashboard.section");
  if (isLoading) {
    return <KPICardSkeleton title={t("activeAccounts")} />;
  }

  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          <Building2 className="h-4 w-4" />
          {t("activeAccounts")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <span className="text-3xl font-bold">{accountsCount}</span>
        <p className="text-xs text-muted-foreground mt-1">
          {t("accountsLinked", { count: accountsCount })}
        </p>
      </CardContent>
    </Card>
  );
}

// ═══════════════════════════════════════════════════════════════
// Main Component
// ═══════════════════════════════════════════════════════════════

export function InvestmentDashboardSection({
  category,
  summary,
  currency: currencyOverride,
  isLoading = false,
  showTopHoldings = true,
  maxHoldingsPerSubcategory = 3,
  kpiCards = STANDARD_KPI_CARDS,
  totalPortfolioAssets = 0,
  subcategoryScope,
  customKPICards,
  customContentBelowKPIs,
  customAllocationChart,
  customPerformanceChart,
  customContentBelowCharts,
  customHoldingsSection,
  performanceChartTitle,
  showBenchmark = false,
  invertColors = category === "liabilities",
  className,
}: InvestmentDashboardSectionProps) {
  const t = useTranslations("dashboard.section");
  const tCategories = useTranslations("categories");
  const format = useFormatter();
  // The summary hooks return their figures in the display currency
  const displayCurrency = useDisplayCurrency().currency;
  const currency = currencyOverride ?? displayCurrency;
  // ─────────────────────────────────────────────────────────────
  // Performance Calculations
  // ─────────────────────────────────────────────────────────────

  // YTD of the category (or the subcategory in scope) from the one
  // performance entry point: the resolver values sources with a price feed
  // (vault metals) continuously and the rest from snapshots (hybrid), so no
  // preset picks a strategy
  const subcategory = subcategoryScope?.subcategory;
  const needsYTD = kpiCards.some((c) => c.type === "ytd-performance");
  const categoryYTD = useCategoryYTD(category, {
    enabled: needsYTD && !isLoading,
    subcategory,
  });

  // One P/L resolution (holdings cost basis, else the performance since
  // tracking started) for the KPI card
  const holdingsPL = useMemo(
    () =>
      summary
        ? {
            costBasis: summary.totalCost,
            profitLoss: summary.profitLoss,
            profitLossPercent: summary.profitLossPercent,
          }
        : null,
    [summary],
  );
  const plData = useCategoryProfitLoss({
    category,
    subcategory,
    currentValue: summary?.totalValue ?? 0,
    holdings: holdingsPL,
    enabled: !isLoading && (summary?.totalValue ?? 0) > 0,
  });
  const { profitLoss, profitLossPercent, costBasis } = plData;

  // Without a holdings cost basis the card shows the performance since
  // tracking started: a profit only when it is net of known flows
  const sinceTrackingProfit =
    plData.source === "since-tracking" &&
    plData.flowAdjusted &&
    !plData.flowsEstimated;
  const plTitle =
    plData.source !== "since-tracking"
      ? undefined
      : sinceTrackingProfit
        ? t("profitLossSinceTracking")
        : t("changeSinceTracking");
  // A cost-basis P/L covers only the holdings that have a cost basis
  const coveredPercent =
    plData.source === "cost-basis"
      ? partialCoveragePercent(summary?.profitLossCoverage)
      : null;
  const plNote =
    plData.since !== null
      ? t(sinceTrackingProfit ? "sinceNetOfFlows" : "since", {
          date: format.dateTime(plData.since, "date"),
        })
      : coveredPercent !== null
        ? t("coverage", { percent: coveredPercent })
        : null;

  // The chart: the engine's series for the category over the selected
  // range (snapshot categoryBreakdown, the vault at spot), with its cost line.
  // Loaded exactly when that default chart renders: no custom chart given
  // (null or undefined)
  const showsDefaultChart = customPerformanceChart == null;
  const [chartRange, setChartRange] = useState<ChartTimeRange>("3M");
  const chart = useCategoryChartData(
    category,
    TIME_RANGE_LABEL_MAP[chartRange],
    { enabled: !isLoading && showsDefaultChart, subcategory },
  );
  const benchmarkChoice = useBenchmarkChoice();
  const benchmarkOverlay = useBenchmarkOverlay(
    showBenchmark && showsDefaultChart ? benchmarkChoice.choice : "none",
    chart.dataPoints,
  );

  // YTD values for custom cards
  const ytdProfitLoss = categoryYTD.ytdProfitLoss;
  const ytdProfitLossPercent = categoryYTD.ytdProfitLossPercent;

  // P/L loading: only show loading when there ARE holdings and P/L is calculating
  // If there are no holdings, we show "No holdings yet" immediately (not skeleton)
  const hasHoldings = (summary?.totalValue ?? 0) > 0;
  const isPLLoading = isLoading || (hasHoldings && plData.isLoading);

  // Count accounts for cash category. topHoldings is capped per
  // subcategory, so sum the full holdingsCount instead.
  const accountsCount =
    summary?.subcategories.reduce(
      (count, sub) => count + sub.holdingsCount,
      0,
    ) ?? 0;

  // Check if there are holdings to show
  const hasTopHoldings =
    summary?.subcategories.some((s) => s.topHoldings.length > 0) ?? false;

  // ─────────────────────────────────────────────────────────────
  // Render KPI Card
  // ─────────────────────────────────────────────────────────────

  function renderKPICard(config: KPICardConfig, index: number) {
    const key = `kpi-${index}-${config.type}`;

    switch (config.type) {
      case "total-value":
        return (
          <TotalValueCard
            key={key}
            totalValue={summary?.totalValue ?? 0}
            currency={currency}
            isLoading={isLoading}
            title={
              config.title ?? (config.titleKey && t(config.titleKey))
            }
            icon={config.icon}
          />
        );

      case "profit-loss":
        return (
          <ProfitLossCard
            key={key}
            profitLoss={profitLoss}
            profitLossPercent={profitLossPercent}
            currency={currency}
            isLoading={isPLLoading}
            hasHoldings={hasHoldings}
            title={
              config.title ??
              (config.titleKey ? t(config.titleKey) : plTitle)
            }
            note={plNote}
            invertColors={invertColors}
          />
        );

      case "ytd-performance":
        return (
          <YTDPerformanceCard
            key={key}
            ytdProfitLoss={categoryYTD.ytdProfitLoss}
            ytdProfitLossPercent={categoryYTD.ytdProfitLossPercent}
            trackingSince={categoryYTD.trackingSince}
            partial={categoryYTD.partial}
            currency={currency}
            isLoading={isLoading || (hasHoldings && categoryYTD.isLoading)}
            hasHoldings={hasHoldings}
            title={
              config.title ??
              t(
                config.titleKey ??
                  ytdTitleKey(
                    categoryYTD.flowAdjusted,
                    categoryYTD.flowsEstimated,
                  ),
              )
            }
            invertColors={invertColors}
          />
        );

      case "portfolio-allocation":
        return (
          <ShareCard
            key={key}
            title={t("portfolioAllocation")}
            value={summary?.totalValue ?? 0}
            total={totalPortfolioAssets}
            caption={(percent) =>
              percent > 25
                ? t("highCash")
                : percent < 5
                  ? t("lowCash")
                  : t("ofTotalPortfolio")
            }
            emptyLabel={t("addAssets")}
            isLoading={isLoading}
          />
        );

      case "category-share":
        return (
          <ShareCard
            key={key}
            title={t("categoryShare")}
            value={summary?.totalValue ?? 0}
            total={subcategoryScope?.categoryValue ?? 0}
            caption={() =>
              t("ofCategory", { category: tCategories(`${category}.name`) })
            }
            emptyLabel={t("noHoldings")}
            isLoading={isLoading}
          />
        );

      case "accounts-count":
        return (
          <AccountsCountCard
            key={key}
            accountsCount={accountsCount}
            isLoading={isLoading}
          />
        );

      case "custom":
        if (config.render) {
          return (
            <div key={key}>
              {config.render({
                summary,
                currency,
                isLoading,
                totalPortfolioAssets,
                profitLoss,
                profitLossPercent,
                ytdProfitLoss,
                ytdProfitLossPercent,
                costBasis,
              })}
            </div>
          );
        }
        return null;

      default:
        return null;
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Render
  // ─────────────────────────────────────────────────────────────

  return (
    <div className={cn("space-y-4", className)}>
      {/* Row 1: KPI Cards */}
      {customKPICards ?? (
        <div
          className={cn(
            "grid grid-cols-1 gap-4",
            kpiCards.length === 4
              ? "md:grid-cols-2 lg:grid-cols-4"
              : "md:grid-cols-3",
          )}
        >
          {kpiCards.map((config, index) => renderKPICard(config, index))}
        </div>
      )}

      {/* Optional: Custom content below the KPI cards (e.g., insights) */}
      {customContentBelowKPIs}

      {/* Row 2: Charts */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {customAllocationChart ?? (
          <CategoryAllocationChart
            subcategories={summary?.subcategories ?? []}
            isLoading={isLoading}
          />
        )}
        {showsDefaultChart ? (
          <CategoryPerformanceChart
            dataPoints={chart.dataPoints}
            timeRange={chartRange}
            onTimeRangeChange={setChartRange}
            partial={chart.partial}
            currency={chart.currency}
            isLoading={isLoading || chart.isLoading}
            title={performanceChartTitle}
            emptyHint={
              hasHoldings ? t("historyHint") : undefined
            }
            benchmark={
              showBenchmark
                ? {
                    choice: benchmarkChoice.choice,
                    onChoiceChange: benchmarkChoice.setChoice,
                    overlay: benchmarkOverlay,
                  }
                : undefined
            }
          />
        ) : (
          customPerformanceChart
        )}
      </div>

      {/* Optional: Custom content below charts (e.g., metal type cards) */}
      {customContentBelowCharts}

      {/* Row 3: Largest Holdings (only shown when there are holdings) */}
      {showTopHoldings &&
        hasTopHoldings &&
        (customHoldingsSection ?? (
          <TopHoldingsList
            subcategories={summary?.subcategories ?? []}
            currency={currency}
            maxHoldingsPerSubcategory={maxHoldingsPerSubcategory}
            isLoading={isLoading}
          />
        ))}
    </div>
  );
}
