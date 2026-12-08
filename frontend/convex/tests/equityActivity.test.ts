/**
 * Equities activity (ENG-349): SnapTrade activities, Bitpanda security
 * trades and bank depot trades in one list, placed in the subcategory of
 * the holding (or of the security once sold out), converted to EUR at the
 * rate of their date; a team reads its sharing members' rows with owners.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../_generated/api";
import { INTRUDER, NOW, OWNER, newTest, seedUser, type TestConvex } from "./setup.helpers";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const DAY = 86_400_000;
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
    const rows = await owner.query(api.categories.getEquitiesTransactions, {});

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
    });
    expect(etfs.map((r) => r.symbol)).toEqual(["VWCE"]);
    expect(
      await owner.query(api.categories.getEquitiesTransactions, { limit: 2 }),
    ).toHaveLength(2);

    // Signed out: nothing
    expect(await t.query(api.categories.getEquitiesTransactions, {})).toEqual([]);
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

    expect(await owner.query(api.teamViews.getEquitiesTransactions, { teamId })).toEqual([]);
    await owner.mutation(api.teams.setSharing, { teamId, sharing: true });
    const rows = await owner.query(api.teamViews.getEquitiesTransactions, { teamId });
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.owner.isMe)).toBe(true);

    await expect(
      t.withIdentity({ subject: INTRUDER }).query(api.teamViews.getEquitiesTransactions, { teamId }),
    ).rejects.toThrow();
  });
});
