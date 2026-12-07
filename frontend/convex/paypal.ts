/**
 * PayPal connections, balances and transactions (ENG-321, docs/paypal.md).
 *
 * A user may hold several connections at once, each fed by one source: a
 * CSV activity export (this file, ENG-328), the PayPal REST reporting API
 * (actions/paypal.ts) or Enable Banking (actions/enableBanking.ts, gated
 * to ENABLE_BANKING_ALLOWED_USER_IDS). Every source maps its data to the records of
 * services/banking/paypal.ts and stores them through writePaypalData, the
 * one upsert: transactions by PayPal transaction id per connection,
 * balances per connection and currency. Balances count as cash in net
 * worth through lib/netWorth.ts loadHoldings.
 *
 * Connection secrets (credentials, session) are encrypted and never
 * returned to the client.
 */

import { v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { getOwnedDoc, getUserId, requireUserId } from "./lib/auth";
import { userError } from "./lib/userError";
import { ensureSyncTarget } from "./lib/syncTargets";
import { requireConnectionSlot } from "./lib/plan";
import { notify } from "./lib/notifications";
import {
  connectionStatusNotification,
  consentNotification,
} from "../../services/notifications/notifications";
import { scheduleSnapshot } from "./portfolioSnapshots";
import { loadFxRates } from "./fxRates";
import {
  paypalAccountTypeValidator,
  paypalBalanceImpactValidator,
  paypalSourceValidator,
} from "./schema";
import { bankAccountBaseFields } from "../../services/finance/currency";
import {
  MAX_PAYPAL_BALANCES_PER_WRITE,
  MAX_PAYPAL_TRANSACTIONS_PER_WRITE,
  isPaypalSyncRunning,
  isValidPaypalBalance,
  isValidPaypalTransaction,
  paypalBalanceChanged,
  paypalLabel,
  paypalTransactionPatch,
  samePaypalTransaction,
  type PaypalWriteData,
} from "../../services/banking/paypal";
import {
  addDays,
  matchPaypalTransactions,
  paypalMatchReadWindow,
  paypalRematchSpan,
} from "../../services/banking/paypalMatch";
import {
  ENABLE_BANKING_AUTH_TTL_MS,
  ENABLE_BANKING_CONSENT_NOTIFY_DAYS,
  enableBankingConfig,
} from "../../services/banking/paypalEnableBanking";

const SNAPSHOT_SOURCE = "paypal";

/** Transactions deleted per mutation when a connection is removed. */
const PURGE_BATCH_SIZE = 2000;

export const paypalTransactionValidator = v.object({
  paypalTransactionId: v.string(),
  date: v.string(),
  time: v.optional(v.string()),
  gross: v.number(),
  fee: v.number(),
  net: v.number(),
  currency: v.string(),
  counterpartyName: v.optional(v.string()),
  type: v.optional(v.string()),
  status: v.optional(v.string()),
  balanceImpact: v.optional(paypalBalanceImpactValidator),
  referenceTransactionId: v.optional(v.string()),
  description: v.optional(v.string()),
});

export const paypalBalanceValidator = v.object({
  currency: v.string(),
  balance: v.number(),
  available: v.optional(v.number()),
  asOf: v.string(),
});

// ═══════════════════════════════════════════════════════════════
// CONNECTION QUERIES
// ═══════════════════════════════════════════════════════════════

/** A connection without its encrypted secrets, for the client. */
function sanitizeConnection(connection: Doc<"paypalConnections">) {
  const { credentials: _credentials, session: _session, ...rest } = connection;
  return rest;
}

/**
 * The signed-in user's PayPal connections (without secrets), oldest
 * first, each with its balances per currency.
 */
export const listConnections = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getUserId(ctx);
    if (!userId) return [];
    const [connections, balances] = await Promise.all([
      ctx.db
        .query("paypalConnections")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
      ctx.db
        .query("paypalBalances")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
    ]);
    return connections.map((connection) => ({
      ...sanitizeConnection(connection),
      balances: balances
        .filter((b) => b.connectionId === connection._id)
        .sort((a, b) => a.currency.localeCompare(b.currency)),
    }));
  },
});

/** One connection of the signed-in user (without secrets), or null. */
export const getConnection = query({
  args: { connectionId: v.id("paypalConnections") },
  handler: async (ctx, { connectionId }) => {
    const userId = await getUserId(ctx);
    if (!userId) return null;
    const connection = await getOwnedDoc(ctx, userId, connectionId);
    return connection ? sanitizeConnection(connection) : null;
  },
});

/**
 * Whether the signed-in user may connect PayPal through Enable Banking
 * (the gate of services/banking/paypalEnableBanking.ts enableBankingConfig).
 * The card shows its connect button only then; the actions check again.
 */
export const enableBankingAvailable = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getUserId(ctx);
    return enableBankingConfig(process.env, userId) !== null;
  },
});

// ═══════════════════════════════════════════════════════════════
// THE ONE UPSERT
// ═══════════════════════════════════════════════════════════════

export interface PaypalWriteResult {
  added: number;
  updated: number;
  unchanged: number;
  balancesChanged: number;
}

/**
 * Whether data is within the limits, every record well-formed and each
 * currency's balance given once.
 */
export function isValidPaypalWrite(data: PaypalWriteData): boolean {
  return (
    data.transactions.length <= MAX_PAYPAL_TRANSACTIONS_PER_WRITE &&
    data.balances.length <= MAX_PAYPAL_BALANCES_PER_WRITE &&
    new Set(data.balances.map((b) => b.currency)).size ===
      data.balances.length &&
    data.transactions.every(isValidPaypalTransaction) &&
    data.balances.every(isValidPaypalBalance)
  );
}

/**
 * Store a connection's records, whatever the source: transactions upserted
 * by PayPal transaction id (a row already holding the record is left
 * alone, so writing the same data twice changes nothing), balances per
 * currency when at least as recent as the stored one, stamped with
 * base-currency fields. Schedules a snapshot when a balance changed.
 * Callers validate first (isValidPaypalWrite).
 */
export async function writePaypalData(
  ctx: MutationCtx,
  connection: Doc<"paypalConnections">,
  data: PaypalWriteData,
): Promise<PaypalWriteResult> {
  const now = Date.now();
  const { userId, _id: connectionId } = connection;
  const result: PaypalWriteResult = {
    added: 0,
    updated: 0,
    unchanged: 0,
    balancesChanged: 0,
  };
  // Days with a new or changed transaction: the bank legs matched to
  // PayPal transactions are recomputed there (scheduleRematch)
  const changedDates: string[] = [];

  for (const record of data.transactions) {
    const stored = await ctx.db
      .query("paypalTransactions")
      .withIndex("by_connection_txn", (q) =>
        q
          .eq("connectionId", connectionId)
          .eq("paypalTransactionId", record.paypalTransactionId),
      )
      .unique();
    if (!stored) {
      await ctx.db.insert("paypalTransactions", {
        userId,
        connectionId,
        source: connection.source,
        ...record,
        importedAt: now,
        updatedAt: now,
      });
      changedDates.push(record.date);
      result.added++;
    } else if (samePaypalTransaction(stored, record)) {
      result.unchanged++;
    } else {
      await ctx.db.patch(stored._id, {
        ...paypalTransactionPatch(record),
        updatedAt: now,
      });
      changedDates.push(stored.date, record.date);
      result.updated++;
    }
  }
  await scheduleRematch(ctx, userId, changedDates);
  if (changedDates.length > 0) {
    await ctx.scheduler.runAfter(0, internal.contracts.detectForUser, {
      userId,
    });
  }

  const storedBalances = await ctx.db
    .query("paypalBalances")
    .withIndex("by_connection", (q) => q.eq("connectionId", connectionId))
    .collect();
  const byCurrency = new Map(storedBalances.map((b) => [b.currency, b]));
  const rates = data.balances.length > 0 ? await loadFxRates(ctx) : {};
  for (const record of data.balances) {
    const stored = byCurrency.get(record.currency);
    if (stored && !paypalBalanceChanged(stored, record)) continue;
    // exchangeRateTimestamp is deprecated on bank accounts, not stored here
    const { exchangeRateTimestamp: _deprecated, ...base } = bankAccountBaseFields(
      { currentBalance: record.balance, currency: record.currency },
      rates,
    );
    const row = {
      currentBalance: record.balance,
      availableBalance: record.available,
      asOf: record.asOf,
      ...base,
      updatedAt: now,
    };
    if (stored) {
      await ctx.db.patch(stored._id, row);
    } else {
      await ctx.db.insert("paypalBalances", {
        userId,
        connectionId,
        currency: record.currency,
        ...row,
      });
    }
    result.balancesChanged++;
  }
  if (data.replaceBalances) {
    const listed = new Set(data.balances.map((b) => b.currency));
    for (const stored of storedBalances) {
      if (listed.has(stored.currency)) continue;
      await ctx.db.delete(stored._id);
      result.balancesChanged++;
    }
  }

  if (result.balancesChanged > 0) {
    await scheduleSnapshot(ctx, userId, SNAPSHOT_SOURCE);
  }
  return result;
}

/**
 * The upsert for the synced sources (REST API, Enable Banking), called
 * from their actions with the records their mappers produced.
 */
export const upsertPaypalData = internalMutation({
  args: {
    connectionId: v.id("paypalConnections"),
    transactions: v.array(paypalTransactionValidator),
    balances: v.array(paypalBalanceValidator),
    replaceBalances: v.optional(v.boolean()),
  },
  handler: async (ctx, { connectionId, ...data }) => {
    const connection = await ctx.db.get(connectionId);
    if (!connection) throw new Error("PayPal connection not found");
    if (!isValidPaypalWrite(data)) {
      throw new Error("PayPal records out of bounds or malformed");
    }
    return await writePaypalData(ctx, connection, data);
  },
});

// ═══════════════════════════════════════════════════════════════
// CSV IMPORT
// ═══════════════════════════════════════════════════════════════

/**
 * A connection fed by CSV uploads. It needs no credentials and does not
 * count against the plan's connection limit (like the DKB depot import).
 */
export const createCsvConnection = mutation({
  args: {
    label: v.optional(v.string()),
    accountType: paypalAccountTypeValidator,
  },
  handler: async (ctx, { label, accountType }) => {
    const userId = await requireUserId(ctx);
    const now = Date.now();
    // Foreign-currency balances move with the rates: the daily snapshot
    // revalues them
    await ensureSyncTarget(ctx, userId);
    return await ctx.db.insert("paypalConnections", {
      userId,
      source: "csv",
      label: paypalLabel(label),
      accountType,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  },
});

/**
 * Store the records of one activity export, parsed in the browser
 * (services/banking/paypalCsv.ts), which sends only these fields, never
 * the e-mail or shipping addresses of the file. Importing the same or an
 * overlapping export again is safe.
 */
export const importCsv = mutation({
  args: {
    connectionId: v.id("paypalConnections"),
    transactions: v.array(paypalTransactionValidator),
    balances: v.array(paypalBalanceValidator),
  },
  handler: async (ctx, { connectionId, transactions, balances }) => {
    const userId = await requireUserId(ctx);
    const connection = await getOwnedDoc(ctx, userId, connectionId);
    if (!connection || connection.source !== "csv") {
      userError("connectionNotFound");
    }
    if (transactions.length > MAX_PAYPAL_TRANSACTIONS_PER_WRITE) {
      userError("paypalCsvTooManyRows", {
        max: MAX_PAYPAL_TRANSACTIONS_PER_WRITE,
      });
    }
    if (!isValidPaypalWrite({ transactions, balances })) {
      userError("paypalCsvUnreadable");
    }
    const result = await writePaypalData(ctx, connection, {
      transactions,
      balances,
    });
    await ctx.db.patch(connection._id, {
      status: "active",
      errorMessage: undefined,
      lastSyncedAt: Date.now(),
      updatedAt: Date.now(),
    });
    return result;
  },
});

// ═══════════════════════════════════════════════════════════════
// SYNCED SOURCES (REST API: actions/paypal.ts)
// ═══════════════════════════════════════════════════════════════

/** A connection with its encrypted secrets, for the sync actions only. */
export const getConnectionInternal = internalQuery({
  args: { connectionId: v.id("paypalConnections") },
  handler: async (ctx, { connectionId }) => await ctx.db.get(connectionId),
});

/**
 * A user's connections of one source that still sync, leaving out one
 * whose sync is running now (isPaypalSyncRunning): it is not started twice.
 */
export const listSyncedConnectionsInternal = internalQuery({
  args: { userId: v.string(), source: paypalSourceValidator },
  handler: async (ctx, { userId, source }) => {
    const connections = await ctx.db
      .query("paypalConnections")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const now = Date.now();
    return connections
      .filter(
        (c) =>
          c.source === source &&
          c.status !== "disconnected" &&
          !isPaypalSyncRunning(c, now),
      )
      .map((c) => c._id);
  },
});

/**
 * The stored (encrypted) sessions of a user's Enable Banking connections,
 * for account deletion to close them (actions/enableBanking.ts
 * revokeSessionsForUser).
 */
export const listEnableBankingSessionsInternal = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }): Promise<string[]> => {
    const connections = await ctx.db
      .query("paypalConnections")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    return connections.flatMap((c) =>
      c.source === "enablebanking" && c.session ? [c.session] : [],
    );
  },
});

/**
 * A REST API connection with the app's already-encrypted client id and
 * secret. It counts against the plan's connection limit, checked here
 * atomically with the insert (as bitpanda.createConnection).
 */
export const createApiConnection = internalMutation({
  args: {
    userId: v.string(),
    credentials: v.string(), // encrypted
    label: v.optional(v.string()),
    accountType: paypalAccountTypeValidator,
  },
  handler: async (ctx, { userId, credentials, label, accountType }) => {
    await requireConnectionSlot(ctx, userId);
    await ensureSyncTarget(ctx, userId);
    const now = Date.now();
    return await ctx.db.insert("paypalConnections", {
      userId,
      source: "paypal_api",
      label: paypalLabel(label),
      accountType,
      status: "syncing",
      credentials,
      createdAt: now,
      updatedAt: now,
    });
  },
});

/**
 * A synced connection's status. errorMessage (a userError code) is
 * cleared when absent; lastSyncedAt only moves forward with a successful
 * sync. A connection deleted during its sync is left deleted. Notifies the
 * user when it needs reconnecting or failed (as bitpanda.updateConnectionStatus),
 * and an Enable Banking connection that synced when its consent ends within
 * ENABLE_BANKING_CONSENT_NOTIFY_DAYS (the bank consent warning of
 * banking.updateItemConsent).
 */
export const setConnectionStatus = internalMutation({
  args: {
    connectionId: v.id("paypalConnections"),
    status: v.union(
      v.literal("active"),
      v.literal("error"),
      v.literal("needs_reauth"),
      v.literal("transient_error"),
      v.literal("syncing"),
    ),
    errorMessage: v.optional(v.string()),
    lastSyncedAt: v.optional(v.number()),
  },
  handler: async (ctx, { connectionId, status, errorMessage, lastSyncedAt }) => {
    const connection = await ctx.db.get(connectionId);
    if (!connection) return;
    const now = Date.now();
    await ctx.db.patch(connectionId, {
      status,
      errorMessage,
      ...(lastSyncedAt !== undefined ? { lastSyncedAt } : {}),
      updatedAt: now,
    });
    const alert = connectionStatusNotification({
      provider: "paypal",
      connection: connectionId,
      name: connection.label ?? "PayPal",
      status,
      nowMs: now,
    });
    if (alert) await notify(ctx, connection.userId, alert);
    if (status === "active" && connection.source === "enablebanking") {
      const consent = consentNotification({
        itemId: connectionId,
        name: connection.label ?? "PayPal",
        consentExpiresAt: connection.consentExpiresAt,
        nowMs: now,
        notifyDays: ENABLE_BANKING_CONSENT_NOTIFY_DAYS,
      });
      if (consent) await notify(ctx, connection.userId, consent);
    }
  },
});

/**
 * A sync stored every transaction up to `syncedThrough` (ms): the next
 * window starts there, and `updatedAt` shows the sync is alive
 * (isPaypalSyncRunning). A connection deleted during its sync stays deleted.
 */
export const recordSyncProgress = internalMutation({
  args: { connectionId: v.id("paypalConnections"), syncedThrough: v.number() },
  handler: async (ctx, { connectionId, syncedThrough }) => {
    if (!(await ctx.db.get(connectionId))) return;
    await ctx.db.patch(connectionId, { syncedThrough, updatedAt: Date.now() });
  },
});

// ═══════════════════════════════════════════════════════════════
// ENABLE BANKING (actions/enableBanking.ts)
// ═══════════════════════════════════════════════════════════════

/**
 * Remember an authorization the user started: the random `state` sent to
 * POST /auth with what the callback needs (country, account type, label,
 * the connection to reconnect). The user's expired ones are dropped.
 */
export const createAuthState = internalMutation({
  args: {
    userId: v.string(),
    state: v.string(),
    country: v.string(),
    accountType: paypalAccountTypeValidator,
    label: v.optional(v.string()),
    connectionId: v.optional(v.id("paypalConnections")),
  },
  handler: async (ctx, { label, ...args }) => {
    const now = Date.now();
    const pending = await ctx.db
      .query("paypalAuthStates")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    for (const row of pending) {
      if (now - row.createdAt > ENABLE_BANKING_AUTH_TTL_MS) await ctx.db.delete(row._id);
    }
    await ctx.db.insert("paypalAuthStates", {
      ...args,
      label: paypalLabel(label),
      createdAt: now,
    });
  },
});

/**
 * Take an authorization back by its `state`, once: it is deleted, and
 * returned only to the user who started it, within
 * ENABLE_BANKING_AUTH_TTL_MS. Null otherwise (another user's state is
 * left alone).
 */
export const consumeAuthState = internalMutation({
  args: { userId: v.string(), state: v.string() },
  handler: async (ctx, { userId, state }) => {
    const row = await ctx.db
      .query("paypalAuthStates")
      .withIndex("by_state", (q) => q.eq("state", state))
      .unique();
    if (!row || row.userId !== userId) return null;
    await ctx.db.delete(row._id);
    if (Date.now() - row.createdAt > ENABLE_BANKING_AUTH_TTL_MS) return null;
    return {
      country: row.country,
      accountType: row.accountType,
      label: row.label,
      connectionId: row.connectionId,
    };
  },
});

/**
 * An Enable Banking connection with its already-encrypted session. It
 * counts against the plan's connection limit, checked here atomically with
 * the insert (as createApiConnection).
 */
export const createEnableBankingConnection = internalMutation({
  args: {
    userId: v.string(),
    session: v.string(), // encrypted
    consentExpiresAt: v.number(),
    label: v.optional(v.string()),
    accountType: paypalAccountTypeValidator,
  },
  handler: async (ctx, { userId, session, consentExpiresAt, label, accountType }) => {
    await requireConnectionSlot(ctx, userId);
    await ensureSyncTarget(ctx, userId);
    const now = Date.now();
    return await ctx.db.insert("paypalConnections", {
      userId,
      source: "enablebanking",
      label: paypalLabel(label),
      accountType,
      status: "syncing",
      session,
      consentExpiresAt,
      createdAt: now,
      updatedAt: now,
    });
  },
});

/**
 * A reconnected Enable Banking connection's new session and end of
 * consent; its error is cleared. Returns the session it replaced
 * (encrypted), for the action to close, or null when the connection is
 * not the user's Enable Banking connection.
 */
export const replaceEnableBankingSession = internalMutation({
  args: {
    userId: v.string(),
    connectionId: v.id("paypalConnections"),
    session: v.string(), // encrypted
    consentExpiresAt: v.number(),
  },
  handler: async (ctx, { userId, connectionId, session, consentExpiresAt }) => {
    const connection = await getOwnedDoc(ctx, userId, connectionId);
    if (!connection || connection.source !== "enablebanking") return null;
    await ctx.db.patch(connectionId, {
      session,
      consentExpiresAt,
      status: "syncing",
      errorMessage: undefined,
      updatedAt: Date.now(),
    });
    return { previous: connection.session ?? null };
  },
});

// ═══════════════════════════════════════════════════════════════
// DELETION
// ═══════════════════════════════════════════════════════════════

/** The first and last day of a connection's transactions, if it has any. */
export async function paypalTransactionDays(
  ctx: MutationCtx,
  connectionId: Id<"paypalConnections">,
): Promise<string[]> {
  const byDate = () =>
    ctx.db
      .query("paypalTransactions")
      .withIndex("by_connection_date", (q) => q.eq("connectionId", connectionId));
  const [first, last] = await Promise.all([
    byDate().order("asc").first(),
    byDate().order("desc").first(),
  ]);
  return first && last ? [first.date, last.date] : [];
}

/**
 * Delete up to PURGE_BATCH_SIZE transactions. When none are left, the
 * bank legs matched to them over `days` are recomputed; otherwise the
 * next batch is scheduled.
 */
async function purgeTransactionBatch(
  ctx: MutationCtx,
  userId: string,
  connectionId: Id<"paypalConnections">,
  days: string[],
): Promise<void> {
  const batch = await ctx.db
    .query("paypalTransactions")
    .withIndex("by_connection_date", (q) => q.eq("connectionId", connectionId))
    .take(PURGE_BATCH_SIZE);
  for (const row of batch) await ctx.db.delete(row._id);
  if (batch.length < PURGE_BATCH_SIZE) {
    await scheduleRematch(ctx, userId, days);
  } else {
    await ctx.scheduler.runAfter(0, internal.paypal.purgeTransactions, {
      connectionId,
      userId,
      days,
    });
  }
}

/**
 * Remove a connection with its balances and transactions. The balances go
 * at once (net worth stops counting them); a long transaction history is
 * deleted in scheduled batches.
 */
export const deleteConnection = mutation({
  args: { connectionId: v.id("paypalConnections") },
  handler: async (ctx, { connectionId }) => {
    const userId = await requireUserId(ctx);
    const connection = await getOwnedDoc(ctx, userId, connectionId);
    if (!connection) userError("connectionNotFound");
    const balances = await ctx.db
      .query("paypalBalances")
      .withIndex("by_connection", (q) => q.eq("connectionId", connectionId))
      .collect();
    for (const b of balances) await ctx.db.delete(b._id);
    const days = await paypalTransactionDays(ctx, connectionId);
    await ctx.db.delete(connectionId);
    // Ends the consent at PayPal too, not only in Fiscalis
    if (connection.source === "enablebanking" && connection.session) {
      await ctx.scheduler.runAfter(0, internal.actions.enableBanking.closeSessionInternal, {
        session: connection.session,
      });
    }
    await purgeTransactionBatch(ctx, userId, connectionId, days);
    if (balances.length > 0) {
      await scheduleSnapshot(ctx, userId, SNAPSHOT_SOURCE);
    }
  },
});

/**
 * The rest of a deleted connection's transactions, batch by batch, then
 * the bank legs that were matched to them (`days`: their first and last
 * day).
 */
export const purgeTransactions = internalMutation({
  args: {
    connectionId: v.id("paypalConnections"),
    userId: v.string(),
    days: v.array(v.string()),
  },
  handler: async (ctx, { connectionId, userId, days }) => {
    await purgeTransactionBatch(ctx, userId, connectionId, days);
  },
});

// ═══════════════════════════════════════════════════════════════
// BANK LEGS OF PAYPAL PAYMENTS (ENG-331)
// ═══════════════════════════════════════════════════════════════
//
// A bank transaction that is the bank leg of a PayPal transaction (a
// purchase PayPal debited from the account, a withdrawal to it) is linked
// to it (plaidTransactions.paypalMatchId), so the Transactions page shows
// it as a transfer under the PayPal counterparty's name and nothing counts
// it as spending. The matching is services/banking/paypalMatch.ts; this
// stores its result. The links are recomputed for a span of days whenever
// either side changes there: after a bank sync (banking.ts
// applyTransactionChanges), after a PayPal write (writePaypalData) and
// after a connection is deleted (purgeTransactions).
// migrations.ts backfillPaypalMatches covers the rows stored before.

/**
 * Bank days one recomputation rewrites; a longer span goes on in a new
 * mutation, so a backfill over years stays within a mutation's reads.
 */
const REMATCH_CHUNK_DAYS = 62;

/**
 * Recompute the links of the user's bank transactions dated `from`..`to`
 * (YYYY-MM-DD), REMATCH_CHUNK_DAYS at a time. Rows whose link is already
 * right are not written.
 */
export const rematchRange = internalMutation({
  args: { userId: v.string(), from: v.string(), to: v.string() },
  handler: async (ctx, { userId, from, to }) => {
    const chunkEnd = addDays(from, REMATCH_CHUNK_DAYS - 1);
    const end = chunkEnd < to ? chunkEnd : to;
    const changed = await rematchDays(ctx, userId, from, end);
    if (end < to) {
      await ctx.scheduler.runAfter(0, internal.paypal.rematchRange, {
        userId,
        from: addDays(end, 1),
        to,
      });
    }
    return { changed };
  },
});

async function rematchDays(
  ctx: MutationCtx,
  userId: string,
  from: string,
  to: string,
): Promise<number> {
  const w = paypalMatchReadWindow(from, to);
  const [bankRows, paypalRows, accounts] = await Promise.all([
    ctx.db
      .query("plaidTransactions")
      .withIndex("by_date", (q) =>
        q.eq("userId", userId).gte("date", w.bankFrom).lte("date", w.bankTo),
      )
      .collect(),
    ctx.db
      .query("paypalTransactions")
      .withIndex("by_user_date", (q) =>
        q.eq("userId", userId).gte("date", w.paypalFrom).lte("date", w.paypalTo),
      )
      .collect(),
    ctx.db
      .query("plaidAccounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect(),
  ]);
  const accountCurrency = new Map(accounts.map((a) => [a.accountId, a.currency]));
  const matches = matchPaypalTransactions(
    bankRows.map((t) => ({
      id: t._id,
      date: t.date,
      amount: t.amount,
      currency: t.currency ?? accountCurrency.get(t.accountId),
      name: t.name,
      merchantName: t.merchantName,
    })),
    paypalRows.map((p) => ({
      id: p._id,
      connectionId: p.connectionId,
      paypalTransactionId: p.paypalTransactionId,
      date: p.date,
      net: p.net,
      currency: p.currency,
      balanceImpact: p.balanceImpact,
      referenceTransactionId: p.referenceTransactionId,
      type: p.type,
    })),
  );

  let changed = 0;
  for (const t of bankRows) {
    if (t.date < from || t.date > to) continue;
    const paypalMatchId = matches.get(t._id);
    if (t.paypalMatchId === paypalMatchId) continue;
    await ctx.db.patch(t._id, { paypalMatchId });
    changed++;
  }
  return changed;
}

/**
 * Schedule the recomputation after transactions dated `dates` changed,
 * on either side. Nothing when no date is given.
 */
export async function scheduleRematch(
  ctx: MutationCtx,
  userId: string,
  dates: string[],
): Promise<void> {
  const span = paypalRematchSpan(dates);
  if (!span) return;
  await ctx.scheduler.runAfter(0, internal.paypal.rematchRange, {
    userId,
    ...span,
  });
}
