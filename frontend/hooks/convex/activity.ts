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
import { normalizeCurrency } from "@/../services/finance/currency";
import type {
  ActivityRow,
  ActivitySubcategory,
} from "@/../services/portfolio/activity";
import { useDisplayCurrency } from "./displayCurrency";
import {
  ACTIVITY_PAGE_SIZE,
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
  /** Reads the next page; absent when every row is loaded (or the list is not paged) */
  loadMore?: () => void;
  /** The next page is being read */
  isLoadingMore?: boolean;
}

const nullableFromEur = (amount: number | null | undefined, rate: number) =>
  amount == null ? null : fromEur(amount, rate);

/**
 * Whether an amount stored in `currency` is in the display currency
 * already: then the native amount is shown as it is, never round-tripped
 * through EUR at the rate of its date and back at the latest rate (which
 * would show 100 USD as another USD figure), as the metals ledger does
 * (services/finance/metalsLedger.ts).
 */
function inDisplayCurrency(currency: string, displayCode: string): boolean {
  const normalized = normalizeCurrency(currency);
  return normalized !== null && normalized.divisor === 1 && normalized.code === displayCode;
}

/**
 * The equities activity of a subcategory (all equities when absent), a
 * page at a time (ENG-401): `loadMore` reads the next ACTIVITY_PAGE_SIZE
 * rows.
 */
export function useEquitiesActivity(
  subcategory?: ActivitySubcategory,
): ActivityResult<DisplayActivityRow> {
  const result = useEquitiesTransactionsQuery(subcategory ? { subcategory } : {});
  const display = useDisplayCurrency();
  const { unitsPerEur, code } = display;
  const loaded = result?.results;
  const firstPageLoading = !result || result.status === "LoadingFirstPage";
  const rows = useMemo(
    () =>
      display.isLoading || !loaded
        ? []
        : loaded.map((row) => {
            const native = inDisplayCurrency(row.currency, code);
            return {
              ...row,
              amountDisplay: native
                ? row.amount
                : nullableFromEur(row.amountBase, unitsPerEur),
              feeDisplay: native
                ? (row.fee ?? null)
                : nullableFromEur(row.feeBase, unitsPerEur),
            };
          }),
    [loaded, display.isLoading, unitsPerEur, code],
  );
  const loadMore = result?.loadMore;
  const canLoadMore = result?.status === "CanLoadMore";
  return {
    rows,
    currency: display.currency,
    isLoading: firstPageLoading || display.isLoading,
    loadMore: canLoadMore && loadMore ? () => loadMore(ACTIVITY_PAGE_SIZE) : undefined,
    isLoadingMore: result?.status === "LoadingMore",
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
  const { unitsPerEur, code } = display;
  const rows = useMemo(() => {
    if (display.isLoading || !result) return [];
    return result
      .flatMap((asset, i) => {
        const native = inDisplayCurrency(asset.currency, code);
        return asset.valuations.map((v): DisplayValuationRow => ({
          id: `${i}:${v.date}`,
          type: "valuation",
          assetName: asset.name,
          date: v.date,
          value: v.value,
          change: v.change,
          currency: asset.currency,
          valueDisplay: native ? v.value : nullableFromEur(v.valueBase, unitsPerEur),
          changeDisplay: native ? v.change : nullableFromEur(v.changeBase, unitsPerEur),
          // Set on a team's rows only (teamViews.getManualValuationHistory)
          owner: (asset as { owner?: RowOwner }).owner,
        }));
      })
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }, [result, display.isLoading, unitsPerEur, code]);
  return {
    rows,
    currency: display.currency,
    isLoading: enabled && (result === undefined || display.isLoading),
  };
}
