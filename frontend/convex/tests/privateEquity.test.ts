/**
 * Private equity capital accounts (ENG-352): calls and distributions are
 * recorded, edited and removed on the user's own private-equity assets
 * only, survive an edit of the asset, and come back measured-ready from
 * getCapitalAccounts (a flow in another currency converted at its date's
 * rate) and from the team view. A call or distribution is a snapshot
 * flow (ENG-406), never a gain or loss of the day.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { INTRUDER, NOW, OWNER, newTest, seedUser, type TestConvex } from "./setup.helpers";
import { capitalAccountMetrics } from "../../../services/portfolio/privateEquity";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * A private-equity fund of the owner's: 100 000 committed, 60 000 called,
 * 15 000 distributed, valued at 70 000 (next to the demo data's assets).
 */
async function seedFund(t: TestConvex): Promise<void> {
  const day = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString().slice(0, 10);
  await t.run((ctx) =>
    ctx.db.insert("manualAssets", {
      userId: OWNER,
      category: "equities",
      subcategory: "private",
      name: "Growth Fund III",
      currency: "EUR",
      valuations: [
        { date: day(600), value: 38000 },
        { date: day(240), value: 61000 },
        { date: day(45), value: 70000 },
      ],
      commitment: 100000,
      capitalFlows: [
        { id: "call-1", date: day(700), type: "call", amount: 40000 },
        { id: "call-2", date: day(400), type: "call", amount: 20000 },
        { id: "distribution-1", date: day(90), type: "distribution", amount: 15000 },
      ],
      createdAt: NOW,
      updatedAt: NOW,
    }),
  );
}

/** A deployment with the demo data and the owner's fund. */
async function seeded(): Promise<TestConvex> {
  const t = newTest();
  await seedUser(t, OWNER);
  await seedFund(t);
  return t;
}

const assetNamed = (t: TestConvex, name: string) =>
  t.run(async (ctx) =>
    (await ctx.db.query("manualAssets").collect()).find(
      (a) => a.userId === OWNER && a.name === name,
    )!,
  );

async function fund(t: TestConvex): Promise<Id<"manualAssets">> {
  return (await assetNamed(t, "Growth Fund III"))._id;
}

describe("capital flows", () => {
  it("adds, edits and removes a flow, kept oldest first", async () => {
    const t = await seeded();
    const owner = t.withIdentity({ subject: OWNER });
    const assetId = await fund(t);

    const id = await owner.mutation(api.manualAssets.addCapitalFlow, {
      assetId,
      flow: { date: "2024-01-01", type: "call", amount: 1000, currency: "eur" },
    });
    let flows = (await t.run((ctx) => ctx.db.get(assetId)))!.capitalFlows!;
    expect(flows[0]).toEqual({ id, date: "2024-01-01", type: "call", amount: 1000 });
    expect(flows).toHaveLength(4);

    await owner.mutation(api.manualAssets.updateCapitalFlow, {
      assetId,
      flowId: id,
      flow: { date: "2026-11-10", type: "distribution", amount: 500, currency: "usd" },
    });
    flows = (await t.run((ctx) => ctx.db.get(assetId)))!.capitalFlows!;
    expect(flows.at(-1)).toEqual({
      id,
      date: "2026-11-10",
      type: "distribution",
      amount: 500,
      currency: "USD",
    });

    await owner.mutation(api.manualAssets.removeCapitalFlow, { assetId, flowId: id });
    flows = (await t.run((ctx) => ctx.db.get(assetId)))!.capitalFlows!;
    expect(flows.map((f) => f.id)).toEqual(["call-1", "call-2", "distribution-1"]);
  });

  it("rejects invalid flows, unknown ids, other subcategories and other users", async () => {
    const t = await seeded();
    await seedUser(t, INTRUDER);
    const owner = t.withIdentity({ subject: OWNER });
    const assetId = await fund(t);
    const flow = { date: "2026-01-01", type: "call" as const, amount: 10 };

    await expect(
      owner.mutation(api.manualAssets.addCapitalFlow, { assetId, flow: { ...flow, amount: 0 } }),
    ).rejects.toThrow(/capitalFlowAmountInvalid/);
    await expect(
      owner.mutation(api.manualAssets.addCapitalFlow, {
        assetId,
        flow: { ...flow, date: "2027-01-01" },
      }),
    ).rejects.toThrow(/capitalFlowDateInFuture/);
    await expect(
      owner.mutation(api.manualAssets.addCapitalFlow, {
        assetId,
        flow: { ...flow, currency: "XYZ" },
      }),
    ).rejects.toThrow(/capitalFlowCurrencyInvalid/);
    await expect(
      owner.mutation(api.manualAssets.removeCapitalFlow, { assetId, flowId: "nope" }),
    ).rejects.toThrow(/capitalFlowNotFound/);

    const flat = (await assetNamed(t, "Eigentumswohnung"))._id;
    await expect(
      owner.mutation(api.manualAssets.addCapitalFlow, { assetId: flat, flow }),
    ).rejects.toThrow(/capitalAccountNotSupported/);

    await expect(
      t.withIdentity({ subject: INTRUDER }).mutation(api.manualAssets.addCapitalFlow, {
        assetId,
        flow,
      }),
    ).rejects.toThrow(/manualAssetNotFound/);
  });

  it("keeps the flows and stores the commitment when the asset is edited", async () => {
    const t = await seeded();
    const owner = t.withIdentity({ subject: OWNER });
    const asset = await assetNamed(t, "Growth Fund III");
    const edit = {
      assetId: asset._id,
      category: asset.category,
      subcategory: asset.subcategory,
      name: "Growth Fund III LP",
      currency: asset.currency,
      valuations: asset.valuations,
    };

    await owner.mutation(api.manualAssets.update, { ...edit, commitment: 120000 });
    let stored = (await t.run((ctx) => ctx.db.get(asset._id)))!;
    expect(stored.commitment).toBe(120000);
    expect(stored.capitalFlows).toHaveLength(3);

    await expect(
      owner.mutation(api.manualAssets.update, { ...edit, commitment: -1 }),
    ).rejects.toThrow(/manualAssetCommitmentInvalid/);

    // Moved out of private equity, the commitment is dropped
    await owner.mutation(api.manualAssets.update, {
      ...edit,
      category: "collectibles",
      subcategory: "other",
      commitment: 120000,
    });
    stored = (await t.run((ctx) => ctx.db.get(asset._id)))!;
    expect(stored.commitment).toBeUndefined();
  });
});

describe("getCapitalAccounts", () => {
  it("lists the private-equity assets with their flows in the asset's currency", async () => {
    const t = await seeded();
    const owner = t.withIdentity({ subject: OWNER });
    const assetId = await fund(t);

    const rows = await owner.query(api.manualAssets.getCapitalAccounts, {});
    // The owner's fund and the demo data's, largest NAV first
    expect(rows.map((r) => r.name)).toEqual(["Growth Fund III", "Demo Growth Fund III"]);
    const [row] = rows;
    expect(row.assetId).toBe(assetId);
    expect(row.eurPerUnit).toBe(1);
    expect(row.account.commitment).toBe(100000);
    expect(row.unconvertedFlows).toBe(0);

    const m = capitalAccountMetrics(row.account, "2026-11-15");
    expect(m.paidIn).toBe(60000);
    expect(m.distributed).toBe(15000);
    expect(m.nav).toBe(70000);
    expect(m.tvpi).toBeCloseTo(85000 / 60000, 10);
    expect(m.unfunded).toBe(40000);
    expect(m.irr).not.toBeNull();
  });

  it("converts a foreign flow at its date's rate", async () => {
    const t = await seeded();
    const owner = t.withIdentity({ subject: OWNER });
    const assetId = await fund(t);
    await t.run(async (ctx) => {
      for (const date of ["2026-10-01"]) {
        const existing = await ctx.db
          .query("fxRates")
          .withIndex("by_currency_date", (q) => q.eq("currency", "USD").eq("date", date))
          .first();
        if (existing) await ctx.db.delete(existing._id);
      }
      await ctx.db.insert("fxRates", {
        currency: "USD",
        date: "2026-10-01",
        unitsPerEur: 1.25,
        fetchedAt: NOW,
      });
    });
    await owner.mutation(api.manualAssets.addCapitalFlow, {
      assetId,
      flow: { date: "2026-10-01", type: "distribution", amount: 1250, currency: "USD" },
    });

    const [row] = await owner.query(api.manualAssets.getCapitalAccounts, {});
    const usd = row.flows.find((f) => f.currency === "USD")!;
    expect(usd.amountInAssetCurrency).toBeCloseTo(1000, 6);
    // In EUR for the pooled total: each flow at its own date's rate
    const inBase = row.accountInBase!;
    expect(inBase.flows.find((f) => f.date === "2026-10-01")!.amount).toBeCloseTo(1000, 6);
    expect(inBase.flows.map((f) => f.amount).reduce((a, b) => a + b)).toBeCloseTo(76000, 6);
  });

  it("gives the account in EUR at each date's rate for the PME", async () => {
    const t = newTest();
    const owner = t.withIdentity({ subject: OWNER });
    await t.run(async (ctx) => {
      for (const [date, unitsPerEur] of [
        ["2024-01-01", 1],
        ["2025-01-01", 1.25],
      ] as const) {
        await ctx.db.insert("fxRates", { currency: "USD", date, unitsPerEur, fetchedAt: NOW });
      }
      await ctx.db.insert("manualAssets", {
        userId: OWNER,
        category: "equities",
        subcategory: "private",
        name: "US Fund",
        currency: "USD",
        valuations: [{ date: "2025-01-01", value: 100 }],
        capitalFlows: [{ id: "c1", date: "2024-01-01", type: "call", amount: 100 }],
        createdAt: NOW,
        updatedAt: NOW,
      });
    });

    const [row] = await owner.query(api.manualAssets.getCapitalAccounts, {});
    // The fund's own figures stay in USD; the EUR view moves with the rate
    expect(row.account.flows[0].amount).toBe(100);
    expect(row.accountEur!.flows[0].amount).toBeCloseTo(100, 6);
    expect(row.accountEur!.valuations[0].value).toBeCloseTo(80, 6);
  });

  it("serves nothing to a signed-out caller", async () => {
    const t = await seeded();
    expect(await t.query(api.manualAssets.getCapitalAccounts, {})).toEqual([]);
  });
});

describe("snapshot flows (ENG-406)", () => {
  it("records a distribution as money out of private equity, not a loss", async () => {
    const t = await seeded();
    const owner = t.withIdentity({ subject: OWNER });
    const assetId = await fund(t);
    const snapshot = () =>
      t.mutation(internal.portfolioSnapshots.takeSnapshot, { userId: OWNER, source: "manualAsset" });
    const privateOf = async (date: string) => {
      const row = await t.run((ctx) =>
        ctx.db
          .query("portfolioSnapshots")
          .withIndex("by_user_date", (q) => q.eq("userId", OWNER).eq("date", date))
          .first(),
      );
      const equities = row!.categoryBreakdown!.find((c) => c.category === "equities")!;
      return equities.subcategories!.find((s) => s.subcategory === "private")!;
    };

    await snapshot();
    // The next day: 10 000 distributed, the NAV down by as much
    vi.setSystemTime(NOW + 86_400_000);
    await owner.mutation(api.manualAssets.addCapitalFlow, {
      assetId,
      flow: { date: "2026-11-16", type: "distribution", amount: 10000 },
    });
    const asset = await t.run((ctx) => ctx.db.get(assetId));
    await owner.mutation(api.manualAssets.update, {
      assetId,
      category: "equities",
      subcategory: "private",
      name: asset!.name,
      currency: "EUR",
      valuations: [...asset!.valuations, { date: "2026-11-16", value: 60000 }],
      commitment: 100000,
    });
    await snapshot();

    const before = await privateOf("2026-11-15");
    const after = await privateOf("2026-11-16");
    expect(after.value - before.value).toBeCloseTo(-10000, 6);
    expect(after.netFlow).toBeCloseTo(-10000, 6);
    expect(after.netFlowEstimated).toBeUndefined();
  });
});

describe("P/L without a cost basis (ENG-404)", () => {
  it("measures the fund against its net paid-in, as the Capital tab", async () => {
    const t = await seeded();
    const owner = t.withIdentity({ subject: OWNER });
    const assetId = await fund(t);

    const position = (await owner.query(api.portfolio.getUnifiedPositions, {})).find(
      (p) => p._id === assetId,
    )!;
    // 60 000 called − 15 000 distributed = 45 000 net paid-in; NAV 70 000
    expect(position.costBasis).toBeCloseTo(45000, 6);
    expect(position.unrealizedPL).toBeCloseTo(25000, 6);
    // The same gain as the Capital tab's TVPI: (TVPI − 1) × paid-in
    const [account] = (await owner.query(api.manualAssets.getCapitalAccounts, {})).filter(
      (a) => a.assetId === assetId,
    );
    const m = capitalAccountMetrics(account.accountInBase!, "2026-11-15");
    expect((m.tvpi! - 1) * m.paidIn).toBeCloseTo(position.unrealizedPL!, 6);

    const equities = (await owner.query(api.categories.getEquities, {}))!;
    const holding = equities.manualHoldings.find((h) => h.id === assetId)!;
    expect(holding.costBasis).toBeCloseTo(45000, 6);
  });

  it("keeps the P/L unknown for an asset with neither cost basis nor calls", async () => {
    const t = await seeded();
    const owner = t.withIdentity({ subject: OWNER });
    const assetId = await t.run((ctx) =>
      ctx.db.insert("manualAssets", {
        userId: OWNER,
        category: "equities",
        subcategory: "private",
        name: "Gift shares",
        currency: "EUR",
        valuations: [{ date: "2026-01-01", value: 5000 }],
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
    const position = (await owner.query(api.portfolio.getUnifiedPositions, {})).find(
      (p) => p._id === assetId,
    )!;
    expect(position.costBasis).toBeUndefined();
    expect(position.unrealizedPL).toBeUndefined();
  });
});
