/**
 * The Activity tab of a subcategory page (ENG-349), in the display
 * currency. The server returns each row's native amount and that amount
 * in EUR at the rate of its date (categories.getEquitiesTransactions,
 * manualAssets.valuationHistory); these hooks take the EUR figure into the
 * display currency at the display rate of that same date, so a row is at
 * one day's rates throughout (displayCurrency.ts datedAmountInDisplay),
 * and keep the native amounts as they are.
 */

import { useMemo, useState } from "react";
import type { InvestmentCurrency } from "@/lib/types/investments";
import { datedAmountInDisplay } from "@/../services/finance/displayCurrency";
import type {
  ActivityRow,
  ActivitySubcategory,
} from "@/../services/portfolio/activity";
import { useDisplayCurrency, useDisplayRateHistory } from "./displayCurrency";
import {
  ACTIVITY_PAGE_SIZE,
  useEquitiesTransactionsQuery,
  useManualValuationHistoryQuery,
} from "./workspace";
import type { RowOwner } from "@/convex/teamViews";

/** An activity row with its EUR amounts in the display currency. */
export interface DisplayActivityRow extends ActivityRow {
  /** The amount in the display currency at its date's rates; null without a rate */
  amountDisplay: number | null;
  feeDisplay: number | null;
  /** Whose row it is, in a team workspace */
  owner?: RowOwner | null;
}

export interface ActivityResult<T> {
  rows: T[];
  currency: InvestmentCurrency;
  isLoading: boolean;
  /** Reads the next page; absent when every row is loaded (or the list is not paged) */
  loadMore?: () => void;
  /** The next page is being read */
  isLoadingMore?: boolean;
}

/** The earliest readable date of some rows (ms), for the rate history. */
function earliest(dates: readonly (string | null)[]): number | undefined {
  let min: number | undefined;
  for (const date of dates) {
    const time = date ? Date.parse(date) : NaN;
    if (Number.isFinite(time) && (min === undefined || time < min)) min = time;
  }
  return min;
}

/**
 * The equities activity of a subcategory (all equities when absent), a
 * page at a time (ENG-401): `loadMore` reads the next ACTIVITY_PAGE_SIZE
 * rows. Nothing is read when `enabled` is false.
 */
export function useEquitiesActivity(
  subcategory?: ActivitySubcategory,
  enabled = true,
): ActivityResult<DisplayActivityRow> {
  const result = useEquitiesTransactionsQuery(
    enabled ? (subcategory ? { subcategory } : {}) : "skip",
  );
  const display = useDisplayCurrency();
  const history = useDisplayRateHistory(
    useMemo(
      () => earliest((result?.results ?? []).map((row) => row.date)),
      [result?.results],
    ),
  );
  const { unitsPerEur, code } = display;
  const { rateOn } = history;
  const loaded = result?.results;
  const firstPageLoading = !result || result.status === "LoadingFirstPage";
  const isLoading = firstPageLoading || display.isLoading || history.isLoading;
  const rows = useMemo(
    () =>
      isLoading || !loaded
        ? []
        : loaded.map((row) => ({
            ...row,
            amountDisplay: datedAmountInDisplay(
              { native: row.amount, currency: row.currency, base: row.amountBase },
              row.date,
              code,
              rateOn,
              unitsPerEur,
            ),
            feeDisplay: datedAmountInDisplay(
              { native: row.fee, currency: row.currency, base: row.feeBase },
              row.date,
              code,
              rateOn,
              unitsPerEur,
            ),
          })),
    [loaded, isLoading, rateOn, unitsPerEur, code],
  );
  // A later page with older rows moves the rate history's start back,
  // which re-reads the rates: keep the rows shown until they arrive rather
  // than blanking the table (the reload reads as loading more)
  const [shown, setShown] = useState<DisplayActivityRow[]>([]);
  if (!isLoading && shown !== rows) setShown(rows);
  else if (firstPageLoading && shown.length > 0) setShown([]);
  const reloadingRates = isLoading && !firstPageLoading && shown.length > 0;
  const loadMore = result?.loadMore;
  const canLoadMore = result?.status === "CanLoadMore";
  return {
    rows: reloadingRates ? shown : rows,
    currency: display.currency,
    isLoading: enabled && isLoading && !reloadingRates,
    loadMore: canLoadMore && loadMore ? () => loadMore(ACTIVITY_PAGE_SIZE) : undefined,
    isLoadingMore: result?.status === "LoadingMore" || reloadingRates,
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
  const history = useDisplayRateHistory(
    useMemo(
      () => earliest((result ?? []).flatMap((a) => a.valuations.map((v) => v.date))),
      [result],
    ),
  );
  const { unitsPerEur, code } = display;
  const { rateOn } = history;
  const loading = result === undefined || display.isLoading || history.isLoading;
  const rows = useMemo(() => {
    if (loading || !result) return [];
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
          valueDisplay: datedAmountInDisplay(
            { native: v.value, currency: asset.currency, base: v.valueBase },
            v.date,
            code,
            rateOn,
            unitsPerEur,
          ),
          changeDisplay: datedAmountInDisplay(
            { native: v.change, currency: asset.currency, base: v.changeBase },
            v.date,
            code,
            rateOn,
            unitsPerEur,
          ),
          // Set on a team's rows only (teamViews.getManualValuationHistory)
          owner: (asset as { owner?: RowOwner }).owner,
        })),
      )
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }, [result, loading, rateOn, unitsPerEur, code]);
  return {
    rows,
    currency: display.currency,
    isLoading: enabled && loading,
  };
}
