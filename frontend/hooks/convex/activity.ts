/**
 * The Activity tab of a subcategory page (ENG-349), in the display
 * currency. The server returns each row's native amount and that amount
 * in EUR at the rate of its date (categories.getEquitiesTransactions,
 * manualAssets.valuationHistory); these hooks convert the EUR figures
 * once at the latest display rate, like every other point-in-time figure
 * (displayCurrency.ts), and keep the native amounts as they are.
 */

import { useMemo } from "react";
import type { InvestmentCurrency } from "@/lib/types/investments";
import { fromEur } from "@/../services/finance/displayCurrency";
import type {
  ActivityRow,
  ActivitySubcategory,
} from "@/../services/portfolio/activity";
import { useDisplayCurrency } from "./displayCurrency";
import {
  useEquitiesTransactionsQuery,
  useManualValuationHistoryQuery,
} from "./workspace";
import type { RowOwner } from "@/convex/teamViews";

/** An activity row with its EUR amounts in the display currency. */
export interface DisplayActivityRow extends ActivityRow {
  /** `amountBase` in the display currency; null without a rate */
  amountDisplay: number | null;
  feeDisplay: number | null;
  /** Whose row it is, in a team workspace */
  owner?: RowOwner | null;
}

export interface ActivityResult<T> {
  rows: T[];
  currency: InvestmentCurrency;
  isLoading: boolean;
}

const nullableFromEur = (amount: number | null | undefined, rate: number) =>
  amount == null ? null : fromEur(amount, rate);

/** The equities activity of a subcategory (all equities when absent). */
export function useEquitiesActivity(
  subcategory?: ActivitySubcategory,
): ActivityResult<DisplayActivityRow> {
  const result = useEquitiesTransactionsQuery(subcategory ? { subcategory } : {});
  const display = useDisplayCurrency();
  const { unitsPerEur } = display;
  const rows = useMemo(
    () =>
      display.isLoading || !result
        ? []
        : result.map((row) => ({
            ...row,
            amountDisplay: nullableFromEur(row.amountBase, unitsPerEur),
            feeDisplay: nullableFromEur(row.feeBase, unitsPerEur),
          })),
    [result, display.isLoading, unitsPerEur],
  );
  return {
    rows,
    currency: display.currency,
    isLoading: result === undefined || display.isLoading,
  };
}

/** One valuation of a manual asset, in its own and the display currency. */
export interface DisplayValuationRow {
  id: string;
  /** One kind of row: the list's type filter is off for valuations */
  type: "valuation";
  assetName: string;
  date: string;
  value: number;
  change: number | null;
  currency: string;
  valueDisplay: number | null;
  changeDisplay: number | null;
  owner?: RowOwner | null;
}

/**
 * The valuations of the manual assets of a subcategory, newest first
 * across assets; nothing is read when `enabled` is false.
 */
export function useManualValuationActivity(
  category: string,
  subcategory: string,
  enabled: boolean,
): ActivityResult<DisplayValuationRow> {
  const result = useManualValuationHistoryQuery(
    enabled ? { category, subcategory } : "skip",
  );
  const display = useDisplayCurrency();
  const { unitsPerEur } = display;
  const rows = useMemo(() => {
    if (display.isLoading || !result) return [];
    return result
      .flatMap((asset, i) =>
        asset.valuations.map((v): DisplayValuationRow => ({
          id: `${i}:${v.date}`,
          type: "valuation",
          assetName: asset.name,
          date: v.date,
          value: v.value,
          change: v.change,
          currency: asset.currency,
          valueDisplay: nullableFromEur(v.valueBase, unitsPerEur),
          changeDisplay: nullableFromEur(v.changeBase, unitsPerEur),
          // Set on a team's rows only (teamViews.getManualValuationHistory)
          owner: (asset as { owner?: RowOwner }).owner,
        })),
      )
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }, [result, display.isLoading, unitsPerEur]);
  return {
    rows,
    currency: display.currency,
    isLoading: enabled && (result === undefined || display.isLoading),
  };
}
