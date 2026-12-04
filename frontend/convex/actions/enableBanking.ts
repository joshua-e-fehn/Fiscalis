"use node";

/**
 * Enable Banking (PSD2) as a PayPal source (ENG-330, docs/paypal.md).
 *
 * Gated: only users in ENABLE_BANKING_ALLOWED_USER_IDS, with
 * ENABLE_BANKING_APP_ID and ENABLE_BANKING_PRIVATE_KEY set
 * (services/banking/paypalEnableBanking.ts enableBankingConfig); every
 * public action here checks it. The user starts the authorization
 * (startAuth: POST /auth, a random state bound to them), signs in at
 * PayPal through Enable Banking and comes back to
 * /integrations/paypal/callback, which hands the code to completeAuth
 * (POST /sessions). The session id and account uids are stored encrypted
 * (lib/encryption.ts), the end of consent in consentExpiresAt. A sync reads
 * each account's balances and last 90 days of transactions, maps them with
 * services/banking/paypalEnableBanking.ts and stores them through the one
 * upsert (paypal.ts upsertPaypalData). Every request carries an RS256 JWT
 * signed with the app's private key.
 */

import { createSign, randomBytes } from "node:crypto";
import { v } from "convex/values";
import { action, internalAction } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { decrypt, encrypt } from "../lib/encryption";
import { PROVIDER_TIMEOUT_MS, parseRetryAfter, withRetry, type RetryOptions } from "../lib/retry";
import { requireUserId } from "../lib/auth";
import { enforceUserRateLimit } from "../lib/rateLimit";
import { userError } from "../lib/userError";
import { withSyncRun } from "../lib/syncRuns";
import { syncTriggerValidator } from "../lib/syncRunValidators";
import { paypalAccountTypeValidator } from "../schema";
import { chunkPaypalWrite } from "../../../services/banking/paypal";
import {
  ENABLE_BANKING_API_BASE,
  ENABLE_BANKING_CALLBACK_PATH,
  ENABLE_BANKING_CONSENT_MS,
  ENABLE_BANKING_MAX_PAGES,
  EnableBankingHttpError,
  enableBankingAuthRequest,
  enableBankingAppConfig,
  enableBankingAuthUrl,
  enableBankingConfig,
  enableBankingDateFrom,
  enableBankingErrorCode,
  enableBankingFailure,
  enableBankingJwt,
  isEnableBankingCountry,
  mapEnableBankingBalances,
  mapEnableBankingSession,
  mapEnableBankingTransactions,
  parseEnableBankingSession,
  type EnableBankingBalancesResponse,
  type EnableBankingConfig,
  type EnableBankingTransaction,
  type EnableBankingTransactionsResponse,
} from "../../../services/banking/paypalEnableBanking";
import { billingReturnUrl } from "../../../services/billing/plans";
import { describeError } from "../../../services/security/providerError";
import { syncErrorCode, type SyncOutcome } from "../../../services/health/syncRuns";

// ═══════════════════════════════════════════════════════════════
// HTTP
// ═══════════════════════════════════════════════════════════════

/** The gate for `userId`; a userError when the source is closed to them. */
function requireConfig(userId: string): EnableBankingConfig {
  const config = enableBankingConfig(process.env, userId);
  if (!config) userError("enableBankingNotAvailable");
  return config;
}

/**
 * One Enable Banking request with a fresh JWT. Timeouts, network failures,
 * 429 and 5xx are retried (lib/retry.ts) unless `retry` says otherwise: a
 * request that must run once (POST /sessions spends its one-time code)
 * passes { maxRetries: 0 }. A failed response becomes an
 * EnableBankingHttpError carrying the status and Enable Banking's error
 * code, never the body, the JWT or the session id (the logged path names
 * the endpoint, not the ids in it).
 */
async function enableBankingFetch(
  config: EnableBankingConfig,
  method: "GET" | "POST" | "DELETE",
  path: string,
  logPath: string,
  body?: unknown,
  retry: Pick<RetryOptions, "maxRetries"> = {},
): Promise<unknown> {
  return withRetry(
    async () => {
      const jwt = enableBankingJwt(config.appId, Date.now(), (input) =>
        createSign("RSA-SHA256").update(input).sign(config.privateKey),
      );
      const res = await fetch(`${ENABLE_BANKING_API_BASE}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${jwt}`,
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new EnableBankingHttpError(
          res.status,
          enableBankingErrorCode(text),
          logPath,
          parseRetryAfter(res.headers.get("retry-after")),
        );
      }
      return (await res.json()) as unknown;
    },
    {
      ...retry,
      retryAfterMs: (error) =>
        error instanceof EnableBankingHttpError ? error.retryAfterMs : undefined,
    },
  );
}

/**
 * Close a session at Enable Banking (DELETE /sessions/{id}), which ends
 * the consent at PayPal. True when it is closed or no longer open (any
 * answer but a transient failure, so an ended session does not count as
 * left open); never throws.
 */
async function closeSession(config: EnableBankingConfig, sessionId: string): Promise<boolean> {
  try {
    await enableBankingFetch(
      config,
      "DELETE",
      `/sessions/${encodeURIComponent(sessionId)}`,
      "/sessions/{id}",
    );
    return true;
  } catch (error) {
    console.error("Enable Banking session close failed:", describeError(error));
    return enableBankingFailure(error).status !== "transient_error";
  }
}

/** One account's transactions since `dateFrom`, page by page. */
async function fetchTransactions(
  config: EnableBankingConfig,
  accountUid: string,
  dateFrom: string,
): Promise<EnableBankingTransaction[]> {
  const transactions: EnableBankingTransaction[] = [];
  let continuationKey: string | undefined;
  for (let page = 0; page < ENABLE_BANKING_MAX_PAGES; page++) {
    const params = new URLSearchParams({ date_from: dateFrom });
    if (continuationKey) params.set("continuation_key", continuationKey);
    const body = (await enableBankingFetch(
      config,
      "GET",
      `/accounts/${encodeURIComponent(accountUid)}/transactions?${params.toString()}`,
      "/accounts/{uid}/transactions",
    )) as EnableBankingTransactionsResponse;
    transactions.push(...(body.transactions ?? []));
    const next = body.continuation_key ?? undefined;
    if (!next || next === continuationKey) break;
    continuationKey = next;
  }
  return transactions;
}

// ═══════════════════════════════════════════════════════════════
// AUTHORIZATION (public)
// ═══════════════════════════════════════════════════════════════

/**
 * Start connecting (or, with `connectionId`, reconnecting) a PayPal account
 * through Enable Banking: the plan must have a slot for a new connection,
 * a random state is stored bound to the user, and POST /auth asks for 180
 * days of access. Returns the URL the browser goes to; Enable Banking
 * sends the user back to /integrations/paypal/callback.
 */
export const startAuth = action({
  args: {
    country: v.string(),
    accountType: paypalAccountTypeValidator,
    label: v.optional(v.string()),
    connectionId: v.optional(v.id("paypalConnections")),
    language: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ url: string }> => {
    const userId = await requireUserId(ctx);
    const config = requireConfig(userId);
    await enforceUserRateLimit(ctx, "providerLink", userId);
    const country = args.country.trim().toUpperCase();
    if (!isEnableBankingCountry(country)) userError("enableBankingNotAvailable");
    const redirectUrl = billingReturnUrl(process.env.SITE_URL, ENABLE_BANKING_CALLBACK_PATH);
    if (!redirectUrl) {
      console.error("Enable Banking: SITE_URL is not an https URL");
      userError("enableBankingNotAvailable");
    }

    if (args.connectionId) {
      const connection = await ctx.runQuery(internal.paypal.getConnectionInternal, {
        connectionId: args.connectionId,
      });
      if (!connection || connection.userId !== userId || connection.source !== "enablebanking") {
        userError("connectionNotFound");
      }
    } else {
      // Before the user signs in anywhere: the plan must have room
      await ctx.runQuery(internal.billing.assertConnectionSlot, { userId });
    }

    const state = randomBytes(32).toString("base64url");
    await ctx.runMutation(internal.paypal.createAuthState, {
      userId,
      state,
      country,
      accountType: args.accountType,
      label: args.label,
      connectionId: args.connectionId,
    });

    let url: string | null;
    try {
      url = enableBankingAuthUrl(
        await enableBankingFetch(
          config,
          "POST",
          "/auth",
          "/auth",
          enableBankingAuthRequest({
            country,
            psuType: args.accountType,
            state,
            redirectUrl,
            nowMs: Date.now(),
            language: args.language,
          }),
          { maxRetries: 0 },
        ),
      );
    } catch (error) {
      // There is no connection yet that a later sync would retry
      console.error("Enable Banking auth start failed:", describeError(error));
      userError("enableBankingAuthFailed");
    }
    if (!url) userError("enableBankingAuthFailed");
    return { url };
  },
});

/**
 * Finish the authorization from the callback page: the state must be one
 * this user started (consumed once), then POST /sessions turns the code
 * into a session. A new connection is created (counted against the plan)
 * or the reconnected one gets the new session, and its sync starts in the
 * background. A session that cannot be stored (no accounts, no plan slot
 * left, the connection removed meanwhile) is closed again at once.
 */
export const completeAuth = action({
  args: { state: v.string(), code: v.string() },
  handler: async (ctx, { state, code }): Promise<{ connectionId: Id<"paypalConnections"> }> => {
    const userId = await requireUserId(ctx);
    const config = requireConfig(userId);
    await enforceUserRateLimit(ctx, "providerLink", userId);
    const pending = await ctx.runMutation(internal.paypal.consumeAuthState, { userId, state });
    if (!pending) userError("enableBankingStateInvalid");

    let mapped: ReturnType<typeof mapEnableBankingSession>;
    try {
      mapped = mapEnableBankingSession(
        // Once only: a retry would send a code Enable Banking already used
        await enableBankingFetch(config, "POST", "/sessions", "/sessions", { code }, {
          maxRetries: 0,
        }),
        Date.now() + ENABLE_BANKING_CONSENT_MS,
      );
    } catch (error) {
      // There is no connection yet that a later sync would retry
      console.error("Enable Banking session failed:", describeError(error));
      userError("enableBankingAuthFailed");
    }
    if (!mapped) userError("enableBankingAuthFailed");
    const opened = mapped.session;

    let connectionId: Id<"paypalConnections">;
    let previous: string | null = null;
    try {
      if (opened.accounts.length === 0) userError("enableBankingNoAccounts");
      const session = encrypt(JSON.stringify(opened));
      if (pending.connectionId) {
        const replaced = await ctx.runMutation(internal.paypal.replaceEnableBankingSession, {
          userId,
          connectionId: pending.connectionId,
          session,
          consentExpiresAt: mapped.consentExpiresAt,
        });
        if (!replaced) userError("connectionNotFound");
        connectionId = pending.connectionId;
        previous = replaced.previous;
      } else {
        // Throws when the plan filled up since startAuth
        connectionId = await ctx.runMutation(internal.paypal.createEnableBankingConnection, {
          userId,
          session,
          consentExpiresAt: mapped.consentExpiresAt,
          label: pending.label,
          accountType: pending.accountType,
        });
      }
    } catch (error) {
      // Nothing stores the new session: close it rather than leave it open
      await closeSession(config, opened.sessionId);
      throw error;
    }
    if (previous) {
      await ctx.scheduler.runAfter(0, internal.actions.enableBanking.closeSessionInternal, {
        session: previous,
      });
    }
    await ctx.scheduler.runAfter(0, internal.actions.enableBanking.syncConnectionInternal, {
      userId,
      connectionId,
      trigger: "manual",
    });
    return { connectionId };
  },
});

// ═══════════════════════════════════════════════════════════════
// SYNC (internal)
// ═══════════════════════════════════════════════════════════════

/**
 * Read an Enable Banking connection's balances (stored first, as the
 * complete list) and the last 90 days of transactions of every account,
 * and store them. Consent that has ended, a 401 or an ended session turns
 * the connection to needs_reauth (paypalConsentExpired) without retrying;
 * the card offers to reconnect. A failure is recorded on the connection
 * and returned as ok: false.
 */
export const syncConnectionInternal = internalAction({
  args: {
    userId: v.string(),
    connectionId: v.id("paypalConnections"),
    trigger: syncTriggerValidator,
  },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, { userId, connectionId, trigger }): Promise<{ ok: boolean }> => {
    const connection = await ctx.runQuery(internal.paypal.getConnectionInternal, {
      connectionId,
    });
    const config = enableBankingConfig(process.env, userId);
    if (
      !config ||
      !connection ||
      connection.userId !== userId ||
      connection.source !== "enablebanking" ||
      !connection.session
    ) {
      return { ok: false };
    }
    const encrypted = connection.session;

    let outcome: SyncOutcome | undefined;
    return withSyncRun(
      ctx,
      { provider: "paypal-enablebanking", userId, trigger },
      async (): Promise<{ ok: boolean }> => {
        const startedAt = Date.now();
        if (connection.consentExpiresAt !== undefined && connection.consentExpiresAt <= startedAt) {
          outcome = { status: "failed", errorCode: "paypalConsentExpired" };
          await ctx.runMutation(internal.paypal.setConnectionStatus, {
            connectionId,
            status: "needs_reauth",
            errorMessage: "paypalConsentExpired",
          });
          return { ok: false };
        }
        await ctx.runMutation(internal.paypal.setConnectionStatus, {
          connectionId,
          status: "syncing",
        });
        try {
          const session = parseEnableBankingSession(decrypt(encrypted));
          if (!session) throw new Error("Enable Banking session unreadable");

          const balanceResponses: EnableBankingBalancesResponse[] = [];
          for (const uid of session.accounts) {
            balanceResponses.push(
              (await enableBankingFetch(
                config,
                "GET",
                `/accounts/${encodeURIComponent(uid)}/balances`,
                "/accounts/{uid}/balances",
              )) as EnableBankingBalancesResponse,
            );
          }
          const balances = mapEnableBankingBalances(
            balanceResponses,
            new Date(startedAt).toISOString(),
          );
          await ctx.runMutation(internal.paypal.upsertPaypalData, {
            connectionId,
            transactions: [],
            balances,
            // An empty list is no reason to delete the stored balances
            replaceBalances: balances.length > 0,
          });

          const dateFrom = enableBankingDateFrom(startedAt);
          const raw: EnableBankingTransaction[] = [];
          for (const uid of session.accounts) {
            raw.push(...(await fetchTransactions(config, uid, dateFrom)));
          }
          const { transactions } = mapEnableBankingTransactions(raw);
          if (transactions.length > 0) {
            for (const part of chunkPaypalWrite({ transactions, balances: [] })) {
              await ctx.runMutation(internal.paypal.upsertPaypalData, {
                connectionId,
                transactions: part.transactions,
                balances: [],
              });
            }
          }

          await ctx.runMutation(internal.paypal.setConnectionStatus, {
            connectionId,
            status: "active",
            lastSyncedAt: startedAt,
          });
          return { ok: true };
        } catch (error) {
          console.error("Enable Banking sync error:", describeError(error));
          outcome = { status: "failed", errorCode: syncErrorCode(error) };
          const failure = enableBankingFailure(error);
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
 * Close a session at Enable Banking (DELETE /sessions/{id}), which ends
 * the consent at PayPal: after the connection was removed or reconnected.
 * Best effort; a session that ended already is fine.
 */
export const closeSessionInternal = internalAction({
  args: { session: v.string() }, // encrypted
  handler: async (_ctx, { session: encrypted }) => {
    // The app's key only: the user may have left the allowlist since
    const config = enableBankingAppConfig(process.env);
    if (!config) return;
    const session = readSession(encrypted);
    if (session) await closeSession(config, session.sessionId);
  },
});

/** A stored (encrypted) session, or null when it cannot be read. */
function readSession(encrypted: string): ReturnType<typeof parseEnableBankingSession> {
  try {
    return parseEnableBankingSession(decrypt(encrypted));
  } catch (error) {
    console.error("Enable Banking session unreadable:", describeError(error));
    return null;
  }
}

/**
 * Account deletion (account.ts revokeProviderAccess): close the session of
 * every Enable Banking connection the user has, so the consent at PayPal
 * ends with the account. Returns how many are still open; without the
 * app's key none can be closed. A session that cannot be read is skipped,
 * as nothing could close it.
 */
export const revokeSessionsForUser = internalAction({
  args: { userId: v.string() },
  handler: async (ctx, { userId }): Promise<{ failed: number }> => {
    const sessions = await ctx.runQuery(internal.paypal.listEnableBankingSessionsInternal, {
      userId,
    });
    if (sessions.length === 0) return { failed: 0 };
    const config = enableBankingAppConfig(process.env);
    if (!config) {
      console.error("Enable Banking: no app key to close the sessions with");
      return { failed: sessions.length };
    }
    let failed = 0;
    for (const encrypted of sessions) {
      const session = readSession(encrypted);
      if (session && !(await closeSession(config, session.sessionId))) failed++;
    }
    return { failed };
  },
});
