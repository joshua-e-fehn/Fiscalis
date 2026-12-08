/**
 * The January 2025 fallback table (ENG-380): a USD position stamped at it
 * while the mirror had no USD row is valued, costed and given its P/L at
 * the newest stored rate once there is one, the same in the positions
 * table, the category view and a team's views; a stale row is used, never
 * the table, and the Bitpanda sync reads the stored rates.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { NOW, OWNER, newTest, seedUser, type TestConvex } from "./setup.helpers";
import { positionBaseFields } from "../../../services/finance/currency";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** A $1,170 AAPL position bought for $1,053, stamped at the fallback table. */
async function fallbackStampedPosition(t: TestConvex) {
  await t.run(async (ctx) => {
    const account = (await ctx.db
      .query("brokerAccounts")
      .withIndex("by_user", (q) => q.eq("userId", OWNER))
      .first())!;
    const native = { marketValue: 1_170, totalCostBasis: 1_053, currency: "USD" };
    await ctx.db.insert("brokerPositions", {
      userId: OWNER,
      accountId: account._id,
      symbol: "AAPL",
      name: "Apple Inc.",
      assetType: "equity",
      quantity: 5,
      currentPrice: 234,
      averageCostBasis: 210.6,
      ...native,
      investmentCategory: "equities",
      investmentSubcategory: "stocks",
      classificationSource: "rule",
      ...positionBaseFields(native, {
        USD: { eurPerUnit: 0.92, source: "fallback" },
      }),
      lastSyncAt: NOW,
      createdAt: NOW,
    });
  });
}

const usdRow = (t: TestConvex, daysAgo: number, unitsPerEur: number) =>
  t.run((ctx) =>
    ctx.db.insert("fxRates", {
      date: iso(NOW - daysAgo * DAY),
      currency: "USD",
      unitsPerEur,
      fetchedAt: NOW,
    }),
  );

describe("fallback-stamped positions", () => {
  it("are valued, costed and given P/L at the newest stored rate", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    await fallbackStampedPosition(t);
    // Only an old row: stale, but still the market's, not the 2025 table
    await usdRow(t, 30, 1.17);
    const owner = t.withIdentity({ subject: OWNER });

    const aapl = (await owner.query(api.portfolio.getUnifiedPositions, {})).find(
      (p) => p.symbol === "AAPL",
    )!;
    expect(aapl.valueInBaseCurrency).toBeCloseTo(1_000, 6);
    // No trades synced: the cost at the same rate as the value, flagged
    expect(aapl.costBasis).toBeCloseTo(900, 6);
    expect(aapl.unrealizedPL).toBeCloseTo(100, 6);
    expect(aapl.costFxEstimated).toBe(true);

    const equities = (await owner.query(api.categories.getEquities, {}))!;
    const position = equities.positions.find((p) => p.symbol === "AAPL")!;
    expect(position.provider).toBe("snaptrade");
    expect(position.valueInBaseCurrency).toBeCloseTo(1_000, 6);
    expect(position.costBasisInBaseCurrency).toBeCloseTo(900, 6);
    if (position.provider === "snaptrade") {
      expect(position.exchangeRateSource).toBe("stale");
    }
  });

  it("read the same in a team's views", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    await fallbackStampedPosition(t);
    await usdRow(t, 1, 1.25);
    await t.run((ctx) =>
      ctx.db.insert("planGrants", { userId: OWNER, plan: "pro", reason: "complimentary", grantedAt: NOW }),
    );
    const owner = t.withIdentity({ subject: OWNER, name: "Olivia" });
    const teamId = await owner.mutation(api.teams.createTeam, { name: "Household" });
    await owner.mutation(api.teams.setSharing, { teamId, sharing: true });

    const row = (await owner.query(api.teamViews.getUnifiedPositions, { teamId })).find(
      (p) => p.symbol === "AAPL",
    )!;
    expect(row.valueInBaseCurrency).toBeCloseTo(936, 6);
    expect(row.costBasis).toBeCloseTo(842.4, 6);
    expect(row.unrealizedPL).toBeCloseTo(93.6, 6);

    const view = (await owner.query(api.teamViews.getCategoryPositions, {
      teamId,
      category: "equities",
    }))!;
    const position = view.positions.find((p) => p.symbol === "AAPL")!;
    expect(position.valueInBaseCurrency).toBeCloseTo(936, 6);
    expect(position.costBasisInBaseCurrency).toBeCloseTo(842.4, 6);
  });
});

describe("getFxRates", () => {
  it("serves the newest stored rate, and the fallback table only without one", async () => {
    const t = newTest();
    await usdRow(t, 40, 1.1);
    await usdRow(t, 20, 1.2);
    const rates = await t.query(internal.fxRates.getFxRates, { currencies: ["USD", "NOK"] });
    expect(rates.USD).toEqual({ eurPerUnit: 1 / 1.2, date: iso(NOW - 20 * DAY), source: "stale" });
    expect(rates.NOK.source).toBe("fallback");
    // Only the currencies asked for
    expect(Object.keys(rates).sort()).toEqual(["NOK", "USD"]);
  });
});
