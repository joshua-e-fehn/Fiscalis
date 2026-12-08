import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { getUserId } from "./lib/auth";
import { loadHoldings, type LoadedHolding } from "./lib/netWorth";
import { readableTeamMembers } from "./lib/teams";
import { aggregateNetWorth } from "../../services/portfolio/aggregate";
import { combineSnapshotSeries } from "../../services/teams/teamSnapshots";
import {
  holdingProviderValidator,
  overviewView,
  unifiedPositionsView,
  type UnifiedPosition,
} from "./portfolio";
import {
  activityPageOptions,
  cashHoldingsView,
  categoryPositionsView,
  equitiesTransactionsArgs,
  liabilitiesView,
} from "./categories";
import { convertActivityRows, equitiesActivityRows } from "./lib/equityActivity";
import {
  compareActivityByDateDesc,
  pageActivity,
} from "../../services/portfolio/activity";
import { snapshotsOf } from "./portfolioSnapshots";
import { positionMetadataView } from "./securityMetadata";
import { optionUnderlyingQuotesView } from "./assetPrices";
import { capitalAccountsView, valuationHistoryView } from "./manualAssets";

/**
 * Team workspace reads (ENG-197, docs/adr/0002-teams.md): the dashboard,
 * category, positions and snapshot views over the holdings of a team's
 * sharing members, through the same loader and views as the personal
 * queries (lib/netWorth.ts loadHoldings, portfolio.ts, categories.ts,
 * portfolioSnapshots.ts). Read-only: every row names its owner and
 * carries no edit handle; mutations keep their owner checks.
 *
 * lib/teams.ts readableTeamMembers throws teamNotFound unless the caller
 * is a member, so a non-member reads nothing. Null when signed out.
 */

/** Whose a row is: the member's id in the team and the name others see. */
export interface RowOwner {
  memberId: Id<"teamMembers">;
  displayName: string | null;
  isMe: boolean;
}

interface LoadedTeam {
  team: { _id: Id<"teams">; name: string };
  userIds: string[];
  perMember: { owner: RowOwner; userId: string; holdings: LoadedHolding[] }[];
  holdings: LoadedHolding[];
  /** Owner of a row by its document's userId */
  byUser: Map<string, RowOwner>;
  /** Owner of a row by its holding id (LoadedHolding.id) */
  byHolding: Map<string, RowOwner>;
}

async function loadTeam(ctx: QueryCtx, teamId: Id<"teams">): Promise<LoadedTeam | null> {
  const viewerId = await getUserId(ctx);
  if (!viewerId) return null;
  const { team, members } = await readableTeamMembers(ctx, viewerId, teamId);
  const perMember = await Promise.all(
    members.map(async (m) => ({
      owner: { memberId: m._id, displayName: m.displayName, isMe: m.userId === viewerId },
      userId: m.userId,
      holdings: await loadHoldings(ctx, m.userId),
    })),
  );
  const byUser = new Map(perMember.map((p) => [p.userId, p.owner]));
  const byHolding = new Map(
    perMember.flatMap((p) => p.holdings.map((h) => [h.id as string, p.owner] as const)),
  );
  return {
    team: { _id: team._id, name: team.name },
    userIds: perMember.map((p) => p.userId),
    perMember,
    holdings: perMember.flatMap((p) => p.holdings),
    byUser,
    byHolding,
  };
}

const teamArgs = { teamId: v.id("teams") };

function byUserId<T extends { userId: string }>(team: LoadedTeam, rows: T[]) {
  return rows.map((row) => ({ ...row, owner: team.byUser.get(row.userId) ?? null }));
}

function byHoldingId<T>(team: LoadedTeam, rows: T[], id: (row: T) => string) {
  return rows.map((row) => ({ ...row, owner: team.byHolding.get(id(row)) ?? null }));
}

/**
 * No valuation edits in a team workspace, and no classification edits on
 * another member's row. The viewer's own rows keep their classification,
 * so "Move to" on a subcategory page works on them (ENG-381); the
 * mutations check ownership either way.
 */
function readOnly<P extends UnifiedPosition & { owner: RowOwner | null }>(
  position: P,
): P {
  const { classification, valuation, ...rest } = position;
  return {
    ...rest,
    ...(classification && position.owner?.isMe ? { classification } : {}),
    ...(valuation
      ? { valuation: { kind: valuation.kind, canOverride: false } }
      : {}),
  } as P;
}

// ─── Dashboard ─────────────────────────────────────────────────

/** portfolio.getOverview for the team, with each sharing member's net worth. */
export const getOverview = query({
  args: teamArgs,
  handler: async (ctx, { teamId }) => {
    const team = await loadTeam(ctx, teamId);
    if (!team) return null;
    return {
      ...overviewView(aggregateNetWorth(team.holdings)),
      team: team.team,
      members: team.perMember.map((p) => ({
        ...p.owner,
        netWorth: aggregateNetWorth(p.holdings).netWorth,
      })),
    };
  },
});

/** portfolio.getUnifiedPositions for the team, each row with its owner, read-only. */
export const getUnifiedPositions = query({
  args: {
    ...teamArgs,
    limit: v.optional(v.number()),
    provider: v.optional(holdingProviderValidator),
  },
  handler: async (ctx, args) => {
    const team = await loadTeam(ctx, args.teamId);
    if (!team) return [];
    const holdings = team.holdings.filter((h) => !args.provider || h.provider === args.provider);
    const positions = await unifiedPositionsView(ctx, team.userIds, holdings, args.limit);
    return byHoldingId(team, positions, (p) => p._id).map(readOnly);
  },
});

/** assetPrices.getOptionUnderlyingQuotes for the team's options (ENG-377). */
export const getOptionUnderlyingQuotes = query({
  args: teamArgs,
  handler: async (ctx, { teamId }) => {
    const team = await loadTeam(ctx, teamId);
    if (!team) return [];
    return await optionUnderlyingQuotesView(ctx, team.holdings);
  },
});

/**
 * securityMetadata.getPositionMetadata for the team's positions, each with
 * its owner's TER override (ENG-375).
 */
export const getPositionMetadata = query({
  args: teamArgs,
  handler: async (ctx, { teamId }) => {
    const team = await loadTeam(ctx, teamId);
    if (!team) return [];
    return await positionMetadataView(ctx, team.perMember);
  },
});

/** portfolioSnapshots.getSnapshots for the team: the members' series summed per day. */
export const getSnapshots = query({
  args: { ...teamArgs, limit: v.optional(v.number()), since: v.optional(v.number()) },
  handler: async (ctx, { teamId, limit = 365, since }) => {
    const team = await loadTeam(ctx, teamId);
    if (!team) return [];
    const series = await Promise.all(
      team.userIds.map((userId) => snapshotsOf(ctx, userId, limit, since)),
    );
    return combineSnapshotSeries(series).slice(-limit);
  },
});

// ─── Category pages ────────────────────────────────────────────

/** categories.getCashHoldings for the team, rows with their owners. */
export const getCashHoldings = query({
  args: teamArgs,
  handler: async (ctx, { teamId }) => {
    const team = await loadTeam(ctx, teamId);
    if (!team) return null;
    const view = await cashHoldingsView(
      ctx,
      team.userIds,
      team.holdings,
      aggregateNetWorth(team.holdings),
    );
    return {
      ...view,
      bankAccounts: byUserId(team, view.bankAccounts),
      brokerCash: byUserId(team, view.brokerCash),
      brokerAccountCash: byUserId(team, view.brokerAccountCash),
      manualHoldings: byHoldingId(team, view.manualHoldings, (h) => h.id),
    };
  },
});

/** categories.getLiabilities for the team, rows with their owners. */
export const getLiabilities = query({
  args: teamArgs,
  handler: async (ctx, { teamId }) => {
    const team = await loadTeam(ctx, teamId);
    if (!team) return null;
    const view = liabilitiesView(team.holdings, aggregateNetWorth(team.holdings));
    return { ...view, rows: byHoldingId(team, view.rows, (r) => r.id) };
  },
});

/** categories.getEquities / getBonds / ... for the team, rows with their owners. */
export const getCategoryPositions = query({
  args: {
    ...teamArgs,
    category: v.union(
      v.literal("equities"),
      v.literal("bonds"),
      v.literal("crypto"),
      v.literal("commodities"),
      v.literal("real-estate"),
      v.literal("collectibles"),
    ),
  },
  handler: async (ctx, { teamId, category }) => {
    const team = await loadTeam(ctx, teamId);
    if (!team) return null;
    const view = await categoryPositionsView(
      ctx,
      team.holdings,
      aggregateNetWorth(team.holdings),
      category,
    );
    return {
      ...view,
      positions: byUserId(team, view.positions),
      manualHoldings: byHoldingId(team, view.manualHoldings, (h) => h.id),
    };
  },
});

/** manualAssets.getCapitalAccounts for the team, rows with their owners. */
export const getCapitalAccounts = query({
  args: teamArgs,
  handler: async (ctx, { teamId }) => {
    const team = await loadTeam(ctx, teamId);
    if (!team) return [];
    return byUserId(team, await capitalAccountsView(ctx, team.userIds));
  },
});

/**
 * categories.getEquitiesTransactions for the team: each sharing member's
 * equities activity, classified by their own holdings, merged newest first
 * and then paged as one list (so no member's rows are cut before the
 * merge), every row with its owner. A row's id is prefixed with its
 * member, so two members' copies of a shared depot's trade stay apart.
 *
 * Two members who both import one joint bank depot each list its trades,
 * one row per owner, not deduplicated (ENG-404): the team holdings and net
 * worth (loadTeam) count each member's copy of the depot's positions too,
 * so the activity explains the holdings it sits beside. Merging only the
 * activity would hide whose import a row is while the positions still
 * show both.
 */
export const getEquitiesTransactions = query({
  args: { ...teamArgs, ...equitiesTransactionsArgs },
  handler: async (ctx, { teamId, subcategory, paginationOpts }) => {
    const team = await loadTeam(ctx, teamId);
    if (!team) return pageActivity([], paginationOpts);
    const perMember = await Promise.all(
      team.perMember.map(async (m) =>
        (await equitiesActivityRows(ctx, m.userId, m.holdings, subcategory)).map((row) => ({
          ...row,
          id: `${m.owner.memberId}:${row.id}`,
          owner: m.owner,
        })),
      ),
    );
    const merged = perMember.flat().sort(compareActivityByDateDesc);
    const result = pageActivity(merged, activityPageOptions(paginationOpts));
    return { ...result, page: await convertActivityRows(ctx, result.page) };
  },
});

/**
 * manualAssets.valuationHistory for the team: every sharing member's
 * assets in the subcategory, each with its owner (read-only: the
 * mutations keep their owner checks).
 */
export const getManualValuationHistory = query({
  args: { ...teamArgs, category: v.string(), subcategory: v.string() },
  handler: async (ctx, { teamId, category, subcategory }) => {
    const team = await loadTeam(ctx, teamId);
    if (!team) return [];
    const perMember = await Promise.all(
      team.perMember.map(async (m) =>
        (await valuationHistoryView(ctx, m.userId, category, subcategory)).map(
          (asset) => ({ ...asset, owner: m.owner }),
        ),
      ),
    );
    return perMember.flat();
  },
});
