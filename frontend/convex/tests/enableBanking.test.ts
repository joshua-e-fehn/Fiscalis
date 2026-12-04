/**
 * PayPal through Enable Banking (ENG-330): the source is closed to users
 * outside ENABLE_BANKING_ALLOWED_USER_IDS, an authorization's state is
 * bound to the user and used once, the session is stored encrypted, a
 * sync reads balances and paged transactions through the one upsert, and
 * an ended consent asks the user to reconnect. Enable Banking is a mocked
 * fetch that checks each request's RS256 JWT against a generated key.
 */
import { createVerify, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ENABLE_BANKING_AUTH_TTL_MS } from "../../../services/banking/paypalEnableBanking";
import { INTRUDER, NOW, OWNER, newTest, type TestConvex } from "./setup.helpers";

const DAY = 24 * 60 * 60 * 1000;
const APP_ID = "cf589be3-3755-465b-a8df-a90a16a31403";
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

type Reply = { status: number; body: unknown };
type Route = (url: URL, init?: RequestInit) => Reply | undefined;
const ok = (body: unknown): Reply => ({ status: 200, body });

/** Whether a request carries a JWT this app signed, as Enable Banking checks it. */
function validJwt(init?: RequestInit): boolean {
  const auth = new Headers(init?.headers).get("authorization") ?? "";
  const [header, body, signature] = auth.replace(/^Bearer /, "").split(".");
  if (!header || !body || !signature) return false;
  const h = JSON.parse(Buffer.from(header, "base64url").toString()) as Record<string, unknown>;
  const b = JSON.parse(Buffer.from(body, "base64url").toString()) as Record<string, number | string>;
  const signed = createVerify("RSA-SHA256")
    .update(`${header}.${body}`)
    .verify(publicKey, Buffer.from(signature, "base64url"));
  return (
    signed &&
    h.alg === "RS256" &&
    h.kid === APP_ID &&
    b.iss === "enablebanking.com" &&
    b.aud === "api.enablebanking.com" &&
    Number(b.exp) - Number(b.iat) <= 86400
  );
}

const BALANCES = {
  balances: [
    { balance_type: "ITAV", balance_amount: { currency: "EUR", amount: "120.00" } },
    { balance_type: "CLBD", balance_amount: { currency: "EUR", amount: "123.45" } },
  ],
};

const PAGE_1 = {
  transactions: [
    {
      entry_reference: "1AB23456CD789012E",
      transaction_amount: { currency: "EUR", amount: "25.99" },
      creditor: { name: "Coffee Shop" },
      credit_debit_indicator: "DBIT",
      status: "BOOK",
      booking_date: "2026-11-10",
      remittance_information: ["Order 1001"],
    },
  ],
  continuation_key: "page-2",
};
const PAGE_2 = {
  transactions: [
    {
      entry_reference: "2BC34567DE890123F",
      transaction_amount: { currency: "EUR", amount: "50.00" },
      debtor: { name: "Erika Muster" },
      credit_debit_indicator: "CRDT",
      status: "PDNG",
      transaction_date: "2026-11-12",
    },
  ],
  continuation_key: null,
};

/**
 * A fake Enable Banking: POST /auth, POST /sessions (session `sessionId`
 * with account acc-1), the balances and two pages of transactions, DELETE
 * /sessions. A request without a valid JWT gets 401. `routes` answer first.
 */
function mockEnableBanking(routes: Route[] = [], sessionId = () => "sess-1") {
  const requests: { url: URL; init?: RequestInit; body?: Record<string, unknown> }[] = [];
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    requests.push({ url, init, body });
    let reply = routes.map((route) => route(url, init)).find(Boolean);
    if (!reply && !validJwt(init)) reply = { status: 401, body: { error: "UNAUTHORIZED_ACCESS" } };
    const method = init?.method ?? "GET";
    if (!reply && method === "POST" && url.pathname === "/auth") {
      reply = ok({ url: "https://auth.enablebanking.com/ais/start?sessionid=a1" });
    }
    if (!reply && method === "POST" && url.pathname === "/sessions") {
      reply = ok({
        session_id: sessionId(),
        accounts: [{ uid: "acc-1", account_id: { iban: "DE00SECRETIBAN" }, name: "Max" }],
        access: { valid_until: "2027-05-14T12:00:00.000000+00:00" },
      });
    }
    if (!reply && method === "DELETE") reply = ok({ message: "OK" });
    if (!reply && url.pathname === "/accounts/acc-1/balances") reply = ok(BALANCES);
    if (!reply && url.pathname === "/accounts/acc-1/transactions") {
      reply = ok(url.searchParams.get("continuation_key") === "page-2" ? PAGE_2 : PAGE_1);
    }
    reply ??= { status: 404, body: { error: "ACCOUNT_DOES_NOT_EXIST" } };
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  const paths = () => requests.map((r) => `${r.init?.method ?? "GET"} ${r.url.pathname}`);
  return { requests, paths };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("CONVEX_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("ENABLE_BANKING_ALLOWED_USER_IDS", `user_someone,${OWNER}`);
  vi.stubEnv("ENABLE_BANKING_APP_ID", APP_ID);
  vi.stubEnv("ENABLE_BANKING_PRIVATE_KEY", Buffer.from(privateKey).toString("base64"));
  vi.stubEnv("SITE_URL", "https://fiscalis.dev");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const as = (t: TestConvex, subject = OWNER) => t.withIdentity({ subject });

async function start(
  t: TestConvex,
  args: { connectionId?: Id<"paypalConnections">; subject?: string } = {},
) {
  return await as(t, args.subject).action(api.actions.enableBanking.startAuth, {
    country: "de",
    accountType: "personal",
    label: "Personal",
    connectionId: args.connectionId,
    language: "de",
  });
}

/** The state the last POST /auth carried. */
const lastState = (eb: ReturnType<typeof mockEnableBanking>) =>
  eb.requests.filter((r) => r.url.pathname === "/auth").at(-1)!.body!.state as string;

async function connect(t: TestConvex, eb: ReturnType<typeof mockEnableBanking>) {
  await start(t);
  const { connectionId } = await as(t).action(api.actions.enableBanking.completeAuth, {
    state: lastState(eb),
    code: "code-1",
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  return connectionId;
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
    notifications: await ctx.db.query("notifications").collect(),
    states: await ctx.db.query("paypalAuthStates").collect(),
  }));

describe("Enable Banking gate", () => {
  it("is open to allowlisted users with an app id and a key only", async () => {
    const t = newTest();
    mockEnableBanking();
    expect(await as(t).query(api.paypal.enableBankingAvailable, {})).toBe(true);
    expect(await as(t, INTRUDER).query(api.paypal.enableBankingAvailable, {})).toBe(false);
    expect(await t.query(api.paypal.enableBankingAvailable, {})).toBe(false);
    await expect(start(t, { subject: INTRUDER })).rejects.toThrow(/enableBankingNotAvailable/);

    vi.stubEnv("ENABLE_BANKING_PRIVATE_KEY", "");
    expect(await as(t).query(api.paypal.enableBankingAvailable, {})).toBe(false);
    await expect(start(t)).rejects.toThrow(/enableBankingNotAvailable/);
  });

  it("refuses a country Enable Banking does not list PayPal for", async () => {
    const t = newTest();
    mockEnableBanking();
    await expect(
      as(t).action(api.actions.enableBanking.startAuth, { country: "GB", accountType: "personal" }),
    ).rejects.toThrow(/enableBankingNotAvailable/);
  });
});

describe("PayPal through Enable Banking", () => {
  it("authorizes, stores the session encrypted and syncs balances and paged transactions", async () => {
    const t = newTest();
    const eb = mockEnableBanking();
    const { url } = await start(t);
    expect(url).toBe("https://auth.enablebanking.com/ais/start?sessionid=a1");

    const auth = eb.requests[0].body!;
    expect(auth).toMatchObject({
      aspsp: { name: "PayPal", country: "DE" },
      redirect_url: "https://fiscalis.dev/integrations/paypal/callback",
      psu_type: "personal",
      language: "de",
    });
    expect(typeof auth.state).toBe("string");
    expect((auth.state as string).length).toBeGreaterThanOrEqual(32);
    const validUntil = Date.parse((auth.access as { valid_until: string }).valid_until);
    expect(validUntil - NOW).toBeLessThanOrEqual(180 * DAY);
    expect(validUntil - NOW).toBeGreaterThan(179 * DAY);

    const { connectionId } = await as(t).action(api.actions.enableBanking.completeAuth, {
      state: auth.state as string,
      code: "code-1",
    });
    expect(eb.requests[1].body).toEqual({ code: "code-1" });

    const before = await stored(t, connectionId);
    expect(before.connection).toMatchObject({
      source: "enablebanking",
      status: "syncing",
      label: "Personal",
      accountType: "personal",
      consentExpiresAt: Date.parse("2027-05-14T12:00:00Z"),
    });
    expect(before.connection.session).toBeDefined();
    expect(before.connection.session).not.toContain("sess-1");
    expect(before.connection.session).not.toContain("acc-1");
    expect(before.states).toEqual([]);
    const listed = await as(t).query(api.paypal.listConnections, {});
    expect(listed[0]).not.toHaveProperty("session");

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(eb.paths().slice(2)).toEqual([
      "GET /accounts/acc-1/balances",
      "GET /accounts/acc-1/transactions",
      "GET /accounts/acc-1/transactions",
    ]);
    const pages = eb.requests.filter((r) => r.url.pathname.endsWith("/transactions"));
    expect(pages[0].url.searchParams.get("date_from")).toBe("2026-08-18");
    expect(pages[1].url.searchParams.get("continuation_key")).toBe("page-2");

    const after = await stored(t, connectionId);
    expect(after.connection).toMatchObject({ status: "active", lastSyncedAt: NOW });
    expect(after.balances.map((b) => [b.currency, b.currentBalance, b.availableBalance])).toEqual([
      ["EUR", 123.45, 120],
    ]);
    expect(
      after.transactions.map((r) => [r.paypalTransactionId, r.net, r.counterpartyName, r.status]),
    ).toEqual([
      ["1AB23456CD789012E", -25.99, "Coffee Shop", "BOOK"],
      ["2BC34567DE890123F", 50, "Erika Muster", "PDNG"],
    ]);
    expect(after.transactions[0].source).toBe("enablebanking");
    expect(JSON.stringify(after)).not.toContain("SECRETIBAN");
    expect(after.runs.map((r) => [r.provider, r.status])).toEqual([
      ["paypal-enablebanking", "success"],
    ]);
  });

  it("accepts a state once, only from the user who started it, and not after it expired", async () => {
    const t = newTest();
    const eb = mockEnableBanking();
    await start(t);
    const state = lastState(eb);
    const complete = (subject = OWNER) =>
      as(t, subject).action(api.actions.enableBanking.completeAuth, { state, code: "c" });

    vi.stubEnv("ENABLE_BANKING_ALLOWED_USER_IDS", `${OWNER},${INTRUDER}`);
    await expect(complete(INTRUDER)).rejects.toThrow(/enableBankingStateInvalid/);
    await complete();
    await expect(complete()).rejects.toThrow(/enableBankingStateInvalid/);

    await start(t);
    vi.setSystemTime(NOW + ENABLE_BANKING_AUTH_TTL_MS + 1000);
    await expect(
      as(t).action(api.actions.enableBanking.completeAuth, { state: lastState(eb), code: "c" }),
    ).rejects.toThrow(/enableBankingStateInvalid/);
    // Only the successful one reached POST /sessions
    expect(eb.paths().filter((p) => p === "POST /sessions")).toHaveLength(1);
  });

  it("asks to reconnect when the session ended, and reconnects the same connection", async () => {
    const t = newTest();
    let ended = false;
    let session = 0;
    const eb = mockEnableBanking(
      [
        (url) =>
          ended && url.pathname.startsWith("/accounts/")
            ? { status: 401, body: { error: "EXPIRED_SESSION", message: "Session is expired" } }
            : undefined,
      ],
      () => `sess-${++session}`,
    );
    const connectionId = await connect(t, eb);

    ended = true;
    vi.setSystemTime(NOW + DAY);
    expect(
      await as(t).action(api.actions.paypal.syncConnection, { connectionId }),
    ).toEqual({ success: false });
    const failed = await stored(t, connectionId);
    expect(failed.connection).toMatchObject({
      status: "needs_reauth",
      errorMessage: "paypalConsentExpired",
      lastSyncedAt: NOW,
    });
    expect(failed.notifications.map((n) => n.type)).toContain("connectionReauth");
    expect(failed.balances).toHaveLength(1);

    ended = false;
    await start(t, { connectionId });
    const reconnected = await as(t).action(api.actions.enableBanking.completeAuth, {
      state: lastState(eb),
      code: "code-2",
    });
    expect(reconnected.connectionId).toBe(connectionId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const after = await stored(t, connectionId);
    expect(after.connection).toMatchObject({ status: "active", lastSyncedAt: NOW + DAY });
    expect(after.connection.errorMessage).toBeUndefined();
    expect(await t.run((ctx) => ctx.db.query("paypalConnections").collect())).toHaveLength(1);
    // The replaced session was closed at Enable Banking
    expect(eb.paths()).toContain("DELETE /sessions/sess-1");
  });

  it("warns a week before the consent ends, and stops at its end without a request", async () => {
    const t = newTest();
    const eb = mockEnableBanking();
    const connectionId = await connect(t, eb);
    expect((await stored(t, connectionId)).notifications).toEqual([]);

    // Ten days out: inside a bank consent's 14-day notice, not inside this one's 7
    await t.run((ctx) => ctx.db.patch(connectionId, { consentExpiresAt: NOW + 10 * DAY }));
    await as(t).action(api.actions.paypal.syncConnection, { connectionId });
    expect((await stored(t, connectionId)).notifications).toEqual([]);

    await t.run((ctx) => ctx.db.patch(connectionId, { consentExpiresAt: NOW + 6 * DAY }));
    await as(t).action(api.actions.paypal.syncConnection, { connectionId });
    const warned = (await stored(t, connectionId)).notifications;
    expect(warned.map((n) => [n.type, n.params?.at])).toEqual([
      ["consentExpiring", NOW + 6 * DAY],
    ]);

    vi.setSystemTime(NOW + 7 * DAY);
    const requests = eb.requests.length;
    await as(t).action(api.actions.paypal.syncConnection, { connectionId });
    expect(eb.requests).toHaveLength(requests);
    expect((await stored(t, connectionId)).connection).toMatchObject({
      status: "needs_reauth",
      errorMessage: "paypalConsentExpired",
    });
  });

  it("is part of the daily sync while the user is allowlisted", async () => {
    const t = newTest();
    const eb = mockEnableBanking();
    await connect(t, eb);
    const syncAll = () =>
      t.action(internal.actions.paypal.syncAllForUserInternal, {
        userId: OWNER,
        trigger: "scheduled",
      });

    vi.setSystemTime(NOW + DAY);
    expect(await syncAll()).toEqual({ success: true, connectionsSynced: 1 });

    vi.stubEnv("ENABLE_BANKING_ALLOWED_USER_IDS", "user_someone");
    const requests = eb.requests.length;
    expect(await syncAll()).toEqual({ success: true, connectionsSynced: 0 });
    expect(eb.requests).toHaveLength(requests);
  });

  it("closes the session when the connection is removed, and syncs no one else's", async () => {
    const t = newTest();
    const eb = mockEnableBanking();
    const connectionId = await connect(t, eb);
    await expect(
      as(t, INTRUDER).action(api.actions.paypal.syncConnection, { connectionId }),
    ).rejects.toThrow(/connectionNotFound/);
    await expect(start(t, { connectionId, subject: INTRUDER })).rejects.toThrow(
      /enableBankingNotAvailable/,
    );

    await as(t).mutation(api.paypal.deleteConnection, { connectionId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(eb.paths().at(-1)).toBe("DELETE /sessions/sess-1");
    const left = await t.run(async (ctx) => ({
      connections: await ctx.db.query("paypalConnections").collect(),
      transactions: await ctx.db.query("paypalTransactions").collect(),
    }));
    expect(left).toEqual({ connections: [], transactions: [] });
  });

  it("closes the sessions when the account is deleted", async () => {
    const t = newTest();
    const eb = mockEnableBanking();
    await connect(t, eb);
    expect(
      await t.action(internal.actions.enableBanking.revokeSessionsForUser, { userId: INTRUDER }),
    ).toEqual({ failed: 0 });
    expect(eb.paths()).not.toContain("DELETE /sessions/sess-1");

    await t.action(internal.account.deleteUserData, { userId: OWNER, deleteClerkUser: false });
    expect(eb.paths()).toContain("DELETE /sessions/sess-1");
  });

  it("counts a session Enable Banking could not close as still open", async () => {
    const t = newTest();
    let down = false;
    const eb = mockEnableBanking([
      (url, init) =>
        down && init?.method === "DELETE" ? { status: 503, body: { error: "ASPSP_ERROR" } } : undefined,
    ]);
    await connect(t, eb);
    down = true;
    vi.useRealTimers(); // the DELETE is retried after real delays
    expect(
      await t.action(internal.actions.enableBanking.revokeSessionsForUser, { userId: OWNER }),
    ).toEqual({ failed: 1 });
    expect(eb.paths().filter((p) => p === "DELETE /sessions/sess-1")).toHaveLength(3);
  });

  it("closes a new session it cannot store, and sends the code only once", async () => {
    const t = newTest();
    const eb = mockEnableBanking([
      (url, init) =>
        init?.method === "POST" && url.pathname === "/sessions"
          ? ok({ session_id: "sess-empty", accounts: [], access: { valid_until: "2027-05-14T12:00:00Z" } })
          : undefined,
    ]);
    await start(t);
    await expect(
      as(t).action(api.actions.enableBanking.completeAuth, { state: lastState(eb), code: "c1" }),
    ).rejects.toThrow(/enableBankingNoAccounts/);
    expect(eb.paths()).toContain("DELETE /sessions/sess-empty");
    expect(await t.run((ctx) => ctx.db.query("paypalConnections").collect())).toEqual([]);

    // A transient failure of POST /sessions is not retried with the used code
    const failing = mockEnableBanking([
      (url, init) =>
        init?.method === "POST" && url.pathname === "/sessions"
          ? { status: 503, body: { error: "ASPSP_ERROR" } }
          : undefined,
    ]);
    await start(t);
    const complete = as(t).action(api.actions.enableBanking.completeAuth, {
      state: lastState(failing),
      code: "c2",
    });
    await expect(complete).rejects.toThrow(/enableBankingAuthFailed/);
    expect(failing.paths().filter((p) => p === "POST /sessions")).toHaveLength(1);
  });

  it("closes the new session when the reconnected connection was removed meanwhile", async () => {
    const t = newTest();
    let session = 0;
    const eb = mockEnableBanking([], () => `sess-${++session}`);
    const connectionId = await connect(t, eb);
    await start(t, { connectionId });
    await as(t).mutation(api.paypal.deleteConnection, { connectionId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await expect(
      as(t).action(api.actions.enableBanking.completeAuth, { state: lastState(eb), code: "c2" }),
    ).rejects.toThrow(/connectionNotFound/);
    expect(eb.paths()).toContain("DELETE /sessions/sess-2");
  });
});
