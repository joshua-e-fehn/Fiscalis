/**
 * One subcategory of a category, for a subcategory page
 * (lib/config/subcategoryPages.ts): the category summary narrowed to it,
 * and its positions. Both come from the hooks the category pages use
 * (useCategorySummary, useUnifiedPositions); nothing is summed twice.
 */

import { useMemo } from "react";
import type {
  CategorySummary,
  InvestmentCurrency,
} from "@/lib/types/investments";
import { subcategoryUIByCategory } from "@/lib/config/categoryUI";
import { subcategoryCards, useCategorySummary } from "./categorySummary";
import { useCategoryPositionsQuery, type PositionCategory } from "./workspace";
import { useUnifiedPositions } from "./providers";

/** A position as useUnifiedPositions returns it (display currency). */
export type SubcategoryPosition = ReturnType<
  typeof useUnifiedPositions
>["positions"][number];

const CARDS = Object.fromEntries(
  Object.entries(subcategoryUIByCategory).map(([category, ui]) => [
    category,
    subcategoryCards(ui),
  ]),
) as Record<PositionCategory, ReturnType<typeof subcategoryCards>>;

export interface SubcategorySummaryResult {
  /**
   * The category summary narrowed to the subcategory: its value and P/L
   * and itself as the only subcategory. Its YTD is left null, as on the
   * category summary: InvestmentDashboardSection reads it from the
   * subcategory's history (subcategoryScope).
   */
  summary: CategorySummary | null;
  /** The whole category's value, for the subcategory's share of it */
  categoryValue: number;
  /** The subcategory's positions, largest first */
  positions: SubcategoryPosition[];
  currency: InvestmentCurrency;
  isLoading: boolean;
}

/**
 * @param topHoldings how many of its largest holdings the summary lists
 */
export function useSubcategorySummary(
  category: PositionCategory,
  slug: string,
  topHoldings = 5,
): SubcategorySummaryResult {
  const {
    summary: categorySummary,
    currency,
    isLoading: summaryLoading,
  } = useCategorySummary(
    useCategoryPositionsQuery(category),
    CARDS[category],
    topHoldings,
  );
  const { positions: allPositions, isLoading: positionsLoading } =
    useUnifiedPositions();

  const summary = useMemo<CategorySummary | null>(() => {
    const sub = categorySummary?.subcategories.find((s) => s.id === slug);
    if (!categorySummary || !sub) return null;
    return {
      totalValue: sub.totalValue,
      totalCost: sub.costBasis,
      profitLoss: sub.profitLoss,
      profitLossPercent: sub.profitLossPercent,
      profitLossCoverage: sub.profitLossCoverage ?? null,
      ytdProfitLoss: null,
      ytdProfitLossPercent: null,
      valueAtYearStart: null,
      subcategories: [sub],
    };
  }, [categorySummary, slug]);

  const positions = useMemo(
    () =>
      allPositions
        .filter((p) => p.category === category && p.subcategory === slug)
        .sort((a, b) => b.valueInBaseCurrency - a.valueInBaseCurrency),
    [allPositions, category, slug],
  );

  return {
    summary,
    categoryValue: categorySummary?.totalValue ?? 0,
    positions,
    currency,
    isLoading: summaryLoading || positionsLoading,
  };
}
