/**
 * The dividends of a stock or ETF subcategory page (ENG-378), in the
 * display currency: received over the last twelve months (the
 * subcategory's dividend activity), the forward twelve-month estimate
 * (units × Yahoo's annual rate, convex/securityMetadata.ts) and the
 * dividends coming up. The maths is services/portfolio/dividends.ts;
 * both reads are team-aware and shared with the Activity and Costs tabs.
 */

import { useMemo } from "react";
import type { InvestmentCurrency } from "@/lib/types/investments";
import { todayLocalISO } from "@/lib/utils/date";
import {
  forwardIncome,
  trailingDividends,
  upcomingDividends,
  type ForwardIncome,
  type TrailingDividends,
  type UpcomingDividend,
} from "@/../services/portfolio/dividends";
import type { ActivitySubcategory } from "@/../services/portfolio/activity";
import { useEquitiesActivity } from "./activity";
import { useDisplayCurrency } from "./displayCurrency";
import { usePositionMetadata } from "./securityMetadata";
import type { SubcategoryPosition } from "./subcategorySummary";

export interface SubcategoryDividends {
  received: TrailingDividends;
  forward: ForwardIncome;
  /** Soonest first; one row per security, its positions' amounts summed */
  upcoming: UpcomingDividend[];
  currency: InvestmentCurrency;
  isLoading: boolean;
}

export function useSubcategoryDividends(
  subcategory: ActivitySubcategory,
  positions: readonly SubcategoryPosition[],
  positionsLoading: boolean,
): SubcategoryDividends {
  const activity = useEquitiesActivity(subcategory);
  const { byHoldingId, isLoading: metadataLoading } = usePositionMetadata();
  const display = useDisplayCurrency();
  const { fromEurNullable } = display;

  const received = useMemo(
    () => trailingDividends(activity.rows, todayLocalISO(), (row) => row.amountDisplay),
    [activity.rows],
  );

  const { forward, upcoming } = useMemo(() => {
    const income = forwardIncome(
      positions.map((p) => ({
        value: p.valueInBaseCurrency,
        annual: fromEurNullable(byHoldingId.get(p._id)?.annualDividendBase),
      })),
    );
    // One event per security: the same one at two brokers is one dividend
    const events = new Map<string, Parameters<typeof upcomingDividends>[0][number]>();
    for (const p of positions) {
      const m = byHoldingId.get(p._id);
      if (!m || (!m.exDividendDate && !m.dividendPayDate)) continue;
      const amount = fromEurNullable(m.nextDividendBase);
      const seen = events.get(m.key);
      if (seen) {
        seen.amount = seen.amount !== null && amount !== null ? seen.amount + amount : null;
        continue;
      }
      events.set(m.key, {
        id: m.key,
        name: m.name ?? p.name ?? p.symbol,
        symbol: p.symbol,
        exDividendDate: m.exDividendDate,
        payDate: m.dividendPayDate,
        amount,
      });
    }
    return {
      forward: income,
      upcoming: upcomingDividends([...events.values()], todayLocalISO()),
    };
  }, [positions, byHoldingId, fromEurNullable]);

  return {
    received,
    forward,
    upcoming,
    currency: display.currency,
    isLoading: activity.isLoading || metadataLoading || positionsLoading || display.isLoading,
  };
}
