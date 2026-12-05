"use node";

/**
 * PayPal REST reporting API as a PayPal source (ENG-329, docs/paypal.md).
 *
 * The user enters their own PayPal app's client id and secret (a business
 * account with Transaction Search enabled). They are checked with a test
 * call, stored encrypted per connection (lib/encryption.ts) and used for a
 * client-credentials token on every sync. A sync reads the balances, then
 * the transactions in windows of at most 31 days, maps them with
 * services/banking/paypalRest.ts and stores them through the one upsert
 * (paypal.ts upsertPaypalData), as every PayPal source does. A long
 * history is read across several actions (SYNC_RUN_BUDGET_MS).
 */

import { v } from "convex/values";
import { action, internalAction } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { decrypt, encrypt } from "../lib/encryption";
import { PROVIDER_TIMEOUT_MS, parseRetryAfter, withRetry } from "../lib/retry";
import { requireUserId } from "../lib/auth";
import { enforceUserRateLimit } from "../lib/rateLimit";
import { userError } from "../lib/userError";
import { withSyncRun } from "../lib/syncRuns";
import { syncTriggerValidator } from "../lib/syncRunValidators";
import { paypalAccountTypeValidator } from "../schema";
import { chunkPaypalWrite, isPaypalSyncRunning } from "../../../services/banking/paypal";
import {
  PAYPAL_PAGE_SIZE,
  PaypalHttpError,
  isPaypalResultTooLarge,
  mapPaypalBalances,
  mapPaypalTransactions,
  parsePaypalApiCredentials,
  paypalApiBase,
  paypalApiFailure,
  paypalDateTime,
  paypalErrorName,
  paypalSyncStart,
  paypalSyncWindows,
  splitPaypalWindow,
  type PaypalApiCredentials,
  type PaypalBalancesResponse,
  type PaypalSyncWindow,
  type PaypalTransactionDetail,
  type PaypalTransactionsResponse,
} from "../../../services/banking/paypalRest";
import { enableBankingConfig } from "../../../services/banking/paypalEnableBanking";
import { describeError } from "../../../services/security/providerError";
import { syncErrorCode, type SyncOutcome } from "../../../services/health/syncRuns";

/** Pages read per window at most (500 each); PayPal caps a query at 10,000. */
const MAX_PAGES_PER_WINDOW = 20;

/**
 * Windows one action reads before it hands the rest to a new action.
 * Convex stops an action after 10 minutes; a three-year first sync of a
 * busy account (36 windows of up to 20 pages) can take longer than that.
 * A window started inside the budget still finishes.
 */
const SYNC_RUN_BUDGET_MS = 4 * 60 * 1000;

/** The transaction fields requested; the mappers keep no e-mail or address of them. */
const TRANSACTION_FIELDS = "transaction_info,payer_info,shipping_info,cart_info";

// ═══════════════════════════════════════════════════════════════
// HTTP
// ═══════════════════════════════════════════════════════════════

interface PaypalClient {
  base: string;
  token: string;
}

/**
 * One PayPal request. Timeouts, network failures, 429 and 5xx are retried
 * (lib/retry.ts); a failed response becomes a PaypalHttpError carrying the
 * status and PayPal's error name, never the body or the credentials.
 */
async function paypalFetch(url: string, init: RequestInit, path: string): Promise<unknown> {
  return withRetry(
    async () => {
      const res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new PaypalHttpError(
          res.status,
          paypalErrorName(body),
          path,
          parseRetryAfter(res.headers.get("retry-after")),
        );
      }
      return (await res.json()) as unknown;
    },
    {
      retryAfterMs: (error) =>
        error instanceof PaypalHttpError ? error.retryAfterMs : undefined,
    },
  );
}

/** A client-credentials token for the user's app. */
async function connectClient(credentials: PaypalApiCredentials): Promise<PaypalClient> {
  const base = paypalApiBase(credentials);
  const basic = Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`).toString(
    "base64",
  );
  const body = (await paypalFetch(
    `${base}/v1/oauth2/token`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    },
    "/v1/oauth2/token",
  )) as { access_token?: unknown };
  if (typeof body.access_token !== "string" || !body.access_token) {
    throw new Error("PayPal token response without an access token");
  }
  return { base, token: body.access_token };
}

async function getJson(
  client: PaypalClient,
  path: string,
  params: Record<string, string>,
): Promise<unknown> {
  const url = new URL(`${client.base}${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return paypalFetch(
    url.toString(),
    {
      method: "GET",
      headers: { Authorization: `Bearer ${client.token}`, Accept: "application/json" },
    },
    path,
  );
}

async function fetchBalances(client: PaypalClient) {
  const requestedAt = new Date().toISOString();
  const body = (await getJson(client, "/v1/reporting/balances", {})) as PaypalBalancesResponse;
  return mapPaypalBalances(body, requestedAt);
}

/**
 * Every transaction detail of one window, page by page. A window PayPal
 * answers is too large (RESULTSET_TOO_LARGE) is read in halves.
 */
async function fetchWindow(
  client: PaypalClient,
  window: PaypalSyncWindow,
): Promise<PaypalTransactionDetail[]> {
  const details: PaypalTransactionDetail[] = [];
  try {
    for (let page = 1; page <= MAX_PAGES_PER_WINDOW; page++) {
      const body = (await getJson(client, "/v1/reporting/transactions", {
        start_date: window.start,
        end_date: window.end,
        fields: TRANSACTION_FIELDS,
        page_size: String(PAYPAL_PAGE_SIZE),
        page: String(page),
      })) as PaypalTransactionsResponse;
      details.push(...(body.transaction_details ?? []));
      if (page >= (body.total_pages ?? 1)) break;
    }
  } catch (error) {
    const halves = isPaypalResultTooLarge(error) ? splitPaypalWindow(window) : null;
    if (!halves) throw error;
    return [...(await fetchWindow(client, halves[0])), ...(await fetchWindow(client, halves[1]))];
  }
  return details;
}

/**
 * The test call before a connection is stored: a token (the client id and
 * secret), the balances and one day of transactions (Transaction Search).
 */
async function verifyCredentials(credentials: PaypalApiCredentials): Promise<void> {
  const client = await connectClient(credentials);
  await fetchBalances(client);
  const now = Date.now();
  await getJson(client, "/v1/reporting/transactions", {
    start_date: paypalDateTime(now - 24 * 60 * 60 * 1000),
    end_date: paypalDateTime(now),
    page_size: "1",
    page: "1",
  });
}

// ═══════════════════════════════════════════════════════════════
// CONNECT / SYNC (public)
// ═══════════════════════════════════════════════════════════════

/**
 * Connect a PayPal business account through the user's own REST app. The
 * client id and secret are checked against PayPal before anything is
 * stored; the first sync (three years of history) runs right after, in
 * the background.
 */
export const connectApi = action({
  args: {
    clientId: v.string(),
    clientSecret: v.string(),
    label: v.optional(v.string()),
    accountType: paypalAccountTypeValidator,
    sandbox: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<{ connectionId: Id<"paypalConnections"> }> => {
    const userId = await requireUserId(ctx);
    const credentials: PaypalApiCredentials = {
      clientId: args.clientId.trim(),
      clientSecret: args.clientSecret.trim(),
      sandbox: args.sandbox === true,
    };
    if (!credentials.clientId || !credentials.clientSecret) {
      userError("paypalApiCredentialsRequired");
    }
    // Before the credentials are sent anywhere: the plan must have room
    await ctx.runQuery(internal.billing.assertConnectionSlot, { userId });

    try {
      await verifyCredentials(credentials);
    } catch (error) {
      console.error("PayPal API check failed:", describeError(error));
      // Codes, not text: the client shows them in the user's language
      userError(paypalApiFailure(error).errorMessage);
    }

    const connectionId = await ctx.runMutation(internal.paypal.createApiConnection, {
      userId,
      credentials: encrypt(JSON.stringify(credentials)),
      label: args.label,
      accountType: args.accountType,
    });
    await ctx.scheduler.runAfter(0, internal.actions.paypal.syncConnectionInternal, {
      userId,
      connectionId,
      trigger: "manual",
    });
    return { connectionId };
  },
});

/**
 * Sync one of the user's synced connections now: a REST API connection,
 * or an Enable Banking one (actions/enableBanking.ts) while the user is
 * allowed that source. A sync that is running (isPaypalSyncRunning) is
 * left to finish; one that died is started again.
 */
export const syncConnection = action({
  args: { connectionId: v.id("paypalConnections") },
  handler: async (ctx, { connectionId }): Promise<{ success: boolean }> => {
    const userId = await requireUserId(ctx);
    await enforceUserRateLimit(ctx, "providerRefresh", userId);
    const connection = await ctx.runQuery(internal.paypal.getConnectionInternal, {
      connectionId,
    });
    if (!connection || connection.userId !== userId || connection.source === "csv") {
      userError("connectionNotFound");
    }
    if (
      connection.source === "enablebanking" &&
      !enableBankingConfig(process.env, userId)
    ) {
      userError("enableBankingNotAvailable");
    }
    if (isPaypalSyncRunning(connection, Date.now())) return { success: true };
    const result: { ok: boolean } = await ctx.runAction(
      connection.source === "enablebanking"
        ? internal.actions.enableBanking.syncConnectionInternal
        : internal.actions.paypal.syncConnectionInternal,
      { userId, connectionId, trigger: "manual" },
    );
    return { success: result.ok };
  },
});

// ═══════════════════════════════════════════════════════════════
// SYNC (internal)
// ═══════════════════════════════════════════════════════════════

/**
 * Read a REST connection's balances and its transactions since the last
 * sync (three years on the first), and store them. The balances come
 * first, as the account's complete list (replaceBalances), so they never
 * wait for the history. Transactions are written window by window, each
 * moving the connection's cursor (syncedThrough). After SYNC_RUN_BUDGET_MS
 * the remaining windows go to a new action (`resume`, from the cursor
 * without overlap); the connection stays `syncing` until the last one, which
 * sets `lastSyncedAt`. A failure is recorded on the connection and returned
 * as ok: false; the next sync goes on from the cursor.
 */
export const syncConnectionInternal = internalAction({
  args: {
    userId: v.string(),
    connectionId: v.id("paypalConnections"),
    trigger: syncTriggerValidator,
    resume: v.optional(v.boolean()),
  },
  returns: v.object({ ok: v.boolean() }),
  handler: async (
    ctx,
    { userId, connectionId, trigger, resume },
  ): Promise<{ ok: boolean }> => {
    const connection = await ctx.runQuery(internal.paypal.getConnectionInternal, {
      connectionId,
    });
    if (
      !connection ||
      connection.userId !== userId ||
      connection.source !== "paypal_api" ||
      !connection.credentials
    ) {
      return { ok: false };
    }
    const encrypted = connection.credentials;

    // A failure is returned as ok: false, not thrown: kept for the ledger
    let outcome: SyncOutcome | undefined;
    return withSyncRun(
      ctx,
      { provider: "paypal", userId, trigger },
      async (): Promise<{ ok: boolean }> => {
        await ctx.runMutation(internal.paypal.setConnectionStatus, {
          connectionId,
          status: "syncing",
        });
        const startedAt = Date.now();
        try {
          const credentials = parsePaypalApiCredentials(decrypt(encrypted));
          if (!credentials) throw new Error("PayPal credentials unreadable");
          const client = await connectClient(credentials);

          const balances = await fetchBalances(client);
          await ctx.runMutation(internal.paypal.upsertPaypalData, {
            connectionId,
            transactions: [],
            balances,
            // An empty list is no reason to delete the stored balances
            replaceBalances: balances.length > 0,
          });

          const start = paypalSyncStart(
            startedAt,
            connection.syncedThrough ?? connection.lastSyncedAt,
            resume ? 0 : undefined,
          );
          const windows = paypalSyncWindows(start, startedAt);
          for (const [index, window] of windows.entries()) {
            if (index > 0 && Date.now() - startedAt >= SYNC_RUN_BUDGET_MS) {
              await ctx.scheduler.runAfter(0, internal.actions.paypal.syncConnectionInternal, {
                userId,
                connectionId,
                trigger,
                resume: true,
              });
              return { ok: true };
            }
            const { transactions } = mapPaypalTransactions(await fetchWindow(client, window));
            const parts =
              transactions.length > 0 ? chunkPaypalWrite({ transactions, balances: [] }) : [];
            for (const part of parts) {
              await ctx.runMutation(internal.paypal.upsertPaypalData, {
                connectionId,
                transactions: part.transactions,
                balances: [],
              });
            }
            await ctx.runMutation(internal.paypal.recordSyncProgress, {
              connectionId,
              syncedThrough: Date.parse(window.end),
            });
          }

          await ctx.runMutation(internal.paypal.setConnectionStatus, {
            connectionId,
            status: "active",
            lastSyncedAt: startedAt,
          });
          return { ok: true };
        } catch (error) {
          console.error("PayPal sync error:", describeError(error));
          outcome = { status: "failed", errorCode: syncErrorCode(error) };
          // Only rejected credentials or a missing permission ask the user
          // to act; a timeout, rate limit or 5xx is retried next sync
          const failure = paypalApiFailure(error);
          await ctx.runMutation(internal.paypal.setConnectionStatus, {
            connectionId,
            status: failure.status,
            errorMessage: failure.errorMessage,
          });
          return { ok: false };
        }
      },
      () => outcome ?? { status: "success" },
    );
  },
});

/**
 * Sync all of a user's synced connections (the daily sync, "Sync all"):
 * the REST API ones, and the Enable Banking ones while the user is
 * allowed that source.
 */
export const syncAllForUserInternal = internalAction({
  args: { userId: v.string(), trigger: syncTriggerValidator },
  returns: v.object({ success: v.boolean(), connectionsSynced: v.number() }),
  handler: async (
    ctx,
    { userId, trigger },
  ): Promise<{ success: boolean; connectionsSynced: number }> => {
    const apiIds = await ctx.runQuery(internal.paypal.listSyncedConnectionsInternal, {
      userId,
      source: "paypal_api",
    });
    const enableBankingIds = enableBankingConfig(process.env, userId)
      ? await ctx.runQuery(internal.paypal.listSyncedConnectionsInternal, {
          userId,
          source: "enablebanking",
        })
      : [];
    const connections = [
      ...apiIds.map((id) => ({ id, sync: internal.actions.paypal.syncConnectionInternal })),
      ...enableBankingIds.map((id) => ({
        id,
        sync: internal.actions.enableBanking.syncConnectionInternal,
      })),
    ];
    let connectionsSynced = 0;
    for (const { id: connectionId, sync } of connections) {
      try {
        const result: { ok: boolean } = await ctx.runAction(sync, {
          userId,
          connectionId,
          trigger,
        });
        if (result.ok) connectionsSynced++;
      } catch (error) {
        console.error(
          `[PAYPAL SYNC] Failed to sync connection ${connectionId}:`,
          describeError(error),
        );
      }
    }
    return { success: connectionsSynced === connections.length, connectionsSynced };
  },
});
