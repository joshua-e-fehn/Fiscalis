/**
 * PayPal REST API (ENG-329): connecting checks the app's credentials with
 * a test call and stores them encrypted, the first sync reads three years
 * in windows of at most 31 days through the one upsert, later syncs read
 * from the last one, and PayPal's refusals become the connection's status.
 * PayPal itself is a mocked fetch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { PAYPAL_MAX_WINDOW_MS } from "../../../services/banking/paypalRest";
import { PAYPAL_SYNC_STALE_MS } from "../../../services/banking/paypal";
import { INTRUDER, NOW, OWNER, newTest, type TestConvex } from "./setup.helpers";

const DAY = 24 * 60 * 60 * 1000;
const CLIENT_ID = "AbCdEfClientId0123";
const CLIENT_SECRET = "EFgHiSecret456789";

type Reply = { status: number; body: unknown };
type Route = (url: URL) => Reply | undefined;

const ok = (body: unknown): Reply => ({ status: 200, body });

const BALANCES = {
  balances: [
    {
      currency: "EUR",
      primary: true,
      total_balance: { currency_code: "EUR", value: "646.16" },
      available_balance: { currency_code: "EUR", value: "646.16" },
    },
    { currency: "USD", total_balance: { currency_code: "USD", value: "100.00" } },
  ],
  as_of_time: "2026-11-15T11:00:00+0000",
};

/** Two payments in November 2026, the second a refund of the first. */
const DETAILS = [
  {
    transaction_info: {
      transaction_id: "1AB23456CD789012E",
      transaction_event_code: "T0006",
      transaction_initiation_date: "2026-11-10T08:12:44+0000",
      transaction_updated_date: "2026-11-10T08:12:44+0000",
      transaction_amount: { currency_code: "EUR", value: "250.00" },
      fee_amount: { currency_code: "EUR", value: "-0.35" },
      transaction_status: "S",
      transaction_subject: "Order 1001",
    },
    payer_info: {
      email_address: "max@example.org",
      payer_name: { alternate_full_name: "Max Müller" },
    },
  },
  {
    transaction_info: {
      transaction_id: "2BC34567DE890123F",
      transaction_event_code: "T1107",
      transaction_initiation_date: "2026-11-12T18:40:00+0000",
      transaction_amount: { currency_code: "EUR", value: "-250.00" },
      transaction_status: "P",
      paypal_reference_id: "1AB23456CD789012E",
      paypal_reference_id_type: "TXN",
    },
  },
];

/**
 * A fake PayPal: the token for the right client id and secret, the
 * balances, and DETAILS in any window that covers their days. `routes`
 * answer first. Every request is recorded.
 */
function mockPaypal(routes: Route[] = []) {
  const requests: { url: URL; init?: RequestInit }[] = [];
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({ url, init });
    let reply = routes.map((route) => route(url)).find(Boolean);
    if (!reply && url.pathname === "/v1/oauth2/token") {
      const expected = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`;
      const auth = new Headers(init?.headers).get("authorization");
      reply =
        auth === expected
          ? ok({ access_token: "tok-1", expires_in: 32400 })
          : { status: 401, body: { error: "invalid_client" } };
    }
    if (!reply && url.pathname === "/v1/reporting/balances") reply = ok(BALANCES);
    if (!reply && url.pathname === "/v1/reporting/transactions") {
      const start = Date.parse(url.searchParams.get("start_date")!);
      const end = Date.parse(url.searchParams.get("end_date")!);
      const inWindow = DETAILS.filter((d) => {
        const at = Date.parse(d.transaction_info.transaction_initiation_date.replace("+0000", "Z"));
        return at >= start && at < end;
      });
      reply = ok({ transaction_details: inWindow, page: 1, total_pages: 1 });
    }
    reply ??= { status: 404, body: { name: "RESOURCE_NOT_FOUND" } };
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  const transactionWindows = () =>
    requests
      .filter((r) => r.url.pathname === "/v1/reporting/transactions")
      .map((r) => ({
        start: r.url.searchParams.get("start_date")!,
        end: r.url.searchParams.get("end_date")!,
        auth: new Headers(r.init?.headers).get("authorization"),
      }));
  return { fetchMock, requests, transactionWindows };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("CONVEX_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function connect(t: TestConvex, clientSecret = CLIENT_SECRET) {
  return await t.withIdentity({ subject: OWNER }).action(api.actions.paypal.connectApi, {
    clientId: CLIENT_ID,
    clientSecret,
    label: "Shop",
    accountType: "business",
  });
}

const stored = (t: TestConvex, connectionId: Id<"paypalConnections">) =>
  t.run(async (ctx) => ({
    connection: (await ctx.db.get(connectionId))!,
    transactions: await ctx.db
      .query("paypalTransactions")
      .withIndex("by_connection_date", (q) => q.eq("connectionId", connectionId))
      .collect(),
    balances: await ctx.db
      .query("paypalBalances")
      .withIndex("by_connection", (q) => q.eq("connectionId", connectionId))
      .collect(),
    runs: await ctx.db.query("syncRuns").collect(),
  }));

const connectionCount = (t: TestConvex) =>
  t.run(async (ctx) => (await ctx.db.query("paypalConnections").collect()).length);

describe("PayPal REST API", () => {
  it("connects after a test call, keeps the secret encrypted and syncs three years", async () => {
    const t = newTest();
    const paypal = mockPaypal();
    const { connectionId } = await connect(t);

    const before = await stored(t, connectionId);
    expect(before.connection).toMatchObject({
      source: "paypal_api",
      status: "syncing",
      label: "Shop",
      accountType: "business",
    });
    expect(before.connection.credentials).toBeDefined();
    expect(before.connection.credentials).not.toContain(CLIENT_SECRET);
    expect(before.connection.credentials).not.toContain(CLIENT_ID);
    const listed = await t.withIdentity({ subject: OWNER }).query(api.paypal.listConnections, {});
    expect(JSON.stringify(listed)).not.toContain(before.connection.credentials!);
    expect(listed[0]).not.toHaveProperty("credentials");

    // The test call read one day; the first sync runs in the background
    expect(paypal.transactionWindows()).toHaveLength(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const windows = paypal.transactionWindows().slice(1);
    expect(windows).toHaveLength(36);
    expect(windows[35].end).toBe("2026-11-15T12:00:00Z");
    for (const w of windows) {
      expect(w.auth).toBe("Bearer tok-1");
      expect(Date.parse(w.end) - Date.parse(w.start)).toBeLessThanOrEqual(PAYPAL_MAX_WINDOW_MS);
    }

    const after = await stored(t, connectionId);
    expect(after.connection).toMatchObject({ status: "active", lastSyncedAt: NOW });
    expect(after.connection.errorMessage).toBeUndefined();
    expect(after.transactions.map((r) => [r.paypalTransactionId, r.net, r.status])).toEqual([
      ["1AB23456CD789012E", 249.65, "S"],
      ["2BC34567DE890123F", -250, "P"],
    ]);
    expect(after.transactions[0]).toMatchObject({
      counterpartyName: "Max Müller",
      description: "Order 1001",
      source: "paypal_api",
    });
    expect(JSON.stringify(after.transactions)).not.toContain("max@example.org");
    expect(after.transactions[1].referenceTransactionId).toBe("1AB23456CD789012E");
    expect(after.balances.map((b) => [b.currency, b.currentBalance, b.asOf]).sort()).toEqual([
      ["EUR", 646.16, "2026-11-15T11:00:00.000Z"],
      ["USD", 100, "2026-11-15T11:00:00.000Z"],
    ]);
    expect(after.runs.map((r) => [r.provider, r.status])).toEqual([["paypal", "success"]]);
  });

  it("syncs from the last sync on, and drops a currency PayPal no longer lists", async () => {
    const t = newTest();
    const paypal = mockPaypal([
      // From the second sync on, the account holds EUR only
      (url) =>
        url.pathname === "/v1/reporting/balances" && Date.now() > NOW
          ? ok({ ...BALANCES, balances: [BALANCES.balances[0]], as_of_time: undefined })
          : undefined,
    ]);
    const { connectionId } = await connect(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const firstCount = paypal.transactionWindows().length;

    vi.setSystemTime(NOW + 2 * DAY);
    const result = await t
      .withIdentity({ subject: OWNER })
      .action(api.actions.paypal.syncConnection, { connectionId });
    expect(result).toEqual({ success: true });

    const windows = paypal.transactionWindows().slice(firstCount);
    expect(windows).toEqual([
      expect.objectContaining({
        start: "2026-11-08T12:00:00Z",
        end: "2026-11-17T12:00:00Z",
      }),
    ]);
    const after = await stored(t, connectionId);
    expect(after.transactions).toHaveLength(2);
    expect(after.balances.map((b) => b.currency)).toEqual(["EUR"]);
    expect(after.connection.lastSyncedAt).toBe(NOW + 2 * DAY);
  });

  it("reads a window PayPal finds too large in halves", async () => {
    const t = newTest();
    let refused = 0;
    const paypal = mockPaypal([
      (url) => {
        if (url.pathname !== "/v1/reporting/transactions") return undefined;
        const span =
          Date.parse(url.searchParams.get("end_date")!) -
          Date.parse(url.searchParams.get("start_date")!);
        // Only the window holding November's payments is too large
        const holdsPayments =
          url.searchParams.get("end_date") === "2026-11-15T12:00:00Z" && span > 2 * DAY;
        if (!holdsPayments) return undefined;
        refused++;
        return { status: 400, body: { name: "RESULTSET_TOO_LARGE" } };
      },
    ]);
    const { connectionId } = await connect(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(refused).toBeGreaterThan(0);
    expect(paypal.transactionWindows().length).toBeGreaterThan(37);
    const after = await stored(t, connectionId);
    expect(after.connection.status).toBe("active");
    expect(after.transactions).toHaveLength(2);
  });

  it("rejects wrong credentials and an app without Transaction Search, storing nothing", async () => {
    const t = newTest();
    mockPaypal();
    await expect(connect(t, "wrong-secret")).rejects.toThrow(/paypalApiCredentialsRejected/);

    mockPaypal([
      (url) =>
        url.pathname === "/v1/reporting/transactions"
          ? {
              status: 403,
              body: {
                name: "NOT_AUTHORIZED",
                message: "Authorization failed due to insufficient permissions.",
              },
            }
          : undefined,
    ]);
    await expect(connect(t)).rejects.toThrow(/paypalApiTransactionSearchDisabled/);
    expect(await connectionCount(t)).toBe(0);
  });

  it("asks for both fields before calling PayPal", async () => {
    const t = newTest();
    const paypal = mockPaypal();
    await expect(connect(t, "   ")).rejects.toThrow(/paypalApiCredentialsRequired/);
    expect(paypal.fetchMock).not.toHaveBeenCalled();
    expect(await connectionCount(t)).toBe(0);
  });

  it("asks the user to act when PayPal stops allowing the search", async () => {
    const t = newTest();
    mockPaypal();
    const { connectionId } = await connect(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    mockPaypal([
      (url) =>
        url.pathname === "/v1/reporting/transactions"
          ? { status: 403, body: { name: "NOT_AUTHORIZED" } }
          : undefined,
    ]);
    vi.setSystemTime(NOW + DAY);
    const result = await t
      .withIdentity({ subject: OWNER })
      .action(api.actions.paypal.syncConnection, { connectionId });
    expect(result).toEqual({ success: false });

    const after = await stored(t, connectionId);
    expect(after.connection).toMatchObject({
      status: "needs_reauth",
      errorMessage: "paypalApiTransactionSearchDisabled",
      // The last good sync is kept, so the next one reads from there
      lastSyncedAt: NOW,
    });
    expect(after.runs.map((r) => [r.status, r.errorCode])).toContainEqual([
      "failed",
      "http_403",
    ]);
    const notes = await t.run((ctx) => ctx.db.query("notifications").collect());
    expect(notes.map((n) => n.type)).toContain("connectionReauth");
  });

  it("stores the balances before the history and goes on from the last stored window", async () => {
    const t = newTest();
    // After the test call, every window from a year back on is refused
    let refuseRecent = false;
    const cutoff = NOW - 365 * DAY;
    const paypal = mockPaypal([
      (url) =>
        refuseRecent &&
        url.pathname === "/v1/reporting/transactions" &&
        Date.parse(url.searchParams.get("start_date")!) >= cutoff
          ? { status: 403, body: { name: "NOT_AUTHORIZED" } }
          : undefined,
    ]);
    const { connectionId } = await connect(t);
    refuseRecent = true;
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const failed = await stored(t, connectionId);
    expect(failed.connection.status).toBe("needs_reauth");
    expect(failed.connection.lastSyncedAt).toBeUndefined();
    // The balances do not wait for the history
    expect(failed.balances.map((b) => b.currency).sort()).toEqual(["EUR", "USD"]);
    const stoppedAt = failed.connection.syncedThrough!;
    expect(stoppedAt).toBeLessThanOrEqual(cutoff + PAYPAL_MAX_WINDOW_MS);
    expect(stoppedAt).toBeGreaterThan(NOW - 3 * 365 * DAY);

    // The next sync reads from the cursor (less the overlap), not three years
    refuseRecent = false;
    const before = paypal.transactionWindows().length;
    const result = await t
      .withIdentity({ subject: OWNER })
      .action(api.actions.paypal.syncConnection, { connectionId });
    expect(result).toEqual({ success: true });
    const windows = paypal.transactionWindows().slice(before);
    expect(Date.parse(windows[0].start)).toBe(stoppedAt - 7 * DAY);
    const after = await stored(t, connectionId);
    expect(after.connection.status).toBe("active");
    expect(after.connection.lastSyncedAt).toBeGreaterThanOrEqual(NOW);
    expect(after.transactions).toHaveLength(2);
  });

  it("reads a long history across several actions, each going on where the last stopped", async () => {
    const t = newTest();
    // Every transactions request takes 30 seconds
    const paypal = mockPaypal([
      (url) => {
        if (url.pathname === "/v1/reporting/transactions") {
          vi.setSystemTime(Date.now() + 30_000);
        }
        return undefined;
      },
    ]);
    const { connectionId } = await connect(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const syncRequests = paypal.requests.slice(3).map((r) => r.url.pathname);
    // Balances first, then the history
    expect(syncRequests.slice(0, 2)).toEqual(["/v1/oauth2/token", "/v1/reporting/balances"]);
    const windows = paypal.transactionWindows().slice(1);
    for (let i = 1; i < windows.length; i++) {
      // Continuous: no window read twice, none left out
      expect(windows[i].start).toBe(windows[i - 1].end);
    }
    const after = await stored(t, connectionId);
    expect(after.runs.length).toBeGreaterThan(1);
    expect(after.runs.every((r) => r.status === "success")).toBe(true);
    expect(after.connection.status).toBe("active");
    expect(after.connection.lastSyncedAt).toBeGreaterThan(NOW);
    expect(after.transactions).toHaveLength(2);
  });

  it("leaves a running sync alone and starts one a stopped action left behind", async () => {
    const t = newTest();
    const paypal = mockPaypal();
    const { connectionId } = await connect(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const setSyncing = (updatedAt: number) =>
      t.run((ctx) => ctx.db.patch(connectionId, { status: "syncing", updatedAt }));
    const sync = () =>
      t.withIdentity({ subject: OWNER }).action(api.actions.paypal.syncConnection, { connectionId });

    vi.setSystemTime(NOW + DAY);
    await setSyncing(Date.now() - 60_000);
    const requests = paypal.requests.length;
    expect(await sync()).toEqual({ success: true });
    expect(paypal.requests).toHaveLength(requests);

    await setSyncing(Date.now() - PAYPAL_SYNC_STALE_MS);
    expect(await sync()).toEqual({ success: true });
    expect(paypal.requests.length).toBeGreaterThan(requests);
    expect((await stored(t, connectionId)).connection).toMatchObject({
      status: "active",
      lastSyncedAt: NOW + DAY,
    });
  });

  it("does not sync another user's connection", async () => {
    const t = newTest();
    mockPaypal();
    const { connectionId } = await connect(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await expect(
      t
        .withIdentity({ subject: INTRUDER })
        .action(api.actions.paypal.syncConnection, { connectionId }),
    ).rejects.toThrow(/connectionNotFound/);
  });
});
