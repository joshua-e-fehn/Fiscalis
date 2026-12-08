import { useMemo } from "react";
import { useMutation, useQuery } from "convex/react";
import type { Id } from "@/convex/_generated/dataModel";
import { api } from "@/convex/_generated/api";
import type { CapitalAccountRow } from "@/convex/manualAssets";
import { todayLocalISO } from "@/lib/utils/date";
import {
  capitalAccountMetrics,
  pooledCapitalAccountMetrics,
  scaleCapitalAccountInput,
  type CapitalAccountMetrics,
} from "@/../services/portfolio/privateEquity";
import { useDisplayCurrency } from "./displayCurrency";
import { useInvestmentSettings } from "./investmentSettings";
import { useCapitalAccountsQuery } from "./workspace";

/**
 * Manual assets (convex/manualAssets.ts): property, vehicles, private
 * equity, collectibles and the rest no provider reports. Their values in
 * net worth and the category pages come from the shared loader
 * (portfolio.getUnifiedPositions, categories.get*); these hooks read one
 * asset for the edit form and write them.
 */

/** One manual asset for the edit form; undefined while loading or skipped. */
export function useManualAsset(assetId: Id<"manualAssets"> | undefined) {
  return useQuery(api.manualAssets.get, assetId ? { assetId } : "skip");
}

export function useCreateManualAsset() {
  return useMutation(api.manualAssets.create);
}

export function useUpdateManualAsset() {
  return useMutation(api.manualAssets.update);
}

export function useRemoveManualAsset() {
  return useMutation(api.manualAssets.remove);
}

export function useAddCapitalFlow() {
  return useMutation(api.manualAssets.addCapitalFlow);
}

export function useUpdateCapitalFlow() {
  return useMutation(api.manualAssets.updateCapitalFlow);
}

export function useRemoveCapitalFlow() {
  return useMutation(api.manualAssets.removeCapitalFlow);
}

/** A private-equity asset's capital account, measured, in the display currency. */
export interface CapitalAccountView {
  assetId: Id<"manualAssets">;
  name: string;
  /** The asset's own currency (its flows and valuations as recorded) */
  assetCurrency: string;
  /** Another member's, in a team workspace: read-only */
  owner: { displayName: string | null; isMe: boolean } | null;
  metrics: CapitalAccountMetrics;
  /** Recorded flows, for the list and its edit/delete actions */
  flows: CapitalAccountRow["flows"];
  /** Flows in another currency left out for want of a rate on their date */
  unconvertedFlows: number;
  /**
   * Display-currency units per unit of the asset's currency (today's
   * rate); null without a rate, and the asset is left out of the total
   */
  toDisplay: number | null;
}

/**
 * The private-equity capital accounts (convex/manualAssets.ts
 * getCapitalAccounts, or the team's), each measured
 * (services/portfolio/privateEquity.ts) in the display currency at the
 * latest rate, as net worth values the assets, and the total over those
 * with a rate. Multiples and IRRs do not depend on the currency. A NAV is
 * stale after the viewer's stale-valuation months (ENG-402).
 */
export function useCapitalAccounts() {
  const rows = useCapitalAccountsQuery();
  const display = useDisplayCurrency();
  const { unitsPerEur } = display;
  const { settings, isLoading: settingsLoading } = useInvestmentSettings();
  const staleMonths = settings.staleValuationMonths;

  const result = useMemo(() => {
    if (rows === undefined || display.isLoading || settingsLoading) return null;
    const options = { staleMonths };
    const today = todayLocalISO();
    const scaled = rows.map((row) => {
      const factor = row.eurPerUnit === null ? null : row.eurPerUnit * unitsPerEur;
      const input = scaleCapitalAccountInput(row.account, factor ?? 1);
      return { row, factor, input };
    });
    const accounts: CapitalAccountView[] = scaled.map(({ row, factor, input }) => ({
      assetId: row.assetId,
      name: row.name,
      assetCurrency: row.currency,
      owner: "owner" in row ? (row.owner as CapitalAccountView["owner"]) : null,
      metrics: capitalAccountMetrics(input, today, options),
      flows: row.flows,
      unconvertedFlows: row.unconvertedFlows,
      toDisplay: factor,
    }));
    const total = pooledCapitalAccountMetrics(
      scaled.filter((s) => s.factor !== null).map((s) => s.input),
      today,
      options,
    );
    return { accounts, total };
  }, [rows, display.isLoading, unitsPerEur, settingsLoading, staleMonths]);

  return {
    accounts: result?.accounts ?? [],
    total: result?.total ?? null,
    currency: display.currency,
    /** Months after which a NAV is stale (the viewer's setting) */
    staleMonths,
    isLoading: result === null,
  };
}
