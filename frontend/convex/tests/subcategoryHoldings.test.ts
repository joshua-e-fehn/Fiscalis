/**
 * Subcategory Holdings (ENG-381, ENG-384): a Plaid investment account is
 * one opaque row on the stocks page, counted once in the category and net
 * worth; "Move to" a sibling subcategory is a classification override that
 * survives the provider's next sync, for broker and Bitpanda rows alike.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { NOW, OWNER, newTest, seedUser, type TestConvex } from "./setup.helpers";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const owner = (t: TestConvex) => t.withIdentity({ subject: OWNER });

async function syncInvestmentAccount(t: TestConvex, balance: number) {
  await t.mutation(internal.banking.saveAccounts, {
    userId: OWNER,
    itemId: "item_invest",
    accounts: [
      {
        accountId: "acc_invest",
        name: "Brokerage",
        type: "investment",
        subtype: "brokerage",
        currentBalance: balance,
        currency: "EUR",
      },
    ],
  });
}

describe("Plaid investment account on the equities pages", () => {
  it("is one opaque stocks row, counted once in the category and net worth", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    const before = (await owner(t).query(api.portfolio.getOverview, {}))!;
    const equitiesBefore = (await owner(t).query(api.categories.getEquities, {}))!;

    await syncInvestmentAccount(t, 12_000);

    const rows = await owner(t).query(api.portfolio.getUnifiedPositions, {});
    const account = rows.find((r) => r.source === "bank" && r.category === "equities");
    expect(account).toMatchObject({
      subcategory: "stocks",
      accountLevel: true,
      symbol: "",
      valueInBaseCurrency: 12_000,
    });

    const equities = (await owner(t).query(api.categories.getEquities, {}))!;
    expect(equities.summary.value).toBeCloseTo(equitiesBefore.summary.value + 12_000, 6);
    expect(equities.summary.bySubcategory.stocks.value).toBeCloseTo(
      equitiesBefore.summary.bySubcategory.stocks.value + 12_000,
      6,
    );
    // The positions and the account-level rows add up to the summary
    const rowTotal =
      equities.positions.reduce((s, p) => s + (p.valueInBaseCurrency ?? 0), 0) +
      equities.manualHoldings.reduce((s, h) => s + h.value, 0);
    expect(rowTotal).toBeCloseTo(equities.summary.value, 6);
    expect(equities.manualHoldings.map((h) => h.name)).toContain("Brokerage");

    const after = (await owner(t).query(api.portfolio.getOverview, {}))!;
    expect(after.netWorth).toBeCloseTo(before.netWorth + 12_000, 6);
  });
});

describe("Move to another subcategory", () => {
  it("keeps a broker position's new subcategory across a re-sync", async () => {
    const t = newTest();
    const ids = await seedUser(t, OWNER);
    const brokerAccountId = ids.brokerAccounts![0];
    const sap = (await owner(t).query(api.portfolio.getUnifiedPositions, {})).find(
      (r) => r.symbol === "SAP",
    )!;
    expect(sap.subcategory).toBe("stocks");

    await owner(t).mutation(api.classification.overrideBrokerPositionClassification, {
      positionId: sap._id as Id<"brokerPositions">,
      category: "equities",
      subcategory: "private",
    });
    await t.mutation(internal.brokers.replaceAccountHoldings, {
      userId: OWNER,
      accountId: brokerAccountId,
      positions: [
        {
          symbol: "SAP",
          name: "SAP SE",
          assetType: "equity",
          currency: "EUR",
          quantity: 30,
          currentPrice: 240,
          marketValue: 7_200,
        },
      ],
      cashEquivalents: [],
    });

    const after = (await owner(t).query(api.portfolio.getUnifiedPositions, {})).find(
      (r) => r.symbol === "SAP",
    )!;
    expect(after.subcategory).toBe("private");
    expect(after.classification).toEqual({ target: "broker", isManual: true });
  });

  it("keeps a Bitpanda holding's new subcategory across a re-sync", async () => {
    const t = newTest();
    const ids = await seedUser(t, OWNER);
    const bitpandaConnectionId = ids.bitpandaConnections![0];
    const holdingId = await t.run((ctx) =>
      ctx.db.insert("bitpandaHoldings", {
        userId: OWNER,
        connectionId: bitpandaConnectionId,
        assetType: "stock",
        symbol: "TSLA",
        name: "Tesla",
        quantity: 2,
        currentPrice: 300,
        marketValue: 600,
        currency: "EUR",
        investmentCategory: "equities",
        investmentSubcategory: "stocks",
        classificationSource: "auto",
        lastSyncAt: NOW,
        createdAt: NOW,
      }),
    );
    await owner(t).mutation(api.bitpanda.setUserOverride, {
      holdingId,
      category: "equities",
      subcategory: "funds",
    });

    await t.mutation(internal.bitpanda.syncHoldings, {
      userId: OWNER,
      connectionId: bitpandaConnectionId,
      holdings: [
        {
          assetType: "stock",
          symbol: "TSLA",
          name: "Tesla",
          quantity: 2,
          currentPrice: 310,
          marketValue: 620,
          currency: "EUR",
          investmentCategory: "equities",
          investmentSubcategory: "stocks",
          classificationSource: "auto",
          classificationRule: "bitpanda_stock",
        },
      ],
    });

    const tsla = (await owner(t).query(api.portfolio.getUnifiedPositions, {})).find(
      (r) => r.symbol === "TSLA",
    )!;
    expect(tsla.subcategory).toBe("funds");
    expect(tsla.classification).toEqual({ target: "bitpanda", isManual: true });
  });
});
