/**
 * Option underlyings (ENG-377): the price refresh quotes the underlying of
 * every held option by its ticker, stores it next to the other Yahoo
 * prices, keeps the last quote when a read fails, and the query serves a
 * user the quotes of their own options only.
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
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const chart = (symbol: string, price: number, instrumentType = "EQUITY") => ({
  chart: {
    result: [
      {
        meta: {
          symbol,
          regularMarketPrice: price,
          currency: "USD",
          regularMarketTime: NOW / 1000,
          instrumentType,
        },
      },
    ],
  },
});

/** Yahoo's chart endpoint, stubbed; `failing` symbols answer 500. */
function mockYahoo(prices: Record<string, number>, failing: string[] = []) {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      requests.push(url);
      const match = url.match(/\/v8\/finance\/chart\/([^?]+)/);
      if (!match) return json({ quotes: [] });
      const symbol = decodeURIComponent(match[1]);
      if (failing.includes(symbol)) return json({}, 500);
      return symbol in prices
        ? json(chart(symbol, prices[symbol], symbol.startsWith("^") ? "INDEX" : "EQUITY"))
        : json({ chart: { error: "Not Found" } }, 404);
    }),
  );
  return requests;
}

/** Two option positions on the owner's broker account: a short AAPL call, an SPXW put. */
async function seedOptions(t: TestConvex, userId: string) {
  await t.run(async (ctx) => {
    const sap = (await ctx.db.query("brokerPositions").collect()).find(
      (p) => p.userId === userId && p.symbol === "SAP",
    )!;
    const { _id, _creationTime, ...base } = sap;
    for (const symbol of ["AAPL  261218C00150000", "SPXW  261218P04500000"]) {
      await ctx.db.insert("brokerPositions", {
        ...base,
        symbol,
        name: symbol,
        assetType: "option",
        quantity: -1,
        currency: "USD",
        investmentCategory: "equities",
        investmentSubcategory: "options",
      });
    }
  });
}

const storedQuotes = (t: TestConvex) =>
  t.run(async (ctx) =>
    (await ctx.db.query("assetPrices").collect()).filter((p) => p.provider === "yahoo"),
  );

describe("option underlying refresh", () => {
  it("quotes each held option's underlying by its Yahoo symbol", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    await seedOptions(t, OWNER);
    const requests = mockYahoo({ AAPL: 160, "^SPX": 4400 });

    const result = await t.action(internal.actions.securityPrices.refreshSecurityPrices, {});
    expect(result.optionUnderlyings).toBe(2);
    const stored = await storedQuotes(t);
    expect(stored.find((p) => p.symbol === "AAPL")).toMatchObject({
      price: 160,
      currency: "USD",
      quoteType: "EQUITY",
    });
    expect(stored.find((p) => p.symbol === "^SPX")?.price).toBe(4400);
    // Only tickers left the deployment
    expect(requests.join(" ")).not.toContain(OWNER);
  });

  it("keeps the last quote when a read fails", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    await seedOptions(t, OWNER);
    mockYahoo({ AAPL: 160, "^SPX": 4400 });
    await t.action(internal.actions.securityPrices.refreshSecurityPrices, {});
    const first = (await storedQuotes(t)).find((p) => p.symbol === "AAPL")!.fetchedAt;

    vi.setSystemTime(NOW + 3 * 3_600_000);
    mockYahoo({ "^SPX": 4500 }, ["AAPL"]);
    const result = await t.action(internal.actions.securityPrices.refreshSecurityPrices, {});
    expect(result.optionUnderlyings).toBe(1);
    const stored = await storedQuotes(t);
    expect(stored.find((p) => p.symbol === "AAPL")).toMatchObject({ price: 160, fetchedAt: first });
    expect(stored.find((p) => p.symbol === "^SPX")?.price).toBe(4500);
  });

  it("reads nothing for an import's ISINs", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    await seedOptions(t, OWNER);
    const requests = mockYahoo({ AAPL: 160 });
    const result = await t.action(internal.actions.securityPrices.refreshSecurityPrices, {
      isins: [],
    });
    expect(result.optionUnderlyings).toBeUndefined();
    expect(requests).toEqual([]);
  });
});

describe("getOptionUnderlyingQuotes", () => {
  it("serves the quotes of the user's own options only", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    await seedUser(t, INTRUDER);
    await seedOptions(t, OWNER);
    mockYahoo({ AAPL: 160, "^SPX": 4400 });
    await t.action(internal.actions.securityPrices.refreshSecurityPrices, {});

    const owner = await t
      .withIdentity({ subject: OWNER })
      .query(api.assetPrices.getOptionUnderlyingQuotes, {});
    expect(owner.map((q) => [q.symbol, q.price])).toEqual([
      ["AAPL", 160],
      ["^SPX", 4400],
    ]);
    expect(
      await t.withIdentity({ subject: INTRUDER }).query(api.assetPrices.getOptionUnderlyingQuotes, {}),
    ).toEqual([]);
    expect(await t.query(api.assetPrices.getOptionUnderlyingQuotes, {})).toEqual([]);
  });
});
