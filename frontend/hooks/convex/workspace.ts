"use client";

/**
 * Workspace-aware reads (ENG-197): the dashboard, category, positions and
 * snapshot hooks call these instead of useQuery. In Personal they read the
 * user's own queries; in a team workspace the matching convex/teamViews.ts
 * query (the read-only aggregate of the team's sharing members, rows with
 * an `owner`). The other query is skipped, so only one runs. While a
 * remembered team is still resolving both are skipped (loading).
 */

import { useQuery, type PaginatedQueryArgs } from "convex/react";
import { usePaginatedQuery } from "convex-helpers/react";
import { api } from "@/convex/_generated/api";
import { useWorkspaceTarget } from "@/providers/workspaceProvider";
import type { FinancialProvider } from "@/lib/types/portfolio";

/** Activity rows read per page (getEquitiesTransactions, getCryptoTransactions). */
export const ACTIVITY_PAGE_SIZE = 100;

/** A team's crypto transactions: none, all loaded (stable, so memos hold). */
const NO_CRYPTO_TRANSACTIONS = {
  results: [],
  status: "Exhausted" as const,
  isLoading: false as const,
  loadMore: () => {},
};

export function useOverviewQuery() {
  const { teamId, pending } = useWorkspaceTarget();
  const personal = useQuery(api.portfolio.getOverview, teamId || pending ? "skip" : {});
  const team = useQuery(api.teamViews.getOverview, teamId ? { teamId } : "skip");
  return pending ? undefined : teamId ? team : personal;
}

type PositionsArgs = {
  limit?: number;
  provider?: FinancialProvider;
};

export function useUnifiedPositionsQuery(args: PositionsArgs) {
  const { teamId, pending } = useWorkspaceTarget();
  const personal = useQuery(api.portfolio.getUnifiedPositions, teamId || pending ? "skip" : args);
  const team = useQuery(
    api.teamViews.getUnifiedPositions,
    teamId ? { ...args, teamId } : "skip",
  );
  return pending ? undefined : teamId ? team : personal;
}

type SnapshotArgs = { limit?: number; since?: number };

export function useSnapshotsQuery(args: SnapshotArgs | "skip") {
  const { teamId, pending } = useWorkspaceTarget();
  const personal = useQuery(
    api.portfolioSnapshots.getSnapshots,
    teamId || pending || args === "skip" ? "skip" : args,
  );
  const team = useQuery(
    api.teamViews.getSnapshots,
    teamId && args !== "skip" ? { ...args, teamId } : "skip",
  );
  return pending ? undefined : teamId ? team : personal;
}

export function useCashHoldingsQuery() {
  const { teamId, pending } = useWorkspaceTarget();
  const personal = useQuery(api.categories.getCashHoldings, teamId || pending ? "skip" : {});
  const team = useQuery(api.teamViews.getCashHoldings, teamId ? { teamId } : "skip");
  return pending ? undefined : teamId ? team : personal;
}

export function useLiabilitiesQuery() {
  const { teamId, pending } = useWorkspaceTarget();
  const personal = useQuery(api.categories.getLiabilities, teamId || pending ? "skip" : {});
  const team = useQuery(api.teamViews.getLiabilities, teamId ? { teamId } : "skip");
  return pending ? undefined : teamId ? team : personal;
}

const CATEGORY_QUERIES = {
  equities: api.categories.getEquities,
  bonds: api.categories.getBonds,
  crypto: api.categories.getCrypto,
  commodities: api.categories.getCommodities,
  "real-estate": api.categories.getRealEstate,
  collectibles: api.categories.getCollectibles,
} as const;

export type PositionCategory = keyof typeof CATEGORY_QUERIES;

/** categories.getEquities / getBonds / ... or the team's view of the category. */
export function useCategoryPositionsQuery(category: PositionCategory) {
  const { teamId, pending } = useWorkspaceTarget();
  const personal = useQuery(CATEGORY_QUERIES[category], teamId || pending ? "skip" : {});
  const team = useQuery(
    api.teamViews.getCategoryPositions,
    teamId ? { teamId, category } : "skip",
  );
  return pending ? undefined : teamId ? team : personal;
}

/** Private-equity capital accounts (manualAssets.getCapitalAccounts), or the team's. */
export function useCapitalAccountsQuery() {
  const { teamId, pending } = useWorkspaceTarget();
  const personal = useQuery(api.manualAssets.getCapitalAccounts, teamId || pending ? "skip" : {});
  const team = useQuery(api.teamViews.getCapitalAccounts, teamId ? { teamId } : "skip");
  return pending ? undefined : teamId ? team : personal;
}

/**
 * Crypto transactions, a page at a time (loadMore reads the next): they
 * are personal only, so a team workspace reads none.
 */
export function useCryptoTransactionsQuery() {
  const { teamId, pending } = useWorkspaceTarget();
  const personal = usePaginatedQuery(
    api.categories.getCryptoTransactions,
    teamId || pending ? "skip" : {},
    { initialNumItems: ACTIVITY_PAGE_SIZE },
  );
  // A skipped query reads as loading: a team has none, all loaded
  return teamId && !pending ? NO_CRYPTO_TRANSACTIONS : personal;
}

type EquitiesTransactionsArgs = PaginatedQueryArgs<typeof api.categories.getEquitiesTransactions>;

/**
 * categories.getEquitiesTransactions, or the team's (rows with their
 * owners), a page at a time: `loadMore` reads the next page. The
 * convex-helpers pagination binds each loaded page to its end cursor, so
 * rows synced in later never open a gap or repeat between pages. "skip"
 * reads nothing.
 */
export function useEquitiesTransactionsQuery(args: EquitiesTransactionsArgs | "skip") {
  const { teamId, pending } = useWorkspaceTarget();
  const personal = usePaginatedQuery(
    api.categories.getEquitiesTransactions,
    teamId || pending || args === "skip" ? "skip" : args,
    { initialNumItems: ACTIVITY_PAGE_SIZE },
  );
  const team = usePaginatedQuery(
    api.teamViews.getEquitiesTransactions,
    teamId && args !== "skip" ? { ...args, teamId } : "skip",
    { initialNumItems: ACTIVITY_PAGE_SIZE },
  );
  return pending ? undefined : teamId ? team : personal;
}

/**
 * manualAssets.valuationHistory of a subcategory, or the team's (assets
 * with their owners); "skip" reads nothing.
 */
export function useManualValuationHistoryQuery(
  args: { category: string; subcategory: string } | "skip",
) {
  const { teamId, pending } = useWorkspaceTarget();
  const personal = useQuery(
    api.manualAssets.valuationHistory,
    teamId || pending || args === "skip" ? "skip" : args,
  );
  const team = useQuery(
    api.teamViews.getManualValuationHistory,
    teamId && args !== "skip" ? { ...args, teamId } : "skip",
  );
  return pending ? undefined : teamId ? team : personal;
}

/** securityMetadata.getPositionMetadata or the team's (ENG-351). */
export function usePositionMetadataQuery() {
  const { teamId, pending } = useWorkspaceTarget();
  const personal = useQuery(api.securityMetadata.getPositionMetadata, teamId || pending ? "skip" : {});
  const team = useQuery(api.teamViews.getPositionMetadata, teamId ? { teamId } : "skip");
  return pending ? undefined : teamId ? team : personal;
}

/** assetPrices.getOptionUnderlyingQuotes or the team's (ENG-377). */
export function useOptionUnderlyingQuotesQuery() {
  const { teamId, pending } = useWorkspaceTarget();
  const personal = useQuery(api.assetPrices.getOptionUnderlyingQuotes, teamId || pending ? "skip" : {});
  const team = useQuery(api.teamViews.getOptionUnderlyingQuotes, teamId ? { teamId } : "skip");
  return pending ? undefined : teamId ? team : personal;
}
