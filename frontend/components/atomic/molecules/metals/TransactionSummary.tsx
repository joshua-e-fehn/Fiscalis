"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { formatCurrency } from "@/lib/utils/currency";
import type { ActivitySummaryItem } from "@/components/atomic/molecules/activity";
import { Transaction } from "./TransactionRow";
import { useDisplayCurrency } from "@/hooks/convex/displayCurrency";
import type { InvestmentCurrency } from "@/lib/types/investments";
import {
  transactionTotals,
  ledgerUnitsPerEur,
} from "@/../services/finance/metalsLedger";
import type { SpotExchangeRates } from "@/../services/finance/metals";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Wallet,
  TrendingUp,
  TrendingDown,
} from "lucide-react";

interface TransactionSummaryOptions {
  /**
   * The currency of the totals and of the P/L figures; defaults to the
   * display currency (useDisplayCurrency)
   */
  displayCurrency?: InvestmentCurrency;
  /**
   * The rates the spot prices are served with: older rows without an EUR
   * price convert from USD/CHF at them. The display currency converts at
   * its own latest rate.
   */
  exchangeRates?: SpotExchangeRates | null;
  /**
   * P/L of the whole vault, independent of the list's filters, already in
   * `displayCurrency`: realized per item from its unfiltered ledger at
   * average cost (MetalsSummary)
   */
  realizedPL?: number | null;
  unrealizedPL?: number | null;
  totalPL?: number | null;
}

/**
 * The metals ledger's summary strip for the generic ActivityList (ENG-401):
 * called with the transactions the list's filters leave, it gives the
 * bought / sold / net cash-flow totals of those (in the display currency,
 * services/finance/metalsLedger.ts transactionTotals) and the vault's
 * realized, unrealized and total P/L. Null until the display rate is
 * known, so no figure is shown at a wrong rate.
 */
export function useTransactionSummary({
  displayCurrency,
  exchangeRates,
  realizedPL = null,
  unrealizedPL = null,
  totalPL = null,
}: TransactionSummaryOptions) {
  const t = useTranslations("metals.transactions.summary");
  const display = useDisplayCurrency();
  const currency = displayCurrency ?? display.currency;
  const rateCode = display.code;
  const rateUnitsPerEur = display.unitsPerEur;
  const ready = !display.isLoading;

  const summary = useCallback(
    (transactions: readonly Transaction[]): ActivitySummaryItem[] => {
      const rates = ledgerUnitsPerEur(exchangeRates, {
        code: rateCode,
        unitsPerEur: rateUnitsPerEur,
      });
      const totals = transactionTotals(transactions, currency, rates);
      const cashFlow = totals.totalBought - totals.totalSold;
      // Left out of the totals: no rate into the display currency, or no price
      const leftOut = totals.notConverted + totals.unknownCost;
      const isNetOutflow = cashFlow >= 0;
      const cashFlowLabel = isNetOutflow ? t("netSpent") : t("netReceived");
      const leftOutCounts = {
        count: leftOut,
        notConverted: totals.notConverted,
        unknownCost: totals.unknownCost,
      };
      const leftOutNote =
        leftOut === 0
          ? null
          : totals.notConverted > 0 && totals.unknownCost > 0
            ? t("leftOutBoth", leftOutCounts)
            : totals.notConverted > 0
              ? t("leftOutNotConverted", leftOutCounts)
              : t("leftOutUnknownCost", leftOutCounts);

      const pl = (
        id: string,
        label: string,
        value: number | null,
        note: string,
        missingNote: string,
      ): ActivitySummaryItem => ({
        id,
        label,
        value:
          value === null ? "--" : formatCurrency(value, currency, { showSign: true }),
        note: value === null ? missingNote : note,
        icon: value !== null && value >= 0 ? TrendingUp : TrendingDown,
        iconClassName: value !== null && value >= 0 ? "text-profit" : "text-loss",
        valueClassName:
          value === null ? "text-muted-foreground" : value >= 0 ? "text-profit" : "text-loss",
      });

      return [
        {
          id: "bought",
          label: t("totalBought"),
          value: formatCurrency(totals.totalBought, currency),
          note: t("count", { count: totals.buyCount }),
          icon: ArrowDownLeft,
          iconClassName: "text-profit",
        },
        {
          id: "sold",
          label: t("totalSold"),
          value: formatCurrency(totals.totalSold, currency),
          note: t("count", { count: totals.sellCount }),
          icon: ArrowUpRight,
          iconClassName: "text-loss",
        },
        {
          id: "cashFlow",
          label: t("netCashFlow"),
          value: formatCurrency(
            isNetOutflow ? -Math.abs(cashFlow) : Math.abs(cashFlow),
            currency,
            { showSign: true },
          ),
          note:
            leftOutNote === null
              ? cashFlowLabel
              : t("withNote", { label: cashFlowLabel, note: leftOutNote }),
          icon: Wallet,
          iconClassName: "text-primary",
          valueClassName: isNetOutflow ? "text-loss" : "text-profit",
        },
        pl("realized", t("realizedPL"), realizedPL, t("realizedNote"), t("noData")),
        pl("unrealized", t("unrealizedPL"), unrealizedPL, t("unrealizedNote"), t("noHoldings")),
        pl("total", t("totalPL"), totalPL, t("totalNote"), t("noData")),
      ];
    },
    [t, currency, exchangeRates, rateCode, rateUnitsPerEur, realizedPL, unrealizedPL, totalPL],
  );

  return ready ? summary : null;
}
