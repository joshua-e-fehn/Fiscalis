/**
 * Live prices (ENG-239): the refresh mutations re-price only what a feed
 * covers, at a fresh and plausible price, and never another user's rows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "../_generated/api";
import { NOW, OWNER, newTest, seedUser, type TestConvex } from "./setup.helpers";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const holding = (t: TestConvex, symbol: string) =>
  t.run(async (ctx) =>
    (await ctx.db.query("bitpandaHoldings").collect()).find((h) => h.symbol === symbol)!,
  );
const position = (t: TestConvex, symbol: string) =>
  t.run(async (ctx) =>
    (await ctx.db.query("brokerPositions").collect()).find((p) => p.symbol === symbol)!,
  );

describe("Bitpanda ticker refresh", () => {
  it("re-prices covered holdings at a fresh, plausible price", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    await t.mutation(internal.assetPrices.storeBitpandaTicker, {
      prices: [
        { symbol: "BTC", price: 90000, currency: "EUR" },
        // Ten times the stored price: taken for a unit error, not applied
        { symbol: "ETH", price: 29001, currency: "EUR" },
      ],
    });
    await t.mutation(internal.assetPrices.repriceBitpandaHoldings, { cursor: null });

    const btc = await holding(t, "BTC");
    expect(btc.currentPrice).toBe(90000);
    expect(btc.marketValue).toBe(10800);
    expect(btc.valueInBaseCurrency).toBe(10800);
    expect(btc.priceStatus).toBe("live");
    expect((await holding(t, "ETH")).currentPrice).toBe(2900);
  });

  it("stores only held symbols and prices a never-priced stock", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    const { _id, _creationTime, ...btc } = await holding(t, "BTC");
    // A Bitpanda stock the v1 ticker never priced (holdingPrice.ts missing)
    await t.run((ctx) =>
      ctx.db.insert("bitpandaHoldings", {
        ...btc,
        symbol: "OKTA",
        name: "OKTA Wallet",
        assetType: "stock",
        investmentCategory: "equities",
        investmentSubcategory: "stocks",
        quantity: 10,
        currentPrice: undefined,
        marketValue: undefined,
        valueInBaseCurrency: undefined,
        priceStatus: "missing",
        priceAsOf: undefined,
      }),
    );
    const result = await t.mutation(internal.assetPrices.storeBitpandaTicker, {
      prices: [
        { symbol: "OKTA", price: 162.63, currency: "EUR" },
        { symbol: "AAPL", price: 324.95, currency: "EUR" },
      ],
    });
    expect(result.stored).toBe(1);
    await t.mutation(internal.assetPrices.repriceBitpandaHoldings, { cursor: null });

    const okta = await holding(t, "OKTA");
    expect(okta.currentPrice).toBe(162.63);
    expect(okta.valueInBaseCurrency).toBe(1626.3);
    expect(okta.priceStatus).toBe("live");
  });

  it("ignores a stored price older than the refresh window", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    await t.mutation(internal.assetPrices.storeBitpandaTicker, {
      prices: [{ symbol: "BTC", price: 90000, currency: "EUR" }],
    });
    vi.setSystemTime(NOW + 31 * 60_000);
    await t.mutation(internal.assetPrices.repriceBitpandaHoldings, { cursor: null });
    expect((await holding(t, "BTC")).currentPrice).toBe(82000);
  });
});

describe("Bitpanda ETFs off the ticker (ENG-341)", () => {
  const IS3N_NAME = "iShares Core MSCI EM IMI UCITS ETF USD (Acc)";
  const is3nListing = (price: number) => ({
    symbol: "IS3N",
    ticker: "IS3N.DE",
    price,
    currency: "EUR",
    quoteType: "ETF",
    name: IS3N_NAME,
  });

  /** IS3N as prod stored it before the fix: a never-priced stock. */
  async function seedIs3n(t: TestConvex, assetType: "stock" | "etf") {
    const { _id, _creationTime, ...btc } = await holding(t, "BTC");
    await t.run((ctx) =>
      ctx.db.insert("bitpandaHoldings", {
        ...btc,
        symbol: "IS3N",
        name: "IS3N Wallet",
        assetType,
        investmentCategory: "equities",
        investmentSubcategory: assetType === "etf" ? "etfs" : "stocks",
        classificationRule: assetType === "etf" ? "bitpanda_etf" : "bitpanda_stock",
        quantity: 1.11694404,
        currentPrice: undefined,
        marketValue: undefined,
        valueInBaseCurrency: undefined,
        priceStatus: "missing",
        priceAsOf: undefined,
      }),
    );
    return btc.connectionId;
  }

  it("re-prices an ETF by its stored Xetra listing, never a stock", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    await seedIs3n(t, "etf");
    expect(await t.query(internal.assetPrices.heldBitpandaListingSymbols, {})).toEqual([]);

    await t.mutation(internal.assetPrices.storeBitpandaListings, {
      listings: [is3nListing(44.883)],
    });
    expect(await t.query(internal.assetPrices.heldBitpandaListingSymbols, {})).toEqual([
      "IS3N",
    ]);
    expect(
      await t.query(internal.assetPrices.storedBitpandaListings, { symbols: ["IS3N", "OKTA"] }),
    ).toEqual([{ symbol: "IS3N", price: 44.883, name: IS3N_NAME }]);

    await t.mutation(internal.assetPrices.repriceBitpandaHoldings, { cursor: null });
    const is3n = await holding(t, "IS3N");
    expect(is3n.currentPrice).toBe(44.883);
    expect(is3n.valueInBaseCurrency).toBe(50.13);
    expect(is3n.priceStatus).toBe("live");

    // The same symbol held as a stock is not the listing's ETF
    const t2 = newTest();
    await seedUser(t2, OWNER);
    await seedIs3n(t2, "stock");
    await t2.mutation(internal.assetPrices.storeBitpandaListings, {
      listings: [is3nListing(44.883)],
    });
    await t2.mutation(internal.assetPrices.repriceBitpandaHoldings, { cursor: null });
    expect((await holding(t2, "IS3N")).priceStatus).toBe("missing");
  });

  it("keeps a stock's override and last price when a sync files it as an ETF", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    const connectionId = await seedIs3n(t, "stock");
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("bitpandaHoldings").collect()).find(
        (h) => h.symbol === "IS3N",
      )!;
      await ctx.db.patch(row._id, {
        currentPrice: 44.76,
        priceAsOf: NOW - 3_600_000,
        userCategoryOverride: "equities",
        userSubcategoryOverride: "funds",
      });
    });

    await t.mutation(internal.bitpanda.syncHoldings, {
      userId: OWNER,
      connectionId,
      holdings: [
        {
          assetType: "etf",
          symbol: "IS3N",
          name: IS3N_NAME,
          quantity: 1.11694404,
          // Yahoo could not be read this sync: no price
          currency: "EUR",
          investmentCategory: "equities",
          investmentSubcategory: "etfs",
          classificationSource: "rule",
          classificationRule: "bitpanda_etf",
        },
      ],
    });

    const is3n = await holding(t, "IS3N");
    expect(is3n.assetType).toBe("etf");
    expect(is3n.name).toBe(IS3N_NAME);
    expect(is3n.classificationRule).toBe("bitpanda_etf");
    expect(is3n.investmentSubcategory).toBe("funds");
    expect(is3n.classificationSource).toBe("user_override");
    expect(is3n.currentPrice).toBe(44.76);
    expect(is3n.priceStatus).toBe("stale");
  });

  it("moves a valuation override from the stock key to the ETF key", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    const connectionId = await seedIs3n(t, "stock");
    const stockKey = `bitpanda:${connectionId}:stock:IS3N`;
    const etfKey = `bitpanda:${connectionId}:etf:IS3N`;
    await t.run((ctx) =>
      ctx.db.insert("valuationOverrides", {
        userId: OWNER,
        holdingKey: stockKey,
        source: "bitpanda",
        symbol: "IS3N",
        kind: "manualPrice",
        pricePerUnit: 45,
        currency: "EUR",
        asOf: "2026-12-04",
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );

    const etfHolding = {
      assetType: "etf",
      symbol: "IS3N",
      name: IS3N_NAME,
      quantity: 1.11694404,
      currentPrice: 44.883,
      marketValue: 50.13,
      currency: "EUR",
      investmentCategory: "equities",
      investmentSubcategory: "etfs",
      classificationSource: "rule",
      classificationRule: "bitpanda_etf",
    };
    await t.mutation(internal.bitpanda.syncHoldings, {
      userId: OWNER,
      connectionId,
      holdings: [etfHolding],
    });
    const is3nOverrides = async () =>
      (await t.run((ctx) => ctx.db.query("valuationOverrides").collect())).filter(
        (o) => o.symbol === "IS3N",
      );
    expect((await is3nOverrides()).map((o) => o.holdingKey)).toEqual([etfKey]);

    // An ETF key's own override is never replaced by an alias's
    await t.run((ctx) =>
      ctx.db.insert("valuationOverrides", {
        userId: OWNER,
        holdingKey: stockKey,
        source: "bitpanda",
        symbol: "IS3N",
        kind: "manualPrice",
        pricePerUnit: 1,
        currency: "EUR",
        asOf: "2026-12-04",
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
    await t.mutation(internal.bitpanda.syncHoldings, {
      userId: OWNER,
      connectionId,
      holdings: [etfHolding],
    });
    const rows = await is3nOverrides();
    expect(rows.find((o) => o.holdingKey === etfKey)?.pricePerUnit).toBe(45);
    expect(rows.map((o) => o.holdingKey).sort()).toEqual([etfKey, stockKey].sort());
  });
});

describe("SnapTrade quote refresh", () => {
  it("re-prices quotable positions in their own currency", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    const sap = await position(t, "SAP");
    await t.run((ctx) => ctx.db.patch(sap._id, { symbolId: "sym-sap" }));

    const targets = await t.query(internal.assetPrices.quoteTargets, { cursor: null });
    expect(targets.targets).toEqual([
      {
        userId: OWNER,
        accounts: [
          { accountId: sap.accountId, snaptradeAccountId: expect.any(String), symbolIds: ["sym-sap"] },
        ],
      },
    ]);

    // A USD quote for a EUR position is not applied
    await t.mutation(internal.assetPrices.applySnaptradeQuotes, {
      userId: OWNER,
      accountId: sap.accountId,
      quotes: [{ symbolId: "sym-sap", ticker: "SAP", price: 250, currency: "USD" }],
    });
    expect((await position(t, "SAP")).currentPrice).toBe(230);

    const result = await t.mutation(internal.assetPrices.applySnaptradeQuotes, {
      userId: OWNER,
      accountId: sap.accountId,
      quotes: [{ symbolId: "sym-sap", ticker: "SAP", price: 240, currency: "EUR" }],
    });
    expect(result.repriced).toBe(1);
    const repriced = await position(t, "SAP");
    expect(repriced.marketValue).toBe(7200);
    expect(repriced.valueInBaseCurrency).toBe(7200);
    expect(repriced.unrealizedPL).toBe(7200 - 30 * 160);
  });

  it("never writes another user's account", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    const sap = await position(t, "SAP");
    const result = await t.mutation(internal.assetPrices.applySnaptradeQuotes, {
      userId: "user_other",
      accountId: sap.accountId,
      quotes: [{ symbolId: "sym-sap", ticker: "SAP", price: 240, currency: "EUR" }],
    });
    expect(result.repriced).toBe(0);
  });
});
