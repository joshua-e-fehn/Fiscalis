/**
 * Equities activity (ENG-349): SnapTrade activities, Bitpanda security
 * trades and bank depot trades in one list, placed in the subcategory of
 * the holding (or of the security once sold out), converted to EUR at the
 * rate of their date; a team reads its sharing members' rows with owners.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { INTRUDER, NOW, OWNER, newTest, seedUser, type TestConvex } from "./setup.helpers";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const DAY = 86_400_000;
const FIRST = { numItems: 100, cursor: null };
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

async function brokerAccount(t: TestConvex, userId = OWNER) {
  return await t.run(async (ctx) => {
    const account = await ctx.db
      .query("brokerAccounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    return account!._id;
  });
}

describe("equities activity", () => {
  it("lists each provider's equities rows in their subcategory, newest first", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    const accountId = await brokerAccount(t);
    const connectionId = await t.run(async (ctx) =>
      (await ctx.db.query("bitpandaConnections").first())!._id,
    );
    await t.run(async (ctx) => {
      // A USD dividend on the held SAP, at the rate of its day
      await ctx.db.insert("fxRates", {
        date: iso(NOW - 10 * DAY),
        currency: "USD",
        unitsPerEur: 1.25,
        fetchedAt: NOW,
      });
      await ctx.db.insert("brokerTransactions", {
        userId: OWNER,
        accountId,
        snaptradeActivityId: "div-sap",
        type: "DIVIDEND",
        symbol: "SAP",
        amount: 50,
        currency: "USD",
        tradeDate: iso(NOW - 10 * DAY),
        createdAt: NOW,
      });
      // Account cash: no symbol, left out
      await ctx.db.insert("brokerTransactions", {
        userId: OWNER,
        accountId,
        snaptradeActivityId: "deposit",
        type: "CONTRIBUTION",
        amount: 1000,
        currency: "EUR",
        tradeDate: iso(NOW - 5 * DAY),
        createdAt: NOW,
      });
      // A sold-out Bitpanda stock, and a trade of unknown type not held
      await ctx.db.insert("bitpandaTransactions", {
        userId: OWNER,
        connectionId,
        bitpandaTransactionId: "tsla",
        type: "sell",
        symbol: "TSLA",
        assetType: "stock",
        quantity: 2,
        amount: 500,
        currency: "EUR",
        fees: 1,
        transactionDate: new Date(NOW - 2 * DAY).toISOString(),
        createdAt: NOW,
      });
      await ctx.db.insert("bitpandaTransactions", {
        userId: OWNER,
        connectionId,
        bitpandaTransactionId: "mystery",
        type: "buy",
        symbol: "PEPE",
        assetType: "unknown",
        quantity: 1000,
        amount: 10,
        currency: "EUR",
        transactionDate: new Date(NOW - 3 * DAY).toISOString(),
        createdAt: NOW,
      });
    });

    const owner = t.withIdentity({ subject: OWNER });
    const { page: rows, isDone } = await owner.query(api.categories.getEquitiesTransactions, {
      paginationOpts: FIRST,
    });
    expect(isDone).toBe(true);

    // Seeded: VWCE and SAP buys (SnapTrade), the depot fund buy; crypto
    // buys on Bitpanda are not equities
    expect(rows.map((r) => [r.provider, r.symbol, r.type, r.subcategory])).toEqual([
      ["bitpanda", "TSLA", "sell", "stocks"],
      ["snaptrade", "SAP", "dividend", "stocks"],
      ["plaid", "A2N812", "buy", "stocks"],
      ["snaptrade", "VWCE", "buy", "etfs"],
      ["snaptrade", "SAP", "buy", "stocks"],
    ]);
    const dividend = rows.find((r) => r.type === "dividend")!;
    expect(dividend).toMatchObject({ amount: 50, currency: "USD", name: "SAP SE" });
    expect(dividend.amountBase).toBeCloseTo(40, 6);
    expect(rows[0]).toMatchObject({ amountBase: 500, fee: 1, feeBase: 1 });
    const depot = rows.find((r) => r.provider === "plaid")!;
    expect(depot).toMatchObject({ isin: "DE000A2N8127", amount: 1760.32, quantity: 2 });

    const etfs = await owner.query(api.categories.getEquitiesTransactions, {
      subcategory: "etfs",
      paginationOpts: FIRST,
    });
    expect(etfs.page.map((r) => r.symbol)).toEqual(["VWCE"]);

    // Paged: two rows, then the rest after the cursor, every row once
    const first = await owner.query(api.categories.getEquitiesTransactions, {
      paginationOpts: { numItems: 2, cursor: null },
    });
    expect(first.page).toHaveLength(2);
    expect(first.isDone).toBe(false);
    const rest = await owner.query(api.categories.getEquitiesTransactions, {
      paginationOpts: { numItems: 100, cursor: first.continueCursor },
    });
    expect([...first.page, ...rest.page].map((r) => r.id)).toEqual(rows.map((r) => r.id));
    expect(rest.isDone).toBe(true);

    // Signed out: nothing
    expect(
      (await t.query(api.categories.getEquitiesTransactions, { paginationOpts: FIRST })).page,
    ).toEqual([]);
  });

  it("lists a manual subcategory's valuation history in EUR", async () => {
    const t = newTest();
    await t.run(async (ctx) => {
      await ctx.db.insert("manualAssets", {
        userId: OWNER,
        category: "equities",
        subcategory: "private",
        name: "Startup GmbH",
        currency: "EUR",
        valuations: [
          { date: "2026-01-01", value: 10_000 },
          { date: "2026-06-01", value: 15_000 },
        ],
        createdAt: NOW,
        updatedAt: NOW,
      });
    });
    const history = await t
      .withIdentity({ subject: OWNER })
      .query(api.manualAssets.valuationHistory, { category: "equities", subcategory: "private" });
    expect(history).toHaveLength(1);
    expect(history[0].valuations).toEqual([
      { date: "2026-06-01", value: 15_000, change: 5_000, valueBase: 15_000, changeBase: 5_000 },
      { date: "2026-01-01", value: 10_000, change: null, valueBase: 10_000, changeBase: null },
    ]);
    expect(
      await t
        .withIdentity({ subject: INTRUDER })
        .query(api.manualAssets.valuationHistory, { category: "equities", subcategory: "private" }),
    ).toEqual([]);
  });

  it("reads a team's sharing members' rows with their owners", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    await seedUser(t, INTRUDER);
    await t.run((ctx) =>
      ctx.db.insert("planGrants", { userId: OWNER, plan: "pro", reason: "complimentary", grantedAt: NOW }),
    );
    const owner = t.withIdentity({ subject: OWNER, name: "Olivia" });
    const teamId = await owner.mutation(api.teams.createTeam, { name: "Household" });

    const args = { teamId, paginationOpts: FIRST };
    expect((await owner.query(api.teamViews.getEquitiesTransactions, args)).page).toEqual([]);
    await owner.mutation(api.teams.setSharing, { teamId, sharing: true });
    const { page: rows } = await owner.query(api.teamViews.getEquitiesTransactions, args);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.owner.isMe)).toBe(true);

    // Paged across the merged list: one row a page, none lost or repeated
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const page: { page: { id: string }[]; isDone: boolean; continueCursor: string } =
        await owner.query(api.teamViews.getEquitiesTransactions, {
          teamId,
          paginationOpts: { numItems: 1, cursor },
        });
      seen.push(...page.page.map((r) => r.id));
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    expect(seen).toEqual(rows.map((r) => r.id));

    await expect(
      t.withIdentity({ subject: INTRUDER }).query(api.teamViews.getEquitiesTransactions, args),
    ).rejects.toThrow();
  });

  it("keeps sold-out and option rows on their sub-page and counts a reinvested dividend once", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    const accountId = await brokerAccount(t);
    const tx = (id: string, fields: Record<string, unknown>) =>
      t.run((ctx) =>
        ctx.db.insert("brokerTransactions", {
          userId: OWNER,
          accountId,
          snaptradeActivityId: id,
          type: "BUY",
          amount: 100,
          currency: "EUR",
          tradeDate: iso(NOW - DAY),
          createdAt: NOW,
          ...fields,
        }),
      );
    // Sold out: typed at sync, typed by its stored quote type, untyped
    await tx("etf-sell", { type: "SELL", symbol: "IWDA", assetType: "etf" });
    await tx("stock-sell", { type: "SELL", symbol: "OLDCO" });
    await tx("mystery", { type: "SELL", symbol: "MYST" });
    await t.run((ctx) =>
      ctx.db.insert("securityMetadata", {
        key: "OLDCO",
        symbol: "OLDCO",
        quoteType: "EQUITY",
        topHoldings: [],
        sectorWeights: {},
        source: "yahoo",
        fetchedAt: NOW,
      }),
    );
    // A closed option: expired, by its contract
    await tx("expiry", {
      type: "OPTIONEXPIRATION",
      optionSymbol: "AAPL  250117C00150000",
      amount: 0,
    });
    // An exercise reported under the held underlying: still Options
    await tx("exercise", { type: "OPTIONEXERCISE", symbol: "SAP", amount: 0 });
    // SAP (held): dividend, its reinvestment and the broker's BUY of it
    await tx("sap-div", { type: "DIVIDEND", symbol: "SAP", amount: 40, tradeDate: iso(NOW - 3 * DAY) });
    await tx("sap-rei", { type: "REI", symbol: "SAP", amount: 40, quantity: 0.2, tradeDate: iso(NOW - 3 * DAY) });
    await tx("sap-buy", { type: "BUY", symbol: "SAP", amount: -40, quantity: 0.2, tradeDate: iso(NOW - 3 * DAY) });

    const owner = t.withIdentity({ subject: OWNER });
    const read = async (subcategory?: "etfs" | "stocks" | "options" | "unknown") =>
      (
        await owner.query(api.categories.getEquitiesTransactions, {
          ...(subcategory ? { subcategory } : {}),
          paginationOpts: FIRST,
        })
      ).page;

    expect((await read("etfs")).map((r) => r.symbol)).toContain("IWDA");
    expect((await read("stocks")).map((r) => r.symbol)).toContain("OLDCO");
    expect((await read("unknown")).map((r) => r.symbol)).toEqual(["MYST"]);
    const options = await read("options");
    expect(options.map((r) => [r.symbol, r.rawType]).sort()).toEqual([
      ["AAPL  250117C00150000", "OPTIONEXPIRATION"],
      ["SAP", "OPTIONEXERCISE"],
    ]);

    // The dividend counts once: the REI repeats the dividend's BUY
    const sap = (await read("stocks")).filter(
      (r) => r.symbol === "SAP" && r.date === iso(NOW - 3 * DAY),
    );
    expect(Object.fromEntries(sap.map((r) => [r.rawType, r.type]))).toEqual({
      DIVIDEND: "dividend",
      REI: "other",
      BUY: "buy",
    });
  });

  it("backfills a stored activity's type on the next sync", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    const accountId = await brokerAccount(t);
    const base = {
      snaptradeActivityId: "old",
      type: "SELL",
      symbol: "IWDA",
      amount: 10,
      currency: "EUR",
      tradeDate: iso(NOW - DAY),
    };
    await t.mutation(internal.brokers.upsertTransactions, {
      userId: OWNER,
      accountId,
      activities: [base],
    });
    // Before the history is fetched with types: a whole fetch
    expect(await t.query(internal.brokers.getNewestTransactionDate, { accountId })).toBeNull();
    await t.mutation(internal.brokers.upsertTransactions, {
      userId: OWNER,
      accountId,
      activities: [{ ...base, assetType: "etf" }],
    });
    await t.mutation(internal.brokers.markActivitiesTyped, { accountId });
    const stored = await t.run((ctx) =>
      ctx.db
        .query("brokerTransactions")
        .withIndex("by_snaptrade_id", (q) => q.eq("snaptradeActivityId", "old"))
        .collect(),
    );
    expect(stored).toHaveLength(1);
    expect(stored[0].assetType).toBe("etf");
    expect(await t.query(internal.brokers.getNewestTransactionDate, { accountId })).not.toBeNull();
  });
});

describe("team equities activity, a depot shared by two members (ENG-404)", () => {
  it("lists each member's copy of a depot trade once, under a distinct id", async () => {
    const PARTNER = "user_partner";
    const t = newTest();
    // The demo data gives both the same depot trade (depot 0123456789)
    await seedUser(t, OWNER);
    await seedUser(t, PARTNER);
    await t.run((ctx) =>
      ctx.db.insert("planGrants", { userId: OWNER, plan: "pro", reason: "complimentary", grantedAt: NOW }),
    );
    const owner = t.withIdentity({ subject: OWNER, name: "Olivia" });
    const partner = t.withIdentity({ subject: PARTNER, name: "Pat" });
    const teamId = await owner.mutation(api.teams.createTeam, { name: "Household" });
    const { token } = await owner.action(api.teams.createInvite, { teamId, role: "member" });
    await partner.mutation(api.teams.acceptInvite, { token });
    await owner.mutation(api.teams.setSharing, { teamId, sharing: true });
    await partner.mutation(api.teams.setSharing, { teamId, sharing: true });

    const { page: rows } = await owner.query(api.teamViews.getEquitiesTransactions, {
      teamId,
      paginationOpts: FIRST,
    });
    // Every id unique: one React key per row
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    const depot = rows.filter((r) => r.id.includes("depot:"));
    expect(depot.length).toBeGreaterThan(0);
    // One copy per owner, as the team holdings count it
    const mine = depot.filter((r) => r.owner.isMe);
    const theirs = depot.filter((r) => !r.owner.isMe);
    expect(mine.length).toBe(theirs.length);
    expect(mine.map((r) => r.isin).sort()).toEqual(theirs.map((r) => r.isin).sort());
  });
});
