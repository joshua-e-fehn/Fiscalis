/**
 * Cash & Money Market Category Summary Hook
 *
 * Aggregates data from all cash subcategories (bank accounts, money market, CDs, etc.)
 * to provide a unified summary for the category dashboard.
 *
 * Uses real data from Plaid bank accounts and broker cash positions via classification.
 */

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { useCashHoldingsQuery } from "./workspace";
import {
  CategorySummary,
  SubcategoryData,
  Holding,
  InvestmentCurrency,
} from "@/lib/types/investments";
import {
  cashSubcategoryUI,
  makeSubcategoryBase,
} from "@/lib/config/categoryUI";
import {
  bankAccountValue,
  brokerAccountCash as accountCash,
  positionValue,
} from "@/../services/portfolio/categorySummary";
import { bankCashLabel, brokerPositionCashLabel } from "@/../services/portfolio/cashHoldingLabels";
import { categorySummaryInCurrency } from "@/../services/finance/displayCurrency";
import { useDisplayCurrency } from "./displayCurrency";
import { toTopHoldingRows } from "./categorySummary";

/**
 * Hook to get the cash category summary, in the display currency
 * (`currency`) at the latest rate
 */
export function useCashSummary(): {
  summary: CategorySummary | null;
  currency: InvestmentCurrency;
  isLoading: boolean;
} {
  // Fetch real cash data from Convex
  const cashData = useCashHoldingsQuery();
  const display = useDisplayCurrency();
  const { unitsPerEur } = display;
  const t = useTranslations("dashboard.cashHoldings");

  const isLoading = cashData === undefined || display.isLoading;

  const summary = useMemo<CategorySummary | null>(() => {
    // Null if not authenticated, or until the data and the rate are known
    if (cashData == null || display.isLoading) return null;

    const {
      bankAccounts,
      brokerCash,
      brokerAccountCash,
      manualHoldings,
      summary: dataSummary,
    } = cashData;
    const bySubcategory = dataSummary.bySubcategory;

    // Helper to get top holdings for a subcategory
    const getTopHoldingsForSubcategory = (
      subcategory: string,
      limit: number = 3,
    ): Holding[] => {
      const holdings: Holding[] = [];

      // Every value is in EUR, as the server totals are (an amount
      // without a base value counts as 0 there too); the summary is
      // converted as a whole below

      // Add bank accounts matching this subcategory
      bankAccounts
        .filter((acc) => acc.investmentSubcategory === subcategory)
        .sort((a, b) => bankAccountValue(b) - bankAccountValue(a))
        .slice(0, limit)
        .forEach((acc) => {
          const value = bankAccountValue(acc);
          holdings.push({
            id: acc._id,
            name: bankCashLabel(
              acc,
              t(subcategory === "savings-accounts" ? "savingsAccount" : "bankAccount"),
            ),
            subcategoryId: subcategory,
            value,
            costBasis: null,
            profitLoss: null,
            profitLossPercent: null,
            allocationPercent:
              dataSummary.totalValue > 0
                ? (value / dataSummary.totalValue) * 100
                : 0,
            institutionName: acc.institutionName ?? undefined,
          });
        });

      const positionFallback = t(
        subcategory === "forex"
          ? "currencyBalance"
          : subcategory === "savings-accounts"
            ? "savingsBalance"
            : "cashPosition",
      );

      // Add broker cash positions matching this subcategory
      brokerCash
        .filter((pos) => pos.investmentSubcategory === subcategory)
        .sort((a, b) => positionValue(b) - positionValue(a))
        .slice(0, limit - holdings.length)
        .forEach((pos) => {
          const value = positionValue(pos);
          holdings.push({
            id: pos._id,
            name: brokerPositionCashLabel(
              {
                name: pos.name,
                symbol: pos.symbol,
                accountName:
                  pos.accountName === pos.institutionName ? undefined : pos.accountName,
              },
              positionFallback,
            ),
            institutionName: pos.institutionName,
            subcategoryId: subcategory,
            value,
            costBasis: null,
            profitLoss: null,
            profitLossPercent: null,
            allocationPercent:
              dataSummary.totalValue > 0
                ? (value / dataSummary.totalValue) * 100
                : 0,
          });
        });

      // Add broker account cash for "broker-cash" subcategory: the EUR
      // amount the server counted (brokerAccountCash), never the balance
      if (subcategory === "broker-cash" && brokerAccountCash) {
        [...brokerAccountCash]
          .sort((a, b) => accountCash(b) - accountCash(a))
          .slice(0, limit - holdings.length)
          .forEach((acc) => {
            const value = accountCash(acc);
            holdings.push({
              id: acc._id,
              name: t("brokerCash", {
                account: acc.institutionName || acc.name,
              }),
              subcategoryId: subcategory,
              value,
              costBasis: null,
              profitLoss: null,
              profitLossPercent: null,
              allocationPercent:
                dataSummary.totalValue > 0
                  ? (value / dataSummary.totalValue) * 100
                  : 0,
            });
          });
      }

      // Add manual assets (treasury bills) matching this subcategory
      holdings.push(
        ...toTopHoldingRows(
          manualHoldings.filter((h) => h.subcategory === subcategory),
          subcategory,
          dataSummary.totalValue,
          limit - holdings.length,
        ),
      );

      return holdings.slice(0, limit);
    };

    // Build subcategories array with real data from centralized config
    const subcategories: SubcategoryData[] = [];

    for (const [slug, meta] of Object.entries(cashSubcategoryUI)) {
      const data = bySubcategory[slug] ?? { count: 0, total: 0 };
      subcategories.push({
        ...makeSubcategoryBase(slug, meta),
        totalValue: data.total,
        topHoldings: getTopHoldingsForSubcategory(slug),
        holdingsCount: data.count,
        implemented: true,
      });
    }

    // Calculate totals
    const totalValue = dataSummary.totalValue;

    return categorySummaryInCurrency(
      {
        totalValue,
        totalCost: null,
        profitLoss: null,
        profitLossPercent: null,
        ytdProfitLoss: null,
        ytdProfitLossPercent: null,
        valueAtYearStart: null,
        subcategories,
      },
      unitsPerEur,
    );
  }, [cashData, display.isLoading, unitsPerEur, t]);

  return {
    summary,
    currency: display.currency,
    isLoading,
  };
}
