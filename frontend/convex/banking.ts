import { v } from "convex/values";
import { paginationOptsValidator, type PaginationResult } from "convex/server";
import { mergedStream, stream } from "convex-helpers/server/stream";
import {
  query,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import {
  classifyPlaidAccount,
  getClassificationFields,
} from "../../services/classification";
import schema from "./schema";
import { getOwnedDoc, getUserId } from "./lib/auth";
import { notify } from "./lib/notifications";
import {
  connectionStatusNotification,
  consentNotification,
} from "../../services/notifications/notifications";
import { requireConnectionSlot } from "./lib/plan";
import { ensureSyncTarget } from "./lib/syncTargets";
import { loadFxRates } from "./fxRates";
import {
  bankAccountBaseFields,
  bankAccountWithBaseFields,
} from "../../services/finance/currency";
import { parseSecurityTrade } from "../../services/banking/securityTrades";
import { isPaypalBankTransaction } from "../../services/banking/paypalMatch";
import { scheduleRematch } from "./paypal";
import {
  bankTransactionRow,
  paypalTransactionRow,
  type TransactionRow,
} from "../../services/banking/transactionDisplay";

/**
 * Rows a PayPal search reads per page at most: matches are found by
 * reading the connection's transactions in date order, so a rare term
 * returns short pages instead of reading the whole history at once.
 */
const SEARCH_ROWS_READ = 1000;

// ═══════════════════════════════════════════════════════════════
// QUERIES (Public - called from frontend)
// ═══════════════════════════════════════════════════════════════

/**
 * Get all Plaid items (bank connections) for the current user
 */
export const getItems = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;

    const userId = identity.subject;

    const items = await ctx.db
      .query("plaidItems")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();

    // Don't return the encrypted access token to the client
    return items.map((item) => ({
      _id: item._id,
      _creationTime: item._creationTime,
      userId: item.userId,
      itemId: item.itemId,
      institutionId: item.institutionId,
      institutionName: item.institutionName,
      institutionLogo: item.institutionLogo,
      institutionPrimaryColor: item.institutionPrimaryColor,
      status: item.status,
      errorCode: item.errorCode,
      transactionsSyncedAt: item.transactionsSyncedAt,
      transactionsDaysRequested: item.transactionsDaysRequested,
      transactionsHistoryComplete: item.transactionsHistoryComplete,
      transactionsEarliestDate: item.transactionsEarliestDate,
      consentExpiresAt: item.consentExpiresAt,
      disconnectExpectedAt: item.disconnectExpectedAt,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    }));
  },
});

/**
 * Get all bank accounts for the current user
 */
export const getAccounts = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;

    const userId = identity.subject;
    const accounts = await ctx.db
      .query("plaidAccounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    // Stamp a row synced before base fields existed at today's rate, as
    // the net-worth readers do (lib/netWorth.ts loadHoldings)
    const rates = await loadFxRates(ctx);
    return accounts.map((account) => bankAccountWithBaseFields(account, rates));
  },
});

/**
 * Get accounts for a specific Plaid item
 */
export const getAccountsByItem = query({
  args: { itemId: v.string() },
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) return null;

    // Only the caller's own accounts: a foreign itemId returns nothing.
    const accounts = await ctx.db
      .query("plaidAccounts")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .collect();
    const rates = await loadFxRates(ctx);
    return accounts
      .filter((account) => account.userId === userId)
      .map((account) => bankAccountWithBaseFields(account, rates));
  },
});

/** An empty page, for a signed-out caller or a foreign account. */
const EMPTY_PAGE: PaginationResult<TransactionRow> = {
  page: [],
  isDone: true,
  continueCursor: "",
};

/**
 * A bank transaction as a row; the bank leg of a PayPal payment
 * (paypalMatchId, paypal.ts rematchRange) as a transfer named by its PayPal
 * transaction. A link to a row since deleted is ignored.
 */
async function bankRow(
  ctx: QueryCtx,
  userId: string,
  t: Doc<"plaidTransactions">,
): Promise<TransactionRow> {
  const paypal = t.paypalMatchId ? await ctx.db.get(t.paypalMatchId) : null;
  return bankTransactionRow(t, paypal?.userId === userId ? paypal : undefined);
}

/**
 * Whether a stored bank row is, or may be, the bank leg of a PayPal
 * payment: its link is recomputed when it is written or deleted.
 */
function isPaypalLeg(t: Doc<"plaidTransactions">): boolean {
  return !!t.paypalMatchId || isPaypalBankTransaction(t);
}

/**
 * Recompute the PayPal links of the bank legs around `dates` (paypal.ts
 * scheduleRematch) after bank rows there were written or deleted; nothing
 * for a user without a PayPal connection.
 */
async function rematchPaypalLegs(
  ctx: MutationCtx,
  userId: string,
  dates: string[],
): Promise<void> {
  if (dates.length === 0) return;
  const paypal = await ctx.db
    .query("paypalConnections")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();
  if (paypal) await scheduleRematch(ctx, userId, dates);
}

/** Index fields both date indexes order by once userId is fixed. */
const DATE_ORDER = ["userId", "date", "_creationTime", "_id"];

/**
 * The signed-in user's transactions, bank (Plaid) and PayPal merged into
 * one list (services/banking/transactionDisplay.ts TransactionRow), newest
 * first, one page at a time (usePaginatedQuery from convex-helpers/react,
 * which pins each page's end cursor). Optionally one bank account
 * (`accountId`) or one PayPal connection (`paypalConnectionId`), and an
 * inclusive date range (YYYY-MM-DD); each reads an index, so a page costs
 * its own size. With `search`, the bank description search index is read
 * instead, best match first, and the date range filters its results; a
 * PayPal connection is searched by counterparty and description.
 */
export const listTransactions = query({
  args: {
    paginationOpts: paginationOptsValidator,
    accountId: v.optional(v.string()),
    paypalConnectionId: v.optional(v.id("paypalConnections")),
    startDate: v.optional(v.string()),
    endDate: v.optional(v.string()),
    search: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { paginationOpts, accountId, paypalConnectionId, startDate, endDate, search },
  ): Promise<PaginationResult<TransactionRow>> => {
    const userId = await getUserId(ctx);
    if (!userId) return EMPTY_PAGE;
    const term = search?.trim();

    if (paypalConnectionId) {
      // Only the caller's own connection: a foreign id returns nothing
      const connection = await getOwnedDoc(ctx, userId, paypalConnectionId);
      if (!connection) return EMPTY_PAGE;
      const needle = term?.toLowerCase();
      const all = stream(ctx.db, schema)
        .query("paypalTransactions")
        .withIndex("by_connection_date", (q) => {
          const byConnection = q.eq("connectionId", paypalConnectionId);
          const from = startDate
            ? byConnection.gte("date", startDate)
            : byConnection;
          return endDate ? from.lte("date", endDate) : from;
        })
        .order("desc");
      const rows = needle
        ? all.filterWith(async (t) =>
            [t.counterpartyName, t.description, t.type].some((text) =>
              text?.toLowerCase().includes(needle),
            ),
          )
        : all;
      return await rows
        .map(async (t) => paypalTransactionRow(t))
        .paginate(
          needle
            ? { ...paginationOpts, maximumRowsRead: SEARCH_ROWS_READ }
            : paginationOpts,
        );
    }

    if (accountId) {
      // Only the caller's own account: a foreign accountId returns nothing
      const account = await ctx.db
        .query("plaidAccounts")
        .withIndex("by_account", (q) => q.eq("accountId", accountId))
        .first();
      if (!account || account.userId !== userId) return EMPTY_PAGE;
    }

    if (term) {
      const page = await ctx.db
        .query("plaidTransactions")
        .withSearchIndex("search_name", (q) => {
          const byUser = q.search("name", term).eq("userId", userId);
          return accountId ? byUser.eq("accountId", accountId) : byUser;
        })
        .filter((q) => {
          const from = startDate
            ? q.gte(q.field("date"), startDate)
            : q.eq(true, true);
          const to = endDate ? q.lte(q.field("date"), endDate) : q.eq(true, true);
          return q.and(from, to);
        })
        .paginate(paginationOpts);
      return {
        ...page,
        page: await Promise.all(page.page.map((t) => bankRow(ctx, userId, t))),
      };
    }

    if (accountId) {
      const page = await ctx.db
        .query("plaidTransactions")
        .withIndex("by_account_date", (q) => {
          const byAccount = q.eq("accountId", accountId);
          const from = startDate ? byAccount.gte("date", startDate) : byAccount;
          return endDate ? from.lte("date", endDate) : from;
        })
        .order("desc")
        .paginate(paginationOpts);
      return {
        ...page,
        page: await Promise.all(page.page.map((t) => bankRow(ctx, userId, t))),
      };
    }

    // Every account: both tables by date, merged
    const bank = stream(ctx.db, schema)
      .query("plaidTransactions")
      .withIndex("by_date", (q) => {
        const byUser = q.eq("userId", userId);
        const from = startDate ? byUser.gte("date", startDate) : byUser;
        return endDate ? from.lte("date", endDate) : from;
      })
      .order("desc")
      .map(async (t) => await bankRow(ctx, userId, t));
    const paypal = stream(ctx.db, schema)
      .query("paypalTransactions")
      .withIndex("by_user_date", (q) => {
        const byUser = q.eq("userId", userId);
        const from = startDate ? byUser.gte("date", startDate) : byUser;
        return endDate ? from.lte("date", endDate) : from;
      })
      .order("desc")
      .map(async (t) => paypalTransactionRow(t));
    return await mergedStream([bank, paypal], DATE_ORDER).paginate(
      paginationOpts,
    );
  },
});

/**
 * Get items that need re-authentication
 */
export const getItemsNeedingReauth = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;

    const userId = identity.subject;
    const items = await ctx.db
      .query("plaidItems")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();

    return items
      .filter(
        (item) => item.status === "error" || item.status === "pending_reauth",
      )
      .map((item) => ({
        itemId: item.itemId,
        institutionId: item.institutionId,
        institutionName: item.institutionName,
        errorCode: item.errorCode,
        status: item.status,
      }));
  },
});

/**
 * Delete a Plaid item and all associated data. Internal: the public entry
 * point is `actions/plaid.disconnectItem`, which first revokes the item at
 * Plaid (`itemRemove`) so consent ends and Plaid stops billing for it.
 */
export const deleteItemData = internalMutation({
  args: { itemId: v.string(), userId: v.string() },
  handler: async (ctx, args) => {
    const item = await ctx.db
      .query("plaidItems")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .first();
    if (!item || item.userId !== args.userId) return;
    // Days of deleted PayPal bank legs: a leg of another item that competed
    // with one of them (a re-linked bank) can be linked once it is gone
    const paypalDates: string[] = [];

    // Delete associated accounts
    const accounts = await ctx.db
      .query("plaidAccounts")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .collect();

    for (const account of accounts) {
      // Delete transactions for this account
      const transactions = await ctx.db
        .query("plaidTransactions")
        .withIndex("by_account", (q) => q.eq("accountId", account.accountId))
        .collect();

      for (const txn of transactions) {
        if (isPaypalLeg(txn)) paypalDates.push(txn.date);
        await ctx.db.delete(txn._id);
      }

      await ctx.db.delete(account._id);
    }

    // Delete the item
    await ctx.db.delete(item._id);
    await rematchPaypalLegs(ctx, args.userId, paypalDates);

    // Schedule a snapshot after disconnection to capture the portfolio change
    await ctx.scheduler.runAfter(0, internal.portfolioSnapshots.takeSnapshot, {
      userId: args.userId,
      source: "plaid-disconnect",
    });

    // Re-evaluate contracts after item removal so stale evidence is pruned
    await ctx.scheduler.runAfter(0, internal.contracts.detectForUser, {
      userId: args.userId,
    });
  },
});

// ═══════════════════════════════════════════════════════════════
// INTERNAL MUTATIONS (Called by actions)
// ═══════════════════════════════════════════════════════════════

/**
 * Save or update a Plaid item
 */
export const saveItem = internalMutation({
  args: {
    userId: v.string(),
    accessToken: v.string(),
    itemId: v.string(),
    institutionId: v.optional(v.string()),
    institutionName: v.optional(v.string()),
    institutionLogo: v.optional(v.string()),
    institutionPrimaryColor: v.optional(v.string()),
    transactionsDaysRequested: v.optional(v.number()),
    // Existing owned itemId being replaced by a history re-link; claimed
    // atomically in this mutation so concurrent calls cannot bypass plan limits.
    replacingItemId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();

    // Check if item already exists
    const existing = await ctx.db
      .query("plaidItems")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        accessToken: args.accessToken,
        status: "active",
        errorCode: undefined,
        disconnectExpectedAt: undefined,
        updatedAt: now,
        ...(args.transactionsDaysRequested !== undefined
          ? { transactionsDaysRequested: args.transactionsDaysRequested }
          : {}),
        // Update logo fields if provided (they might have changed)
        ...(args.institutionLogo && { institutionLogo: args.institutionLogo }),
        ...(args.institutionPrimaryColor && {
          institutionPrimaryColor: args.institutionPrimaryColor,
        }),
      });
      return existing._id;
    }

    // Atomic with the insert, so parallel connects cannot pass the limit
    // together (ENG-199). When replacing an existing item, atomically claim
    // its slot once (prevents concurrent calls from reusing the same item).
    let claimedReplacement = false;
    if (args.replacingItemId && args.replacingItemId !== args.itemId) {
      const replaced = await ctx.db
        .query("plaidItems")
        .withIndex("by_item", (q) => q.eq("itemId", args.replacingItemId!))
        .first();
      if (
        replaced &&
        replaced.userId === args.userId &&
        !replaced.replacedByItemId
      ) {
        await ctx.db.patch(replaced._id, {
          replacedByItemId: args.itemId,
          updatedAt: now,
        });
        claimedReplacement = true;
      }
    }
    if (!claimedReplacement) {
      await requireConnectionSlot(ctx, args.userId);
    }
    await ensureSyncTarget(ctx, args.userId);
    return await ctx.db.insert("plaidItems", {
      userId: args.userId,
      accessToken: args.accessToken,
      itemId: args.itemId,
      institutionId: args.institutionId,
      institutionName: args.institutionName,
      institutionLogo: args.institutionLogo,
      institutionPrimaryColor: args.institutionPrimaryColor,
      ...(args.transactionsDaysRequested !== undefined
        ? { transactionsDaysRequested: args.transactionsDaysRequested }
        : {}),
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  },
});

/**
 * Update the status of a Plaid item
 */
export const updateItemStatus = internalMutation({
  args: {
    itemId: v.string(),
    status: v.union(
      v.literal("active"),
      v.literal("error"),
      v.literal("pending_reauth"),
    ),
    errorCode: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db
      .query("plaidItems")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .first();

    if (!item) throw new Error("Item not found");

    const now = Date.now();
    await ctx.db.patch(item._id, {
      status: args.status,
      errorCode: args.errorCode,
      updatedAt: now,
    });
    const alert = connectionStatusNotification({
      provider: "plaid",
      connection: item.itemId,
      name: item.institutionName ?? item.institutionId ?? item.itemId,
      status: args.status,
      errorCode: args.errorCode,
      nowMs: now,
    });
    if (alert) await notify(ctx, item.userId, alert);
  },
});

/**
 * Store an item's consent dates (ENG-240). `consentExpiresAt` is Plaid's
 * end of consent, written by every balance sync (cleared when Plaid reports
 * none) and by the PENDING_EXPIRATION webhook. `disconnectExpectedAt` is
 * set by PENDING_DISCONNECT and cleared after the user renews. A field
 * left out of the args is not touched; null clears it. Unknown items are
 * ignored (a webhook may arrive for an item already disconnected).
 */
export const updateItemConsent = internalMutation({
  args: {
    itemId: v.string(),
    consentExpiresAt: v.optional(v.union(v.number(), v.null())),
    disconnectExpectedAt: v.optional(v.union(v.number(), v.null())),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db
      .query("plaidItems")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .first();
    if (!item) return;

    // The nearer of the end of consent and an expected disconnect, as the
    // card's notice (services/banking/consentExpiry.ts consentNotice)
    const now = Date.now();
    const ends = [
      args.consentExpiresAt === undefined ? item.consentExpiresAt : args.consentExpiresAt,
      args.disconnectExpectedAt === undefined ? item.disconnectExpectedAt : args.disconnectExpectedAt,
    ].filter((at): at is number => typeof at === "number");
    if (ends.length > 0) {
      const alert = consentNotification({
        itemId: item.itemId,
        name: item.institutionName ?? item.institutionId ?? item.itemId,
        consentExpiresAt: Math.min(...ends),
        nowMs: now,
      });
      if (alert) await notify(ctx, item.userId, alert);
    }

    await ctx.db.patch(item._id, {
      ...(args.consentExpiresAt !== undefined
        ? { consentExpiresAt: args.consentExpiresAt ?? undefined }
        : {}),
      ...(args.disconnectExpectedAt !== undefined
        ? { disconnectExpectedAt: args.disconnectExpectedAt ?? undefined }
        : {}),
      updatedAt: Date.now(),
    });
  },
});

/**
 * Update the institution logo for a Plaid item
 */
export const updateItemLogo = internalMutation({
  args: {
    itemId: v.string(),
    institutionLogo: v.optional(v.string()),
    institutionPrimaryColor: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db
      .query("plaidItems")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .first();

    if (!item) throw new Error("Item not found");

    await ctx.db.patch(item._id, {
      institutionLogo: args.institutionLogo,
      institutionPrimaryColor: args.institutionPrimaryColor,
      updatedAt: Date.now(),
    });
  },
});

/**
 * Save or update accounts for a Plaid item
 * Automatically classifies accounts into investment categories
 */
export const saveAccounts = internalMutation({
  args: {
    userId: v.string(),
    itemId: v.string(),
    accounts: v.array(
      v.object({
        accountId: v.string(),
        name: v.string(),
        officialName: v.optional(v.string()),
        type: v.string(),
        subtype: v.optional(v.string()),
        mask: v.optional(v.string()),
        currentBalance: v.optional(v.number()),
        availableBalance: v.optional(v.number()),
        currency: v.string(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const rates = await loadFxRates(ctx);

    for (const account of args.accounts) {
      const existing = await ctx.db
        .query("plaidAccounts")
        .withIndex("by_account", (q) => q.eq("accountId", account.accountId))
        .first();

      // Classify the account
      const classification = classifyPlaidAccount({
        type: account.type,
        subtype: account.subtype ?? null,
        name: account.name,
      });

      const classificationFields = getClassificationFields(classification);
      // Balance in the base currency (EUR); flagged "unknown" when the
      // account has no currency or no rate
      const currencyFields = bankAccountBaseFields(account, rates);

      if (existing) {
        // Preserve user overrides if they exist
        const preserveUserOverrides =
          existing.userCategoryOverride || existing.userSubcategoryOverride;

        await ctx.db.patch(existing._id, {
          ...account,
          ...currencyFields,
          lastSynced: now,
          // Only update classification if no user override exists
          ...(preserveUserOverrides ? {} : classificationFields),
        });
      } else {
        await ctx.db.insert("plaidAccounts", {
          userId: args.userId,
          itemId: args.itemId,
          ...account,
          ...currencyFields,
          ...classificationFields,
          lastSynced: now,
        });
      }
    }
  },
});

const plaidTransactionValidator = v.object({
  itemId: v.string(),
  accountId: v.string(),
  plaidTransactionId: v.string(),
  amount: v.number(),
  currency: v.optional(v.string()),
  date: v.string(),
  authorizedDate: v.optional(v.string()),
  pendingTransactionId: v.optional(v.string()),
  name: v.string(),
  merchantName: v.optional(v.string()),
  merchantEntityId: v.optional(v.string()),
  category: v.optional(v.string()),
  pfcPrimary: v.optional(v.string()),
  pfcDetailed: v.optional(v.string()),
  paymentChannel: v.optional(v.string()),
  transactionCode: v.optional(v.string()),
  originalDescription: v.optional(v.string()),
  counterpartyName: v.optional(v.string()),
  counterpartyEntityId: v.optional(v.string()),
  pending: v.boolean(),
});

/**
 * Apply one batch of /transactions/sync changes (actions/plaid.ts
 * syncItemTransactions): upsert added/modified by Plaid id, delete removed.
 * Idempotent, so a sync that fails before saving its cursor can replay it.
 */
export const applyTransactionChanges = internalMutation({
  args: {
    userId: v.string(),
    upserts: v.array(plaidTransactionValidator),
    removed: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    // Days on which a bank leg of a PayPal payment changed: its link is
    // recomputed there (rematchPaypalLegs)
    const paypalDates: string[] = [];

    for (const txn of args.upserts) {
      const existing = await ctx.db
        .query("plaidTransactions")
        .withIndex("by_plaid_id", (q) =>
          q.eq("plaidTransactionId", txn.plaidTransactionId),
        )
        .first();
      // A depot trade settled on the account (lib/netWorth.ts depot
      // holdings); cleared when a modified text no longer reads as one
      const securityIsin = parseSecurityTrade(txn.name)?.isin;
      if (isPaypalBankTransaction(txn)) paypalDates.push(txn.date);

      if (existing) {
        if (existing.userId !== args.userId) continue;
        if (isPaypalLeg(existing)) paypalDates.push(existing.date, txn.date);
        await ctx.db.patch(existing._id, { ...txn, securityIsin, syncedAt: now });
      } else {
        await ctx.db.insert("plaidTransactions", {
          userId: args.userId,
          ...txn,
          ...(securityIsin ? { securityIsin } : {}),
          syncedAt: now,
        });
      }
    }

    for (const plaidTransactionId of args.removed) {
      const existing = await ctx.db
        .query("plaidTransactions")
        .withIndex("by_plaid_id", (q) =>
          q.eq("plaidTransactionId", plaidTransactionId),
        )
        .first();
      if (existing && existing.userId === args.userId) {
        if (isPaypalLeg(existing)) paypalDates.push(existing.date);
        await ctx.db.delete(existing._id);
      }
    }

    await rematchPaypalLegs(ctx, args.userId, paypalDates);
  },
});

/** Rows deleted per reconcile call, to stay inside mutation limits. */
const RECONCILE_BATCH = 500;

/**
 * After an item's first full /transactions/sync: delete the account's rows
 * the sync did not write (syncedAt before it started). Those were stored
 * by /transactions/get and Plaid no longer lists them, e.g. a pending
 * transaction that has since posted under another id. Returns whether
 * more remain, so the caller repeats until done.
 */
export const reconcileAccountTransactions = internalMutation({
  args: {
    userId: v.string(),
    accountId: v.string(),
    syncStartedAt: v.number(),
  },
  handler: async (ctx, args) => {
    const stale = await ctx.db
      .query("plaidTransactions")
      .withIndex("by_account_synced", (q) =>
        q.eq("accountId", args.accountId).lt("syncedAt", args.syncStartedAt),
      )
      .filter((q) => q.eq(q.field("userId"), args.userId))
      .take(RECONCILE_BATCH);
    // A stale row and its re-synced twin both claim the PayPal payment
    // until the stale one goes: rematch its days once it has
    const paypalDates: string[] = [];
    for (const txn of stale) {
      if (isPaypalLeg(txn)) paypalDates.push(txn.date);
      await ctx.db.delete(txn._id);
    }
    await rematchPaypalLegs(ctx, args.userId, paypalDates);
    return { deleted: stale.length, more: stale.length === RECONCILE_BATCH };
  },
});

/** Store an item's /transactions/sync cursor and coverage metadata once its changes are applied. */
export const saveTransactionsCursor = internalMutation({
  args: {
    itemId: v.string(),
    cursor: v.string(),
    historyComplete: v.optional(v.boolean()),
    earliestDate: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db
      .query("plaidItems")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .first();
    if (!item) return;
    const now = Date.now();
    const earliest =
      args.earliestDate && item.transactionsEarliestDate
        ? args.earliestDate < item.transactionsEarliestDate
          ? args.earliestDate
          : item.transactionsEarliestDate
        : (args.earliestDate ?? item.transactionsEarliestDate);
    await ctx.db.patch(item._id, {
      transactionsCursor: args.cursor,
      transactionsSyncedAt: now,
      ...(args.historyComplete !== undefined
        ? { transactionsHistoryComplete: args.historyComplete }
        : {}),
      ...(earliest !== undefined ? { transactionsEarliestDate: earliest } : {}),
      updatedAt: now,
    });
  },
});

// ═══════════════════════════════════════════════════════════════
// INTERNAL QUERIES (Called by actions)
// ═══════════════════════════════════════════════════════════════

/**
 * Get a Plaid item by itemId (includes access token for actions)
 */
export const getItemByIdInternal = internalQuery({
  args: { itemId: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("plaidItems")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .first();
  },
});

/**
 * Get all Plaid items for a user (includes access tokens for actions)
 */
export const getItemsByUserInternal = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("plaidItems")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
  },
});

/**
 * Every Plaid item's id and encrypted token, for the one-off webhook URL
 * update (actions/plaid.ts updateItemWebhooks). Internal only.
 */
export const listAllItemsInternal = internalQuery({
  args: {},
  handler: async (ctx) => {
    const items = await ctx.db.query("plaidItems").collect();
    return items.map((item) => ({
      itemId: item.itemId,
      accessToken: item.accessToken,
    }));
  },
});
