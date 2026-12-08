"use node";

import { v } from "convex/values";
import {
  action,
  internalAction,
  type ActionCtx,
} from "../_generated/server";
import { internal } from "../_generated/api";
import { scheduledSyncEnabled } from "../lib/scheduledSync";
import { describeError } from "../../../services/security/providerError";
import { enforceUserRateLimit } from "../lib/rateLimit";

// ═══════════════════════════════════════════════════════════════
// SYNC ALL ACTION
// ═══════════════════════════════════════════════════════════════

export interface SyncAllResult {
  success: boolean;
  plaid: {
    success: boolean;
    itemsSynced: number;
    error?: string;
  };
  snaptrade: {
    success: boolean;
    connectionsProcessed: number;
    accountsProcessed: number;
    positionsProcessed: number;
    error?: string;
  };
  bitpanda: {
    success: boolean;
    connectionsSynced: number;
    error?: string;
  };
  /** PayPal REST API connections (actions/paypal.ts) */
  paypal: {
    success: boolean;
    connectionsSynced: number;
    error?: string;
  };
  snapshot: {
    success: boolean;
    totalAssets?: number;
    totalLiabilities?: number;
    netWorth?: number;
    error?: string;
  };
}

/**
 * Sync all financial data from all providers (Plaid, Snaptrade, Bitpanda,
 * PayPal's REST API) and create a portfolio snapshot.
 *
 * This action handles partial failures gracefully:
 * - If some providers fail, the snapshot will use the latest available data
 *   and is tagged `partial`
 * - Returns detailed status for each provider
 */
export const syncAllProviders = action({
  args: {},
  returns: v.object({
    success: v.boolean(),
    plaid: v.object({
      success: v.boolean(),
      itemsSynced: v.number(),
      error: v.optional(v.string()),
    }),
    snaptrade: v.object({
      success: v.boolean(),
      connectionsProcessed: v.number(),
      accountsProcessed: v.number(),
      positionsProcessed: v.number(),
      error: v.optional(v.string()),
    }),
    bitpanda: v.object({
      success: v.boolean(),
      connectionsSynced: v.number(),
      error: v.optional(v.string()),
    }),
    paypal: v.object({
      success: v.boolean(),
      connectionsSynced: v.number(),
      error: v.optional(v.string()),
    }),
    snapshot: v.object({
      success: v.boolean(),
      totalAssets: v.optional(v.number()),
      totalLiabilities: v.optional(v.number()),
      netWorth: v.optional(v.number()),
      error: v.optional(v.string()),
    }),
  }),
  handler: async (ctx): Promise<SyncAllResult> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");

    const userId = identity.subject;
    await enforceUserRateLimit(ctx, "manualSync", userId);

    const result: SyncAllResult = {
      success: false,
      plaid: { success: false, itemsSynced: 0 },
      snaptrade: {
        success: false,
        connectionsProcessed: 0,
        accountsProcessed: 0,
        positionsProcessed: 0,
      },
      bitpanda: { success: false, connectionsSynced: 0 },
      paypal: { success: false, connectionsSynced: 0 },
      snapshot: { success: false },
    };

    // The providers run through the same internal per-user actions as the
    // scheduled sync, so a "Sync all" spends only its manualSync token and
    // not the per-provider buckets of the public refresh actions. None of
    // them takes a snapshot; one is taken below.

    // 1. Sync Plaid accounts
    try {
      const plaidResult: { success: boolean; itemsSynced: number } =
        await ctx.runAction(internal.actions.plaid.syncAccountsForUserAdmin, {
          userId,
          trigger: "manual",
        });
      result.plaid = {
        success: plaidResult.success,
        itemsSynced: plaidResult.itemsSynced,
      };
    } catch (error) {
      console.error("Plaid sync error:", describeError(error));
      result.plaid = {
        success: false,
        itemsSynced: 0,
        error: error instanceof Error ? error.message : "Plaid sync failed",
      };
    }

    // 2. Sync Snaptrade broker data
    try {
      const snaptradeResult: SyncAllResult["snaptrade"] = await ctx.runAction(
        internal.actions.snaptrade.syncAllForUserInternal,
        { userId, trigger: "manual" },
      );
      result.snaptrade = snaptradeResult;
    } catch (error) {
      console.error("Snaptrade sync error:", describeError(error));
      result.snaptrade = {
        success: false,
        connectionsProcessed: 0,
        accountsProcessed: 0,
        positionsProcessed: 0,
        error: error instanceof Error ? error.message : "Snaptrade sync failed",
      };
    }

    // 3. Sync Bitpanda data
    try {
      const bitpandaResult: { success: boolean; connectionsSynced: number } =
        await ctx.runAction(internal.actions.bitpanda.syncAllForUserInternal, {
          userId,
          trigger: "manual",
        });
      result.bitpanda = bitpandaResult;
    } catch (error) {
      console.error("Bitpanda sync error:", describeError(error));
      result.bitpanda = {
        success: false,
        connectionsSynced: 0,
        error: error instanceof Error ? error.message : "Bitpanda sync failed",
      };
    }

    // 4. Sync PayPal REST API connections (CSV connections have nothing to sync)
    try {
      result.paypal = await ctx.runAction(
        internal.actions.paypal.syncAllForUserInternal,
        { userId, trigger: "manual" },
      );
    } catch (error) {
      console.error("PayPal sync error:", describeError(error));
      result.paypal = {
        success: false,
        connectionsSynced: 0,
        error: error instanceof Error ? error.message : "PayPal sync failed",
      };
    }

    // 5. Take portfolio snapshot
    // The snapshot will use the latest available data in the database,
    // including data from providers that successfully synced; it is tagged
    // partial when any provider failed
    try {
      const snapshotResult = await ctx.runMutation(
        internal.portfolioSnapshots.takeSnapshot,
        {
          userId,
          source: "sync-all",
          partial: !(
            result.plaid.success &&
            result.snaptrade.success &&
            result.bitpanda.success &&
            result.paypal.success
          ),
        },
      );
      result.snapshot = {
        success: true,
        totalAssets: snapshotResult.totalAssets,
        totalLiabilities: snapshotResult.totalLiabilities,
        netWorth: snapshotResult.netWorth,
      };
    } catch (error) {
      console.error("Snapshot error:", describeError(error));
      result.snapshot = {
        success: false,
        error:
          error instanceof Error ? error.message : "Snapshot creation failed",
      };
    }

    await scheduleMetadataRefresh(ctx, userId);

    // Consider the overall sync successful if at least one provider synced
    // and the snapshot was created
    result.success =
      (result.plaid.success ||
        result.snaptrade.success ||
        result.bitpanda.success ||
        result.paypal.success) &&
      result.snapshot.success;

    return result;
  },
});

/**
 * After a sync: read the Yahoo metadata of the user's ETFs, funds and
 * stocks that are new or due (actions/securityMetadata.ts, ENG-351), in
 * its own action so a slow Yahoo never holds the sync up. Never throws.
 */
async function scheduleMetadataRefresh(ctx: ActionCtx, userId: string): Promise<void> {
  try {
    await ctx.scheduler.runAfter(
      0,
      internal.actions.securityMetadata.refreshSecurityMetadata,
      { userId },
    );
  } catch (error) {
    console.warn("[SYNC] Security metadata refresh not scheduled:", describeError(error));
  }
}

// ═══════════════════════════════════════════════════════════════
// SCHEDULED DAILY SYNC (INTERNAL ACTIONS)
// ═══════════════════════════════════════════════════════════════

/**
 * Internal action to sync all providers for a specific user
 * Called by the scheduled daily sync
 */
export const syncAllForUserInternal = internalAction({
  args: {
    userId: v.string(),
  },
  returns: v.object({
    success: v.boolean(),
    plaidSuccess: v.boolean(),
    snaptradeSuccess: v.boolean(),
    bitpandaSuccess: v.boolean(),
    paypalSuccess: v.boolean(),
    snapshotSuccess: v.boolean(),
    error: v.optional(v.string()),
  }),
  handler: async (
    ctx,
    { userId },
  ): Promise<{
    success: boolean;
    plaidSuccess: boolean;
    snaptradeSuccess: boolean;
    bitpandaSuccess: boolean;
    paypalSuccess: boolean;
    snapshotSuccess: boolean;
    error?: string;
  }> => {
    console.log(`[SCHEDULED SYNC] Starting sync for user: ${userId}`);

    let plaidSuccess = false;
    let snaptradeSuccess = false;
    let bitpandaSuccess = false;
    let paypalSuccess = false;
    let snapshotSuccess = false;

    // 1. Sync Plaid accounts
    try {
      const plaidResult: { success: boolean; itemsSynced: number } =
        await ctx.runAction(internal.actions.plaid.syncAccountsForUserAdmin, {
          userId,
          trigger: "scheduled",
        });
      plaidSuccess = plaidResult.success;
      console.log(
        `[SCHEDULED SYNC] Plaid sync for ${userId}: ${plaidResult.itemsSynced} items`,
      );
    } catch (error) {
      console.error(`[SCHEDULED SYNC] Plaid sync failed for ${userId}:`, describeError(error));
    }

    // 2. Sync Snaptrade broker data
    try {
      const snaptradeResult: {
        success: boolean;
        connectionsProcessed: number;
      } = await ctx.runAction(
        internal.actions.snaptrade.syncAllForUserInternal,
        { userId, trigger: "scheduled" },
      );
      snaptradeSuccess = snaptradeResult.success;
      console.log(
        `[SCHEDULED SYNC] Snaptrade sync for ${userId}: ${snaptradeResult.connectionsProcessed} connections`,
      );
    } catch (error) {
      console.error(
        `[SCHEDULED SYNC] Snaptrade sync failed for ${userId}:`,
        describeError(error),
      );
    }

    // 3. Sync Bitpanda data
    try {
      const bitpandaResult: { success: boolean; connectionsSynced: number } =
        await ctx.runAction(internal.actions.bitpanda.syncAllForUserInternal, {
          userId,
          trigger: "scheduled",
        });
      bitpandaSuccess = bitpandaResult.success;
      console.log(
        `[SCHEDULED SYNC] Bitpanda sync for ${userId}: ${bitpandaResult.connectionsSynced} connections`,
      );
    } catch (error) {
      console.error(
        `[SCHEDULED SYNC] Bitpanda sync failed for ${userId}:`,
        describeError(error),
      );
    }

    // 4. Sync PayPal REST API connections
    try {
      const paypalResult: { success: boolean; connectionsSynced: number } =
        await ctx.runAction(internal.actions.paypal.syncAllForUserInternal, {
          userId,
          trigger: "scheduled",
        });
      paypalSuccess = paypalResult.success;
      console.log(
        `[SCHEDULED SYNC] PayPal sync for ${userId}: ${paypalResult.connectionsSynced} connections`,
      );
    } catch (error) {
      console.error(
        `[SCHEDULED SYNC] PayPal sync failed for ${userId}:`,
        describeError(error),
      );
    }

    // 5. Take portfolio snapshot
    // The snapshot will use the latest available data in the database
    try {
      await ctx.runMutation(internal.portfolioSnapshots.takeSnapshot, {
        userId,
        source: "scheduled-daily",
        // Keeps the daily series; tagged when a provider failed
        partial: !(
          plaidSuccess &&
          snaptradeSuccess &&
          bitpandaSuccess &&
          paypalSuccess
        ),
      });
      snapshotSuccess = true;
      console.log(`[SCHEDULED SYNC] Snapshot created for ${userId}`);
    } catch (error) {
      console.error(`[SCHEDULED SYNC] Snapshot failed for ${userId}:`, describeError(error));
    }

    await scheduleMetadataRefresh(ctx, userId);

    // Consider successful if at least one provider synced and snapshot created
    const overallSuccess =
      (plaidSuccess || snaptradeSuccess || bitpandaSuccess || paypalSuccess) &&
      snapshotSuccess;
    if (overallSuccess) {
      // Freshness for GET /health/deep (convex/health.ts)
      await ctx.runMutation(internal.health.recordJobSuccess, {
        job: "provider-sync",
      });
    }

    return {
      success: overallSuccess,
      plaidSuccess,
      snaptradeSuccess,
      bitpandaSuccess,
      paypalSuccess,
      snapshotSuccess,
    };
  },
});

/** syncTargets read per page by the daily sync's discovery. */
const SYNC_TARGET_PAGE_SIZE = 100;

/**
 * Every user the daily sync covers, read page by page from syncTargets
 * (convex/syncTargets.ts); targets left without data are pruned.
 */
async function discoverSyncTargets(ctx: ActionCtx): Promise<string[]> {
  const users: string[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page: {
      active: string[];
      stale: string[];
      continueCursor: string;
      isDone: boolean;
    } = await ctx.runQuery(internal.syncTargets.getSyncTargetsPage, {
      paginationOpts: { numItems: SYNC_TARGET_PAGE_SIZE, cursor },
    });
    users.push(...page.active);
    if (page.stale.length > 0) {
      await ctx.runMutation(internal.syncTargets.pruneSyncTargets, {
        userIds: page.stale,
      });
    }
    if (page.isDone) return users;
    cursor = page.continueCursor;
  }
}

/** Spacing between users' scheduled syncs, to be gentle on provider APIs. */
const USER_SYNC_STAGGER_MS = 1_000;

/**
 * Delay of the fallback snapshot after a user's sync is scheduled: longer
 * than an action may run, so it only fires once that sync has finished or
 * timed out.
 */
const FALLBACK_SNAPSHOT_DELAY_MS = 15 * 60 * 1_000;

/**
 * Scheduled daily sync action, called by the cron job.
 *
 * Fans out: each user's providers sync in their own scheduled action
 * (syncAllForUserInternal, which upserts the day's snapshot), so one slow
 * provider or user cannot time out the others. A fallback snapshot per user
 * runs later and writes the day's row only when the sync left none (it
 * failed or timed out), so every user keeps one snapshot per day. It also
 * refreshes the benchmark closes (actions/benchmarks.ts).
 */
export const scheduledDailySync = internalAction({
  args: {},
  returns: v.object({
    usersScheduled: v.number(),
    timestamp: v.number(),
  }),
  handler: async (
    ctx,
  ): Promise<{ usersScheduled: number; timestamp: number }> => {
    const timestamp = Date.now();
    // Benchmark closes (ENG-379): public market data, no user data, so on
    // every deployment, before the provider syncs are gated
    await ctx.scheduler.runAfter(0, internal.actions.benchmarks.refreshBenchmarks, {});
    if (!scheduledSyncEnabled()) {
      console.log(
        "[SCHEDULED DAILY SYNC] Skipped: SCHEDULED_SYNC_ENABLED is not true on this deployment",
      );
      return { usersScheduled: 0, timestamp };
    }
    const users = await discoverSyncTargets(ctx);

    if (users.length === 0) {
      // Nothing to sync is a successful run for GET /health/deep
      await ctx.runMutation(internal.health.recordJobSuccess, {
        job: "provider-sync",
      });
    }

    for (const [i, userId] of users.entries()) {
      const delay = i * USER_SYNC_STAGGER_MS;
      await ctx.scheduler.runAfter(
        delay,
        internal.actions.syncAll.syncAllForUserInternal,
        { userId },
      );
      await ctx.scheduler.runAfter(
        delay + FALLBACK_SNAPSHOT_DELAY_MS,
        internal.portfolioSnapshots.takeSnapshot,
        // Only written when the user's sync left no row for the day (it
        // failed or timed out), so provider data is from the last
        // successful syncs: tagged partial
        {
          userId,
          source: "scheduled-daily",
          onlyIfMissing: true,
          partial: true,
        },
      );
    }

    console.log(
      `[SCHEDULED DAILY SYNC] Scheduled ${users.length} user syncs at ${new Date(timestamp).toISOString()}`,
    );
    return { usersScheduled: users.length, timestamp };
  },
});
