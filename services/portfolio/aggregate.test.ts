import { describe, it, expect } from "vitest";

import {
  aggregateNetWorth,
  buildSnapshotBreakdown,
  isFlowAdjustedCategory,
  netWorthApiBody,
  netWorthApiBreakdown,
  netWorthApiCurrency,
  netWorthApiDataAsOf,
  categoryFlowFromHoldings,
  collapseIntradaySnapshots,
  holdingNetFlow,
  snapshotCategoryFlow,
  subcategoryFlowsFromHoldings,
  recordsSubcategories,
  providerSyncSnapshot,
  snapshotPartial,
  withoutSnapshotHoldings,
  HOLDING_CATEGORIES,
  isAccountLevelHolding,
  placeHolding,
  positionOwed,
  profitLossCostBase,
  toHoldingCategory,
  type NormalizedHolding,
  type SnapshotCategoryEntry,
} from "./aggregate";
import { loanMonthlyPaymentInBase } from "./categorySummary";
import { fxRatesFromDaily } from "../finance/currency";
import { roundMoney } from "../finance/financeService";
import { snapshotCostLine } from "./unrealizedProfitLoss";

let seq = 0;
function holding(
  h: Partial<NormalizedHolding> &
    Pick<NormalizedHolding, "source" | "category" | "valueBase">,
): NormalizedHolding {
  seq += 1;
  return {
    id: `h${seq}`,
    provider:
      h.source === "bank"
        ? "plaid"
        : h.source === "bitpanda"
          ? "bitpanda"
          : h.source === "vault" || h.source === "loan" || h.source === "manualAsset"
            ? "manual"
            : "snaptrade",
    subcategory: "unknown",
    name: `Holding ${seq}`,
    costBase: null,
    pricedAt: null,
    ...h,
  };
}

const holdings: NormalizedHolding[] = [
  // Bank: a current account and a credit card
  holding({ source: "bank", category: "cash", subcategory: "checking-accounts", valueBase: 2_000, pricedAt: 1_000 }),
  holding({ source: "bank", category: "liabilities", subcategory: "credit-cards", valueBase: 500, pricedAt: 1_000 }),
  // A card with a credit balance: money owed to the user
  holding({ source: "bank", category: "liabilities", subcategory: "credit-cards", valueBase: -40, pricedAt: 1_000 }),
  // Broker positions, including commodities, real estate and unclassified
  holding({ source: "brokerPosition", category: "equities", subcategory: "stocks", valueBase: 1_012, costBase: 920, pricedAt: 900 }),
  holding({ source: "brokerPosition", category: "commodities", subcategory: "metals", valueBase: 200, costBase: 150, pricedAt: 900 }),
  holding({ source: "brokerPosition", category: "real-estate", subcategory: "reits", valueBase: 300, costBase: 320, pricedAt: 900 }),
  holding({ source: "brokerPosition", category: "unclassified", valueBase: 60, pricedAt: 900 }),
  holding({ source: "brokerAccount", category: "cash", subcategory: "broker-cash", valueBase: 100, pricedAt: 900 }),
  holding({ source: "brokerAccount", category: "liabilities", subcategory: "margin-loans", valueBase: 70, pricedAt: 900 }),
  // Bitpanda: crypto and metals, no cost basis
  holding({ source: "bitpanda", category: "crypto", subcategory: "coins", valueBase: 9_000, pricedAt: 1_100 }),
  holding({ source: "bitpanda", category: "commodities", subcategory: "metals", valueBase: 800, pricedAt: 1_100 }),
  // Vault: one item with, one without a purchase price
  holding({ source: "vault", category: "commodities", subcategory: "metals", valueBase: 1_200, costBase: 1_000, pricedAt: 1_050 }),
  holding({ source: "vault", category: "commodities", subcategory: "metals", valueBase: 5_000 }),
  // A loan: no pricedAt, a monthly payment
  holding({ source: "loan", category: "liabilities", subcategory: "loans", valueBase: 10_000, monthlyPaymentBase: 250 }),
];

describe("toHoldingCategory", () => {
  it("keeps known categories and files the rest as unclassified", () => {
    expect(toHoldingCategory("real-estate")).toBe("real-estate");
    expect(toHoldingCategory("liabilities")).toBe("liabilities");
    expect(toHoldingCategory(undefined)).toBe("unclassified");
    expect(toHoldingCategory("other")).toBe("unclassified");
  });
});

describe("placeHolding", () => {
  it("counts a negative amount owed as a cash asset", () => {
    expect(
      placeHolding(holding({ source: "bank", category: "liabilities", valueBase: -40 })),
    ).toEqual({ category: "cash", subcategory: "credit-balance", value: 40 });
    expect(
      placeHolding(holding({ source: "loan", category: "liabilities", subcategory: "loans", valueBase: 5 })),
    ).toEqual({ category: "liabilities", subcategory: "loans", value: 5 });
  });
});

describe("isAccountLevelHolding", () => {
  it("is a bank account counted in an investment category", () => {
    expect(isAccountLevelHolding({ source: "bank", category: "equities" })).toBe(true);
    expect(isAccountLevelHolding({ source: "bank", category: "cash" })).toBe(false);
    expect(isAccountLevelHolding({ source: "bank", category: "liabilities" })).toBe(false);
    expect(isAccountLevelHolding({ source: "brokerPosition", category: "equities" })).toBe(false);
  });

  it("counts a Plaid investment account once, in its subcategory and net worth", () => {
    const account = holding({ source: "bank", category: "equities", subcategory: "stocks", valueBase: 12_000 });
    const stock = holding({ source: "brokerPosition", category: "equities", subcategory: "stocks", valueBase: 3_000, costBase: 2_000 });
    const checking = holding({ source: "bank", category: "cash", subcategory: "checking-accounts", valueBase: 1_000 });
    const agg = aggregateNetWorth([account, stock, checking]);
    expect(agg.byCategory.equities.bySubcategory.stocks.value).toBe(15_000);
    expect(agg.byCategory.equities.bySubcategory.stocks.count).toBe(2);
    expect(agg.byCategory.equities.bySource.bank).toBe(12_000);
    expect(agg.totalAssets).toBe(16_000);
    expect(agg.netWorth).toBe(16_000);
  });
});

describe("positionOwed", () => {
  it("counts a liability position as debt whatever its sign", () => {
    // Negative cash, and a positive position overridden to liabilities
    expect(positionOwed(-300)).toBe(300);
    expect(positionOwed(10_000)).toBe(10_000);
    const overridden = holding({
      source: "brokerPosition",
      category: "liabilities",
      valueBase: positionOwed(10_000),
    });
    expect(placeHolding(overridden)).toMatchObject({ category: "liabilities", value: 10_000 });
    const a = aggregateNetWorth([overridden]);
    expect(a.totalLiabilities).toBe(10_000);
    expect(a.netWorth).toBe(-10_000);
  });
});

describe("aggregateNetWorth", () => {
  const a = aggregateNetWorth(holdings);

  it("covers every category, including empty ones", () => {
    expect(Object.keys(a.byCategory).sort()).toEqual([...HOLDING_CATEGORIES].sort());
    expect(a.byCategory.collectibles).toMatchObject({ value: 0, count: 0, costBasis: null });
  });

  it("buckets broker commodities, real estate and unclassified rows by their own category", () => {
    expect(a.byCategory.equities.value).toBe(1_012);
    expect(a.byCategory["real-estate"]).toMatchObject({ value: 300, costBasis: 320, profitLoss: -20 });
    expect(a.byCategory.unclassified).toMatchObject({ value: 60, count: 1 });
  });

  it("keeps vault, Bitpanda and broker metals apart by source", () => {
    const c = a.byCategory.commodities;
    expect(c.value).toBe(200 + 800 + 1_200 + 5_000);
    expect(c.bySource).toEqual({ brokerPosition: 200, bitpanda: 800, vault: 6_200 });
    // Cost covers only the holdings with one
    expect(c.costBasis).toBe(1_150);
    expect(c.coveredValue).toBe(1_400);
    expect(c.profitLoss).toBe(250);
  });

  it("sums liabilities as amounts owed, a credit balance as cash", () => {
    expect(a.byCategory.liabilities.value).toBe(500 + 70 + 10_000);
    expect(a.byCategory.liabilities.costBasis).toBeNull();
    expect(a.byCategory.liabilities.bySubcategory["credit-cards"]).toMatchObject({ count: 1, value: 500 });
    expect(a.byCategory.cash.value).toBe(2_000 + 40 + 100);
    expect(a.byCategory.cash.bySubcategory["credit-balance"].value).toBe(40);
    expect(a.totalLiabilities).toBe(10_570);
  });

  it("totals assets over every asset category", () => {
    const assets = 2_140 + 1_012 + 300 + 60 + 9_000 + 7_200;
    expect(a.totalAssets).toBe(assets);
    expect(a.netWorth).toBe(assets - 10_570);
  });

  it("computes unrealised P/L over cost-covered holdings only", () => {
    expect(a.unrealized.costBasis).toBe(920 + 150 + 320 + 1_000);
    expect(a.unrealized.profitLoss).toBe(92 + 50 - 20 + 200);
  });

  it("reports loan payments and data freshness", () => {
    expect(a.monthlyLoanPayment).toBe(250);
    expect(a.loansCount).toBe(1);
    // The credit card and the margin debit; not the loan, not the credit balance
    expect(a.liabilityAccountsCount).toBe(2);
    // The oldest priced holding; the loan and the unpriced vault item have none
    expect(a.asOf).toBe(900);
    expect(aggregateNetWorth([]).asOf).toBeNull();
  });
});

describe("buildSnapshotBreakdown", () => {
  const b = buildSnapshotBreakdown(aggregateNetWorth(holdings), holdings);

  it("lists asset categories with value, cost, covered value and sources", () => {
    expect(b.categoryBreakdown.map((c) => c.category)).toEqual([
      "cash",
      "equities",
      "crypto",
      "commodities",
      "real-estate",
      "unclassified",
    ]);
    const commodities = b.categoryBreakdown.find((c) => c.category === "commodities")!;
    expect(commodities).toMatchObject({ value: 7_200, costBasis: 1_150, coveredValue: 1_400 });
    expect(commodities.sources!.map(({ source, value }) => ({ source, value }))).toEqual([
      { source: "brokerPosition", value: 200 },
      { source: "bitpanda", value: 800 },
      { source: "vault", value: 6_200 },
    ]);
    expect(commodities).not.toHaveProperty("netFlow");
    expect(commodities.value - snapshotCostLine(commodities)!).toBe(250);
    expect(b.categoryBreakdown.find((c) => c.category === "crypto")).not.toHaveProperty("costBasis");
  });

  it("records each source's cost and the value it covers", () => {
    const commodities = b.categoryBreakdown.find((c) => c.category === "commodities")!;
    expect(
      commodities.sources!.map(({ source, costBasis, coveredValue }) => ({
        source,
        costBasis,
        coveredValue,
      })),
    ).toEqual([
      { source: "brokerPosition", costBasis: 150, coveredValue: 200 },
      { source: "bitpanda", costBasis: undefined, coveredValue: 0 },
      { source: "vault", costBasis: 1_000, coveredValue: 1_200 },
    ]);
    // The sources add up to the category
    const sum = (k: "costBasis" | "coveredValue") =>
      commodities.sources!.reduce((t, s) => t + (s[k] ?? 0), 0);
    expect(sum("costBasis")).toBe(commodities.costBasis);
    expect(sum("coveredValue")).toBe(commodities.coveredValue);
  });

  it("keeps the holdings of flow-adjusted categories only, with their cost", () => {
    const by = (c: string) => b.categoryBreakdown.find((e) => e.category === c)!;
    const vault = by("commodities").sources!.find((s) => s.source === "vault")!;
    expect(vault.holdings!.map(({ value, cost }) => ({ value, cost }))).toEqual([
      { value: 1_200, cost: 1_000 },
      { value: 5_000, cost: undefined },
    ]);
    expect(by("cash").sources!.every((s) => s.holdings === undefined)).toBe(true);
    expect(by("unclassified").sources!.every((s) => s.holdings === undefined)).toBe(true);
  });

  it("strips the holdings for readers", () => {
    const stripped = withoutSnapshotHoldings(b.categoryBreakdown);
    expect(stripped.every((c) => c.sources!.every((s) => !("holdings" in s)))).toBe(true);
    expect(stripped.map((c) => c.value)).toEqual(b.categoryBreakdown.map((c) => c.value));
  });

  it("sums cost totals over the categories that have a cost basis", () => {
    expect(b.totalCostBasis).toBe(920 + 1_150 + 320);
    expect(b.totalCoveredValue).toBe(1_012 + 1_400 + 300);
  });

  it("keeps a worthless category that has a cost, drops an empty one", () => {
    const hs = [
      holding({ source: "brokerPosition", category: "equities", valueBase: 0, costBase: 8_000 }),
      holding({ source: "bitpanda", category: "crypto", valueBase: 0 }),
      holding({ source: "bank", category: "cash", valueBase: 100 }),
    ];
    const r = buildSnapshotBreakdown(aggregateNetWorth(hs), hs);
    expect(r.categoryBreakdown.map((c) => c.category)).toEqual(["cash", "equities"]);
    const equities = r.categoryBreakdown.find((c) => c.category === "equities")!;
    expect(equities).toMatchObject({ value: 0, costBasis: 8_000, coveredValue: 0 });
    expect(equities.value - snapshotCostLine(equities)!).toBe(-8_000);
    expect(r.totalCostBasis).toBe(8_000);
  });

  it("leaves the cost totals undefined when nothing has a cost basis", () => {
    expect(buildSnapshotBreakdown(aggregateNetWorth([]), [])).toEqual({
      categoryBreakdown: [],
      totalCostBasis: undefined,
      totalCoveredValue: undefined,
    });
  });
});

describe("netWorthApiBreakdown", () => {
  const a = aggregateNetWorth(holdings);
  const breakdown = netWorthApiBreakdown(a);
  const of = (category: string) => breakdown.find((c) => c.category === category)!;

  it("lists all nine categories in display order, including empty ones", () => {
    expect(breakdown.map((c) => c.category)).toEqual([...HOLDING_CATEGORIES]);
    expect(of("bonds")).toEqual({ category: "bonds", value: 0, subcategories: [], sources: [] });
    expect(of("collectibles")).toEqual({ category: "collectibles", value: 0, subcategories: [], sources: [] });
  });

  it("has asset categories that sum to total assets, up to rounding", () => {
    const assets = breakdown.filter((c) => c.category !== "liabilities");
    const sum = assets.reduce((total, c) => total + c.value, 0);
    // Half a cent per rounded part; exact here only because the fixture is whole
    expect(Math.abs(sum - roundMoney(a.totalAssets))).toBeLessThanOrEqual(
      0.005 * assets.length + 1e-9,
    );
  });

  it("lets rounded parts drift from their rounded total by more than a cent", () => {
    const five = ["cash", "equities", "bonds", "crypto", "commodities"] as const;
    const drifted = aggregateNetWorth(
      five.map((category) => holding({ source: "bank", category, valueBase: 10.004 })),
    );
    const sum = netWorthApiBreakdown(drifted)
      .filter((c) => c.category !== "liabilities")
      .reduce((total, c) => total + c.value, 0);
    expect(sum).toBe(50);
    expect(roundMoney(drifted.totalAssets)).toBe(50.02);
  });

  it("can leave a non-zero category without subcategories", () => {
    const names = ["savings-accounts", "checking-accounts", "money-market", "cds", "forex"];
    const cash = netWorthApiBreakdown(
      aggregateNetWorth(
        names.map((subcategory) =>
          holding({ source: "bank", category: "cash", subcategory, valueBase: 0.004 }),
        ),
      ),
    ).find((c) => c.category === "cash");
    expect(cash).toEqual({
      category: "cash",
      value: 0.02,
      subcategories: [],
      sources: [{ source: "bank", value: 0.02 }],
    });
  });

  it("reports liabilities as the amount owed, equal to total liabilities", () => {
    expect(of("liabilities")).toEqual({
      category: "liabilities",
      value: a.totalLiabilities,
      subcategories: [
        { subcategory: "loans", value: 10_000 },
        { subcategory: "credit-cards", value: 500 },
        { subcategory: "margin-loans", value: 70 },
      ],
      sources: [
        { source: "loan", value: 10_000 },
        { source: "bank", value: 500 },
        { source: "brokerAccount", value: 70 },
      ],
    });
  });

  it("shows a credit balance under cash, not under liabilities", () => {
    expect(of("cash").value).toBe(2_140);
    expect(of("cash").subcategories).toEqual([
      { subcategory: "checking-accounts", value: 2_000 },
      { subcategory: "broker-cash", value: 100 },
      { subcategory: "credit-balance", value: 40 },
    ]);
    expect(of("cash").sources).toEqual([
      { source: "bank", value: 2_040 },
      { source: "brokerAccount", value: 100 },
    ]);
    expect(of("liabilities").subcategories.map((s) => s.subcategory)).not.toContain("credit-balance");
  });

  it("passes a negative asset value through, netted and sorted last", () => {
    // Only a liability in credit is rerouted (placeHolding); an overdrawn
    // account or short position stays a negative part of its asset category
    const overdrawn = aggregateNetWorth([
      holding({ source: "bank", category: "cash", subcategory: "checking-accounts", valueBase: -250 }),
      holding({ source: "bank", category: "cash", subcategory: "savings-accounts", valueBase: 100 }),
    ]);
    expect(overdrawn.totalAssets).toBe(-150);
    expect(netWorthApiBreakdown(overdrawn).find((c) => c.category === "cash")).toEqual({
      category: "cash",
      value: -150,
      subcategories: [
        { subcategory: "savings-accounts", value: 100 },
        { subcategory: "checking-accounts", value: -250 },
      ],
      sources: [{ source: "bank", value: -150 }],
    });
  });

  it("keeps vault, Bitpanda and broker metals apart in sources", () => {
    expect(of("commodities")).toEqual({
      category: "commodities",
      value: 7_200,
      subcategories: [{ subcategory: "metals", value: 7_200 }],
      sources: [
        { source: "vault", value: 6_200 },
        { source: "bitpanda", value: 800 },
        { source: "brokerPosition", value: 200 },
      ],
    });
  });

  it("rounds every value to cents", () => {
    const rounded = netWorthApiBreakdown(
      aggregateNetWorth([
        holding({ source: "bank", category: "cash", subcategory: "savings-accounts", valueBase: 10.004 }),
        holding({ source: "bitpanda", category: "cash", subcategory: "forex", valueBase: 0.1 + 0.2 }),
        holding({ source: "loan", category: "liabilities", subcategory: "loans", valueBase: 99.995 }),
      ]),
    );
    expect(rounded.find((c) => c.category === "cash")).toEqual({
      category: "cash",
      value: 10.3,
      subcategories: [
        { subcategory: "savings-accounts", value: 10 },
        { subcategory: "forex", value: 0.3 },
      ],
      sources: [
        { source: "bank", value: 10 },
        { source: "bitpanda", value: 0.3 },
      ],
    });
    expect(rounded.find((c) => c.category === "liabilities")!.value).toBe(100);
  });

  it("orders equal values by name and leaves out what is worth nothing", () => {
    const cash = netWorthApiBreakdown(
      aggregateNetWorth([
        holding({ source: "brokerAccount", category: "cash", subcategory: "money-market", valueBase: 50 }),
        holding({ source: "bank", category: "cash", subcategory: "checking-accounts", valueBase: 50 }),
        holding({ source: "bitpanda", category: "cash", subcategory: "forex", valueBase: 0 }),
        holding({ source: "vault", category: "cash", subcategory: "cds", valueBase: 0.004 }),
      ]),
    ).find((c) => c.category === "cash")!;
    expect(cash.subcategories).toEqual([
      { subcategory: "checking-accounts", value: 50 },
      { subcategory: "money-market", value: 50 },
    ]);
    expect(cash.sources).toEqual([
      { source: "bank", value: 50 },
      { source: "brokerAccount", value: 50 },
    ]);
  });
});

describe("netWorthApiBody", () => {
  const now = Date.UTC(2026, 0, 1, 12);

  it("keeps the six original fields and adds fxRateDate, dataAsOf and categories", () => {
    const a = aggregateNetWorth([
      ...holdings,
      holding({ source: "bank", category: "cash", valueBase: 0.005, pricedAt: 2_000 }),
    ]);
    const body = netWorthApiBody(a, now);
    expect(Object.keys(body)).toEqual([
      "object",
      "netWorth",
      "totalAssets",
      "totalLiabilities",
      "currency",
      "fxRateDate",
      "asOf",
      "dataAsOf",
      "categories",
    ]);
    expect(body).toMatchObject({
      object: "net_worth",
      netWorth: 9_142.01,
      totalAssets: 19_712.01,
      totalLiabilities: 10_570,
      currency: "EUR",
      fxRateDate: null,
      asOf: "2026-01-01T12:00:00.000Z",
    });
    expect(body.categories).toEqual(netWorthApiBreakdown(a));
  });

  it("reports the oldest price time as dataAsOf, not the serving time", () => {
    // The fixture's oldest pricedAt is 900 ms after the epoch
    expect(netWorthApiBody(aggregateNetWorth(holdings), now).dataAsOf).toBe(
      "1970-01-01T00:00:00.900Z",
    );
  });

  it("reports dataAsOf null when no holding carries a time", () => {
    const body = netWorthApiBody(
      aggregateNetWorth([
        holding({ source: "loan", category: "liabilities", subcategory: "loans", valueBase: 100 }),
      ]),
      now,
    );
    expect(body.dataAsOf).toBeNull();
    expect(body.asOf).toBe("2026-01-01T12:00:00.000Z");
    expect(body.netWorth).toBe(-100);
  });
});

describe("netWorthApiBody in another currency", () => {
  const now = Date.UTC(2026, 0, 1, 12);
  const a = aggregateNetWorth(holdings);
  const chf = { currency: "CHF" as const, unitsPerEur: 0.9, date: "2025-12-31" };

  it("converts every amount at the rate and echoes currency and fxRateDate", () => {
    const eur = netWorthApiBody(a, now);
    const body = netWorthApiBody(a, now, chf);
    expect(body).toMatchObject({
      currency: "CHF",
      fxRateDate: "2025-12-31",
      netWorth: roundMoney(a.netWorth * 0.9),
      totalAssets: roundMoney(a.totalAssets * 0.9),
      totalLiabilities: roundMoney(a.totalLiabilities * 0.9),
      asOf: eur.asOf,
      dataAsOf: eur.dataAsOf,
    });
    expect(body.categories).toEqual(netWorthApiBreakdown(a, 0.9));
  });

  it("converts each category, subcategory and source value before rounding", () => {
    const body = netWorthApiBody(a, now, chf);
    const eur = netWorthApiBody(a, now);
    body.categories.forEach((c, i) => {
      const e = eur.categories[i];
      expect(c.category).toBe(e.category);
      expect(c.value).toBe(roundMoney(a.byCategory[c.category].value * 0.9));
      for (const s of c.sources) {
        const sourceEur = a.byCategory[c.category].bySource[s.source] ?? 0;
        expect(s.value).toBe(roundMoney(sourceEur * 0.9));
      }
      for (const s of c.subcategories) {
        expect(s.value).toBe(
          roundMoney(a.byCategory[c.category].bySubcategory[s.subcategory].value * 0.9),
        );
      }
    });
    // Cash is 2'000 + 100 + the card's 40 credit = 2'140 EUR, so 1'926 CHF
    expect(body.categories.find((c) => c.category === "cash")?.value).toBe(1_926);
  });

  it("drops a part that rounds to zero only after converting", () => {
    // 0.008 EUR rounds to 0.01 in EUR, but is 0.004 at 0.5 per EUR: dropped
    const tiny = aggregateNetWorth([
      holding({ source: "bank", category: "cash", subcategory: "checking-accounts", valueBase: 0.008 }),
    ]);
    const cash = (rate?: Parameters<typeof netWorthApiBody>[2]) =>
      netWorthApiBody(tiny, now, rate).categories.find((c) => c.category === "cash");
    expect(cash()?.sources).toEqual([{ source: "bank", value: 0.01 }]);
    expect(
      cash({ currency: "USD", unitsPerEur: 0.5, date: "2025-12-31" })?.sources,
    ).toEqual([]);
  });

  it("reports no rate date for EUR, even when one is given", () => {
    const body = netWorthApiBody(a, now, { currency: "EUR", unitsPerEur: 1, date: "2025-12-31" });
    expect(body.fxRateDate).toBeNull();
    expect(body).toEqual(netWorthApiBody(a, now));
  });

  it("reports a null rate date for an approximate fallback rate", () => {
    const body = netWorthApiBody(a, now, { currency: "GBP", unitsPerEur: 0.85, date: null });
    expect(body.currency).toBe("GBP");
    expect(body.fxRateDate).toBeNull();
    expect(body.netWorth).toBe(roundMoney(a.netWorth * 0.85));
  });
});

describe("netWorthApiDataAsOf", () => {
  const now = Date.UTC(2026, 10, 15, 12); // Sunday noon
  const usd = (date: string | null) => ({ currency: "USD" as const, unitsPerEur: 1.1, date });
  const pricedAt = Date.UTC(2026, 10, 15, 6);

  it("dates a figure converted at an older rate to the end of the rate's day", () => {
    // Friday's ECB rate on a Sunday: the figure is no fresher than Friday
    expect(netWorthApiDataAsOf(pricedAt, now, usd("2026-11-13"))).toBe(
      Date.UTC(2026, 10, 14),
    );
  });

  it("keeps an older price time over a newer rate", () => {
    const old = Date.UTC(2026, 10, 10);
    expect(netWorthApiDataAsOf(old, now, usd("2026-11-13"))).toBe(old);
  });

  it("caps today's rate at now, so it never dates the figure", () => {
    expect(netWorthApiDataAsOf(pricedAt, now, usd("2026-11-15"))).toBe(pricedAt);
    expect(netWorthApiDataAsOf(null, now, usd("2026-11-15"))).toBe(now);
  });

  it("uses the rate's day alone when no holding carries a time", () => {
    expect(netWorthApiDataAsOf(null, now, usd("2026-11-13"))).toBe(Date.UTC(2026, 10, 14));
  });

  it("ignores EUR, fallback and malformed rate dates", () => {
    const eur = { currency: "EUR" as const, unitsPerEur: 1, date: "2026-11-01" };
    expect(netWorthApiDataAsOf(pricedAt, now, eur)).toBe(pricedAt);
    expect(netWorthApiDataAsOf(pricedAt, now, usd(null))).toBe(pricedAt);
    expect(netWorthApiDataAsOf(null, now, usd(null))).toBeNull();
    expect(netWorthApiDataAsOf(pricedAt, now, usd("13.11.2026"))).toBe(pricedAt);
  });

  it("goes out in the body as dataAsOf", () => {
    const body = netWorthApiBody(
      aggregateNetWorth([
        holding({ source: "bank", category: "cash", valueBase: 10, pricedAt }),
      ]),
      now,
      usd("2026-11-13"),
    );
    expect(body.dataAsOf).toBe("2026-11-14T00:00:00.000Z");
  });
});

describe("netWorthApiCurrency", () => {
  it("defaults to EUR when the parameter is absent", () => {
    expect(netWorthApiCurrency(null)).toBe("EUR");
    expect(netWorthApiCurrency(undefined)).toBe("EUR");
  });

  it("accepts the display currencies in any case", () => {
    expect(netWorthApiCurrency("USD")).toBe("USD");
    expect(netWorthApiCurrency("gbp")).toBe("GBP");
    expect(netWorthApiCurrency("Chf")).toBe("CHF");
    expect(netWorthApiCurrency("EUR")).toBe("EUR");
  });

  it("rejects anything else, an empty value included", () => {
    for (const bad of ["", " ", "JPY", "SEK", "US", "USDX", "eur,usd"]) {
      expect(netWorthApiCurrency(bad)).toBeNull();
    }
  });
});

describe("a vault item valued at cost (no fresh spot)", () => {
  const atCost = holding({
    key: "vault:gold",
    source: "vault",
    category: "commodities",
    subcategory: "metals",
    valueBase: 4_000,
    costBase: 4_000,
    valuedAtCost: true,
  });
  const atSpot = holding({
    source: "vault",
    category: "commodities",
    subcategory: "metals",
    valueBase: 1_200,
    costBase: 1_000,
  });

  it("has no P/L cost basis, unlike one priced at spot", () => {
    expect(profitLossCostBase(atCost)).toBeNull();
    expect(profitLossCostBase(atSpot)).toBe(1_000);
  });

  it("counts in the value but not in the P/L or its coverage", () => {
    const c = aggregateNetWorth([atCost, atSpot]).byCategory.commodities;
    expect(c.value).toBe(5_200);
    expect(c.costBasis).toBe(1_000);
    expect(c.coveredValue).toBe(1_200);
    expect(c.profitLoss).toBe(200);
  });

  it("leaves a vault-only category's P/L unknown, not break-even", () => {
    const a = aggregateNetWorth([atCost]);
    expect(a.byCategory.commodities).toMatchObject({
      value: 4_000,
      costBasis: null,
      coveredValue: 0,
      profitLoss: null,
    });
    expect(a.unrealized.profitLoss).toBeNull();
  });

  it("keeps its cost out of the snapshot cost line but in its holding entry", () => {
    const b = buildSnapshotBreakdown(aggregateNetWorth([atCost, atSpot]), [atCost, atSpot]);
    const vault = b.categoryBreakdown
      .find((c) => c.category === "commodities")!
      .sources!.find((s) => s.source === "vault")!;
    expect(vault).toMatchObject({ value: 5_200, costBasis: 1_000, coveredValue: 1_200 });
    expect(b.totalCostBasis).toBe(1_000);
    expect(b.totalCoveredValue).toBe(1_200);
    // The flow still reads the cost, so the outage is not taken for a sale
    expect(vault.holdings!.find((h) => h.key === "vault:gold")).toEqual({
      key: "vault:gold",
      subcategory: "metals",
      value: 4_000,
      cost: 4_000,
    });
  });
});

describe("manual assets (a discrete source)", () => {
  const house = (valueBase: number, costBase: number | null) =>
    holding({
      id: "house",
      source: "manualAsset",
      category: "real-estate",
      subcategory: "residential",
      valueBase,
      costBase,
    });
  const write = (hs: NormalizedHolding[], previous?: SnapshotCategoryEntry[]) =>
    buildSnapshotBreakdown(aggregateNetWorth(hs), hs, previous).categoryBreakdown;

  it("counts in its category, its own source and net worth", () => {
    const a = aggregateNetWorth([
      house(400_000, 350_000),
      holding({ source: "loan", category: "liabilities", subcategory: "loans", valueBase: 250_000 }),
    ]);
    expect(a.byCategory["real-estate"].value).toBe(400_000);
    expect(a.byCategory["real-estate"].bySource).toEqual({ manualAsset: 400_000 });
    expect(a.byCategory["real-estate"].profitLoss).toBe(50_000);
    expect(a.netWorth).toBe(150_000);
    // A manual record carries no price time, so it never pulls asOf back
    expect(a.asOf).toBeNull();
  });

  it("is stored in the snapshot with its holdings, so the next one derives its flow", () => {
    const first = write([house(400_000, 350_000)]);
    const entry = first.find((e) => e.category === "real-estate")!;
    expect(entry.sources).toEqual([
      expect.objectContaining({
        source: "manualAsset",
        value: 400_000,
        costBasis: 350_000,
        holdings: [{ key: "house", subcategory: "residential", value: 400_000, cost: 350_000 }],
      }),
    ]);

    // A revaluation is a gain, not money put in
    const revalued = write([house(420_000, 350_000)], first);
    expect(revalued.find((e) => e.category === "real-estate")!.netFlow).toBe(0);
  });

  it("takes a newly added asset as an inflow", () => {
    const previous = write([]);
    const added = write([house(400_000, 350_000)], previous);
    expect(added.find((e) => e.category === "real-estate")!.netFlow).toBe(400_000);
  });
});

describe("private equity capital flows (ENG-406)", () => {
  // Keeps the category in the snapshot when the fund is worth 0
  const stock = () =>
    holding({
      id: "stock",
      source: "manualAsset",
      category: "equities",
      subcategory: "stocks",
      valueBase: 1_000,
      costBase: 1_000,
    });
  // A fund valued at 70 000, 60 000 paid in: contributed 60 000
  const fund = (valueBase: number, contributedBase: number) =>
    holding({
      id: "fund",
      source: "manualAsset",
      category: "equities",
      subcategory: "private",
      valueBase,
      costBase: null,
      contributedBase,
    });
  const write = (hs: NormalizedHolding[], previous?: SnapshotCategoryEntry[]) =>
    buildSnapshotBreakdown(aggregateNetWorth(hs), hs, previous).categoryBreakdown;
  const equities = (b: SnapshotCategoryEntry[]) => b.find((e) => e.category === "equities")!;

  it("stores the net contributed capital with the holding", () => {
    expect(equities(write([fund(70_000, 60_000)])).sources![0].holdings).toEqual([
      { key: "fund", subcategory: "private", value: 70_000, contributed: 60_000 },
    ]);
  });

  it("takes a distribution for money out, not a loss", () => {
    const previous = write([fund(70_000, 60_000)]);
    // 15 000 paid out: the NAV drops by it, the contributed capital too
    const cur = equities(write([fund(55_000, 45_000)], previous));
    expect(cur.netFlow).toBe(-15_000);
    expect(cur).not.toHaveProperty("netFlowEstimated");
    expect(cur.subcategories).toEqual([
      expect.objectContaining({ subcategory: "private", value: 55_000, netFlow: -15_000 }),
    ]);
    // value change − flow: no loss
    expect(cur.value - equities(previous).value - cur.netFlow!).toBe(0);
  });

  it("takes a capital call for money in, not a gain", () => {
    const previous = write([fund(70_000, 60_000)]);
    const cur = equities(write([fund(90_000, 80_000)], previous));
    expect(cur.netFlow).toBe(20_000);
    expect(cur.value - equities(previous).value - cur.netFlow!).toBe(0);
  });

  it("keeps a revaluation a gain", () => {
    const previous = write([fund(70_000, 60_000)]);
    expect(equities(write([fund(75_000, 60_000)], previous)).netFlow).toBe(0);
  });

  it("keeps the gain of a final distribution that takes the NAV to 0", () => {
    const previous = write([fund(10_000, 20_000), stock()]);
    // 15 000 paid out, the fund wound up: 5 000 more than its NAV
    const cur = equities(write([fund(0, 5_000), stock()], previous));
    expect(cur.netFlow).toBe(-15_000);
    expect(cur.value - equities(previous).value - cur.netFlow!).toBe(5_000);
    expect(cur.subcategories).toContainEqual(
      expect.objectContaining({ subcategory: "private", value: 0, netFlow: -15_000 }),
    );
  });

  it("takes a write-off to 0 for a loss, not money out", () => {
    const previous = write([fund(10_000, 20_000), stock()]);
    const cur = equities(write([fund(0, 20_000), stock()], previous));
    expect(cur.netFlow).toBe(0);
    expect(cur.value - equities(previous).value).toBe(-10_000);
  });

  it("assumes no flow, as before, against a row written without it", () => {
    const old = holding({
      id: "fund",
      source: "manualAsset",
      category: "equities",
      subcategory: "private",
      valueBase: 70_000,
      costBase: null,
    });
    const cur = equities(write([fund(55_000, 45_000)], write([old])));
    expect(cur.netFlow).toBe(0);
    expect(cur.netFlowEstimated).toBe(true);
  });
});

describe("holdingNetFlow", () => {
  const h = (value: number, cost?: number, native?: { amount: number; currency: string }) => ({
    key: "k",
    value,
    ...(cost !== undefined && { cost }),
    ...(native && { costNative: native.amount, currency: native.currency }),
  });

  it("counts a purchase at its cost and a price move as no flow", () => {
    // Bought 500 worth at cost 500, and the old holding rose by 100
    expect(holdingNetFlow(h(1_000, 800), h(1_600, 1_300))).toEqual({ amount: 500, estimated: false });
    expect(holdingNetFlow(h(1_000, 800), h(1_100, 800))).toEqual({ amount: 0, estimated: false });
  });

  it("estimates a sale's proceeds at the previous value of the share sold", () => {
    // Half of a holding worth 1 000 (cost 800) sold: cost falls by 400
    expect(holdingNetFlow(h(1_000, 800), h(500, 400)).amount).toBeCloseTo(-500);
  });

  it("treats a holding that appears or disappears as money in or out at value", () => {
    expect(holdingNetFlow(undefined, h(700, 300))).toEqual({ amount: 700, estimated: false });
    expect(holdingNetFlow(h(700), undefined)).toEqual({ amount: -700, estimated: false });
  });

  it("never takes an exchange rate move for a purchase or sale", () => {
    // $10k cost, $12k value; EURUSD 1.10 → 1.00: the EUR cost rises by 909
    const usd = { amount: 10_000, currency: "USD" };
    expect(holdingNetFlow(h(12_000 / 1.1, 10_000 / 1.1, usd), h(12_000, 10_000, usd)))
      .toEqual({ amount: 0, estimated: false });
    // $1k bought: converted at today's rate
    expect(
      holdingNetFlow(
        h(12_000 / 1.1, 10_000 / 1.1, usd),
        h(13_200, 11_000, { amount: 11_000, currency: "USD" }),
      ),
    ).toEqual({ amount: 1_000, estimated: false });
  });

  it("assumes no flow, flagged, when one end has no cost basis", () => {
    expect(holdingNetFlow(h(1_000), h(1_200))).toEqual({ amount: 0, estimated: true });
    // First costed (trades synced after the holdings): not a sale of the gain
    expect(holdingNetFlow(h(5_000), h(5_000, 3_000))).toEqual({ amount: 0, estimated: true });
  });
});

describe("snapshot flows", () => {
  const position = (
    key: string,
    valueBase: number,
    costBase: number | null,
    extra: Partial<NormalizedHolding> = {},
  ) =>
    holding({
      key,
      source: key.startsWith("bp") ? "bitpanda" : "brokerPosition",
      category: "equities",
      valueBase,
      costBase,
      ...extra,
    });
  const write = (hs: NormalizedHolding[], previous?: SnapshotCategoryEntry[]) =>
    buildSnapshotBreakdown(aggregateNetWorth(hs), hs, previous).categoryBreakdown;
  const equitiesOf = (breakdown: SnapshotCategoryEntry[]) =>
    breakdown.find((e) => e.category === "equities");

  it("records each entry's flow since the previous snapshot when writing", () => {
    const previous = write([position("aapl", 1_000, 900)]);
    const breakdown = write(
      [
        position("aapl", 1_550, 1_400),
        holding({ key: "btc", source: "bitpanda", category: "crypto", valueBase: 200 }),
      ],
      previous,
    );
    const by = (c: string) => breakdown.find((e) => e.category === c)!;
    expect(by("equities").netFlow).toBe(500);
    expect(by("crypto").netFlow).toBe(200);
    expect(by("equities")).not.toHaveProperty("netFlowEstimated");
    expect(by("equities").sources![0]).toMatchObject({ netFlow: 500 });
  });

  it("matches holdings across syncs by key, not by document id", () => {
    const previous = write([position("aapl", 1_000, 900)]);
    // The sync replaced the document: a new id, the same key
    const breakdown = write([position("aapl", 1_100, 900)], previous);
    expect(equitiesOf(breakdown)!.netFlow).toBe(0);
  });

  it("never compares a row written before flows existed with a new one", () => {
    // A production row: category cost, no per-source cost or holdings.
    // Equities = SnapTrade 5 000 (cost 4 000) + Bitpanda 10 000 (no cost)
    const now = [position("aapl", 5_000, 4_000), position("bp-tsla", 10_000, null)];
    for (const old of [
      { category: "equities", value: 15_000, costBasis: 4_000 },
      { category: "equities", value: 15_000, costBasis: 4_000, coveredValue: 5_000 },
      {
        category: "equities",
        value: 15_000,
        costBasis: 4_000,
        coveredValue: 5_000,
        sources: [
          { source: "brokerPosition", value: 5_000 },
          { source: "bitpanda", value: 10_000 },
        ],
      },
    ]) {
      const cur = equitiesOf(write(now, [old]))!;
      expect(cur).not.toHaveProperty("netFlow");
      expect(snapshotCategoryFlow(old, cur)).toEqual({ amount: 0, estimated: true });
    }
  });

  it("counts a newly costed holding as a reclassification, not a flow", () => {
    // Bitpanda's trades synced after its holdings: 5 000 first costed at 3 000
    const previous = write([position("aapl", 5_000, 4_000), position("bp-btc", 5_000, null)]);
    const cur = equitiesOf(
      write([position("aapl", 5_000, 4_000), position("bp-btc", 5_000, 3_000)], previous),
    )!;
    expect(cur.netFlow).toBe(0);
    expect(cur.netFlowEstimated).toBe(true);
  });

  it("flags the flow estimated when a holding without cost moves", () => {
    const previous = write([position("aapl", 5_000, 4_000), position("aapl-2", 1_000, null, { source: "brokerPosition" })]);
    const cur = equitiesOf(
      write([position("aapl", 5_000, 4_000), position("aapl-2", 1_300, null, { source: "brokerPosition" })], previous),
    )!;
    expect(cur.netFlow).toBe(0);
    expect(cur.netFlowEstimated).toBe(true);
  });

  it("derives a foreign-currency position's flow from its native cost", () => {
    const usd = (value: number, cost: number, native: number) =>
      position("msft", value, cost, { costNative: { amount: native, currency: "USD" } });
    const previous = write([usd(12_000 / 1.1, 10_000 / 1.1, 10_000)]);
    const cur = equitiesOf(write([usd(12_000, 10_000, 10_000)], previous))!;
    expect(cur.netFlow).toBe(0);
  });

  it("leaves excluded sources out of the stored flow", () => {
    const metal = (key: string, source: "vault" | "bitpanda", value: number, cost: number) =>
      holding({ key, source, category: "commodities", valueBase: value, costBase: cost });
    const previous = write([metal("coin", "vault", 1_000, 900), metal("xau", "bitpanda", 500, 400)]);
    const cur = write(
      [
        metal("coin", "vault", 1_050, 900),
        metal("bar", "vault", 1_000, 1_000),
        metal("xau", "bitpanda", 520, 400),
        holding({ key: "gld", source: "brokerPosition", category: "commodities", valueBase: 300 }),
      ],
      previous,
    );
    const p = previous.find((e) => e.category === "commodities");
    const c = cur.find((e) => e.category === "commodities");
    expect(snapshotCategoryFlow(p, c)).toEqual({ amount: 1_300, estimated: false });
    expect(snapshotCategoryFlow(p, c, new Set(["vault"]))).toEqual({ amount: 300, estimated: false });
    // An excluded source that disappeared: its last value went out
    const gone = write([metal("xau", "bitpanda", 520, 400)], cur);
    expect(
      snapshotCategoryFlow(c, gone.find((e) => e.category === "commodities"), new Set(["vault"])),
    ).toEqual({ amount: -300, estimated: false });
  });

  it("estimates rows without a stored flow from values alone", () => {
    const prev = { category: "crypto", value: 1_000, sources: [{ source: "bitpanda", value: 1_000 }] };
    const cur = {
      category: "crypto",
      value: 1_700,
      sources: [
        { source: "bitpanda", value: 1_200 },
        { source: "brokerPosition", value: 500 },
      ],
    };
    // The new account came in at its value; Bitpanda's move is assumed a gain
    expect(snapshotCategoryFlow(prev, cur)).toEqual({ amount: 500, estimated: true });
    expect(categoryFlowFromHoldings(prev, cur)).toBeNull();
  });

  describe("exact flows from trade logs", () => {
    const writeExact = (
      hs: NormalizedHolding[],
      previous: SnapshotCategoryEntry[],
      exact: Map<string, number>,
    ) => buildSnapshotBreakdown(aggregateNetWorth(hs), hs, previous, exact).categoryBreakdown;
    const coin = (value: number, cost: number) =>
      holding({ key: "coin", source: "vault", category: "commodities", valueBase: value, costBase: cost });
    const commodities = (b: SnapshotCategoryEntry[]) => b.find((e) => e.category === "commodities")!;

    it("takes a sale's actual proceeds instead of the previous value", () => {
      // Half of a coin holding worth 2 000 (cost 1 600) sold for 1 100
      const previous = write([coin(2_000, 1_600)]);
      expect(commodities(write([coin(1_050, 800)], previous)).netFlow).toBe(-1_000);
      const cur = commodities(writeExact([coin(1_050, 800)], previous, new Map([["coin", -1_100]])));
      expect(cur.netFlow).toBe(-1_100);
      expect(cur).not.toHaveProperty("netFlowEstimated");
      expect(cur.sources![0]).toMatchObject({ source: "vault", netFlow: -1_100 });
    });

    it("makes a traded holding without cost basis exact, others keep the proxy", () => {
      const previous = write([position("aapl", 5_000, 4_000), position("bp-btc", 1_000, null)]);
      const cur = equitiesOf(
        writeExact(
          [position("aapl", 5_600, 4_500), position("bp-btc", 1_450, null)],
          previous,
          new Map([["bp-btc", 400]]),
        ),
      )!;
      // aapl: cost +500 (proxy); bp-btc: 400 bought (exact), 50 gained
      expect(cur.netFlow).toBe(900);
      expect(cur).not.toHaveProperty("netFlowEstimated");
      // Without the trade log, bp-btc's flow is assumed 0 and flagged
      const proxy = equitiesOf(
        write([position("aapl", 5_600, 4_500), position("bp-btc", 1_450, null)], previous),
      )!;
      expect(proxy).toMatchObject({ netFlow: 500, netFlowEstimated: true });
    });

    it("counts a holding sold out at its proceeds and a new one at its value", () => {
      const previous = write([position("aapl", 5_000, 4_000)]);
      const cur = equitiesOf(
        writeExact(
          [position("msft", 3_050, 3_000)],
          previous,
          new Map([["aapl", -5_200], ["msft", 3_000]]),
        ),
      )!;
      // aapl: -5 200 (exact proceeds); msft: +3 050 (appeared, full value)
      expect(cur.netFlow).toBe(-2_150);
    });

    it("counts a new holding at its full value despite a smaller exact buy", () => {
      // A newly connected account: a BTC position worth 20 000 whose trade
      // log in the interval holds only a 50 savings-plan buy
      const previous = write([position("aapl", 5_000, 4_000)]);
      const cur = equitiesOf(
        writeExact(
          [position("aapl", 5_000, 4_000), position("btc", 20_000, null)],
          previous,
          new Map([["btc", 50]]),
        ),
      )!;
      expect(cur.netFlow).toBe(20_000);
      expect(cur).not.toHaveProperty("netFlowEstimated");
    });

    it("ignores flows of keys held in neither snapshot", () => {
      const previous = write([position("aapl", 5_000, 4_000)]);
      const cur = equitiesOf(
        writeExact([position("aapl", 5_100, 4_000)], previous, new Map([["gone", 700]])),
      )!;
      expect(cur.netFlow).toBe(0);
    });

    it("keeps the proxy for a holding that changed category", () => {
      const previous = write([position("aapl", 5_000, 4_000), position("msft", 1_000, 900)]);
      const breakdown = writeExact(
        [position("aapl", 5_500, 4_500, { category: "bonds" }), position("msft", 1_000, 900)],
        previous,
        new Map([["aapl", 500]]),
      );
      // Out of equities at its last value, into bonds at its value now
      expect(equitiesOf(breakdown)!.netFlow).toBe(-5_000);
      expect(breakdown.find((e) => e.category === "bonds")!.netFlow).toBe(5_500);
    });
  });

  describe("by subcategory (ENG-348)", () => {
    const stock = (key: string, value: number, cost: number | null, subcategory = "stocks") =>
      position(key, value, cost, { subcategory });
    const subsOf = (b: SnapshotCategoryEntry[]) =>
      Object.fromEntries(equitiesOf(b)!.subcategories!.map((s) => [s.subcategory, s]));

    it("records value, cost and covered value per subcategory", () => {
      const b = write([
        stock("aapl", 1_000, 800),
        stock("bp-msft", 500, null),
        stock("vwce", 2_000, 1_500, "etfs"),
      ]);
      const subs = equitiesOf(b)!.subcategories!;
      expect(subs.map((s) => s.subcategory)).toEqual(["etfs", "stocks"]);
      expect(subsOf(b)).toEqual({
        etfs: { subcategory: "etfs", value: 2_000, costBasis: 1_500, coveredValue: 2_000 },
        stocks: { subcategory: "stocks", value: 1_500, costBasis: 800, coveredValue: 1_000 },
      });
      // The subcategories add up to the category
      expect(subs.reduce((t, s) => t + s.value, 0)).toBe(equitiesOf(b)!.value);
      // The holdings remember their subcategory for the next day's flows
      const held = equitiesOf(b)!.sources!.flatMap((s) => s.holdings!);
      expect(held.find((h) => h.key === "vwce")!.subcategory).toBe("etfs");
      // No flows on the first snapshot
      expect(subs.every((s) => !("netFlow" in s))).toBe(true);
    });

    it("splits the category's flow by subcategory", () => {
      const previous = write([stock("aapl", 1_000, 800), stock("vwce", 2_000, 1_500, "etfs")]);
      const b = write(
        [stock("aapl", 1_600, 1_300), stock("vwce", 2_100, 1_500, "etfs"), stock("nvda", 300, 300)],
        previous,
      );
      // aapl bought 500 more, nvda new at 300; the ETF only gained
      expect(subsOf(b).stocks).toMatchObject({ netFlow: 800 });
      expect(subsOf(b).etfs).toMatchObject({ netFlow: 0 });
      const total = equitiesOf(b)!.subcategories!.reduce((t, s) => t + s.netFlow!, 0);
      expect(total).toBe(equitiesOf(b)!.netFlow);
    });

    it("takes a reclassification out of one subcategory and into the other", () => {
      const previous = write([stock("vwce", 2_000, 1_500), stock("aapl", 1_000, 800)]);
      // VWCE was a stock, now it is an ETF, and it gained 100
      const b = write([stock("vwce", 2_100, 1_500, "etfs"), stock("aapl", 1_000, 800)], previous);
      expect(subsOf(b).stocks).toMatchObject({ value: 1_000, netFlow: -2_000 });
      expect(subsOf(b).etfs).toMatchObject({ value: 2_100, netFlow: 2_100 });
      // Within equities nothing moved
      expect(equitiesOf(b)!.netFlow).toBe(0);
    });

    it("keeps an emptied subcategory at zero for its outflow", () => {
      const previous = write([stock("aapl", 1_000, 800), stock("vwce", 2_000, 1_500, "etfs")]);
      const b = write([stock("vwce", 2_000, 1_500, "etfs")], previous);
      expect(subsOf(b).stocks).toEqual({ subcategory: "stocks", value: 0, netFlow: -1_000 });
    });

    it("uses a holding's exact trade flow within its subcategory", () => {
      const previous = write([stock("aapl", 5_000, 4_000)]);
      const b = buildSnapshotBreakdown(
        aggregateNetWorth([stock("aapl", 2_500, 2_000)]),
        [stock("aapl", 2_500, 2_000)],
        previous,
        new Map([["aapl", -2_600]]),
      ).categoryBreakdown;
      expect(subsOf(b).stocks.netFlow).toBe(-2_600);
    });

    it("marks every entry of a new row as recording subcategories", () => {
      const b = write([stock("aapl", 1_000, 800), holding({ source: "bank", category: "cash", valueBase: 50 })]);
      expect(b.every((e) => Array.isArray(e.subcategories))).toBe(true);
      expect(recordsSubcategories(b)).toBe(true);
      expect(recordsSubcategories([{ category: "equities", value: 1 }])).toBe(false);
      expect(recordsSubcategories([])).toBe(true);
    });

    it("records no flows against a row whose holdings have no subcategory", () => {
      const previous = write([stock("aapl", 1_000, 800)]).map((e) => ({
        ...e,
        subcategories: undefined,
        sources: e.sources!.map((s) => ({
          ...s,
          holdings: s.holdings?.map(({ subcategory: _s, ...h }) => h),
        })),
      }));
      expect(subcategoryFlowsFromHoldings(equitiesOf(previous), undefined)).toBeNull();
      const b = write([stock("aapl", 1_200, 1_000)], previous);
      // The category flow is still derived; the subcategories' are unknown
      expect(equitiesOf(b)!.netFlow).toBe(200);
      expect(subsOf(b).stocks).not.toHaveProperty("netFlow");
    });
  });

  it("flow-adjusts the investment categories only", () => {
    expect(["equities", "crypto", "commodities", "collectibles"].every(isFlowAdjustedCategory)).toBe(true);
    expect(["cash", "liabilities", "unclassified"].some(isFlowAdjustedCategory)).toBe(false);
  });
});

describe("loanMonthlyPaymentInBase", () => {
  const rates = fxRatesFromDaily([
    { date: "2026-11-10", currency: "CHF", unitsPerEur: 0.94 },
  ]);
  const loan = { scheduledPayment: 300, currency: "EUR", status: "active" };

  it("normalises the payment by its frequency", () => {
    expect(loanMonthlyPaymentInBase({ ...loan, paymentFrequency: "MONTHLY" }, rates)).toBe(300);
    expect(loanMonthlyPaymentInBase({ ...loan, paymentFrequency: "QUARTERLY" }, rates)).toBe(100);
    expect(loanMonthlyPaymentInBase({ ...loan, paymentFrequency: "SEMI_ANNUAL" }, rates)).toBe(50);
    expect(loanMonthlyPaymentInBase({ ...loan, paymentFrequency: "ANNUAL" }, rates)).toBe(25);
  });

  it("converts by the loan's currency and skips loans that do not count", () => {
    expect(
      loanMonthlyPaymentInBase({ ...loan, currency: "CHF", paymentFrequency: "MONTHLY", scheduledPayment: 94 }, rates),
    ).toBeCloseTo(100, 6);
    expect(
      loanMonthlyPaymentInBase({ ...loan, status: "paid_off", paymentFrequency: "MONTHLY" }, rates),
    ).toBe(0);
  });
});

describe("collapseIntradaySnapshots", () => {
  const row = (id: string, userId: string, date: string, timestamp: number) => ({
    id,
    userId,
    date,
    timestamp,
  });

  it("keeps the newest row per user per day and drops the rest", () => {
    const rows = [
      row("a1", "u1", "2026-11-10", 1_000),
      row("a2", "u1", "2026-11-10", 3_000),
      row("a3", "u1", "2026-11-10", 2_000),
      row("b1", "u1", "2026-11-11", 5_000),
      row("c1", "u2", "2026-11-10", 1_500),
      row("c2", "u2", "2026-11-10", 900),
    ];
    const { keep, drop } = collapseIntradaySnapshots(rows);
    expect(keep.map((r) => r.id)).toEqual(["a2", "b1", "c1"]);
    expect(drop.map((r) => r.id)).toEqual(["a1", "a3", "c2"]);
  });

  it("keeps the later row on a timestamp tie", () => {
    const { keep, drop } = collapseIntradaySnapshots([
      row("x", "u1", "2026-11-10", 1_000),
      row("y", "u1", "2026-11-10", 1_000),
    ]);
    expect(keep.map((r) => r.id)).toEqual(["y"]);
    expect(drop.map((r) => r.id)).toEqual(["x"]);
  });

  it("drops nothing when every day has one row", () => {
    const rows = [
      row("a", "u1", "2026-11-10", 1_000),
      row("b", "u1", "2026-11-11", 2_000),
    ];
    expect(collapseIntradaySnapshots(rows)).toEqual({ keep: rows, drop: [] });
  });
});

describe("providerSyncSnapshot", () => {
  it("takes an untagged snapshot when nothing failed", () => {
    expect(providerSyncSnapshot(3, 0)).toEqual({
      take: true,
      partial: undefined,
    });
    expect(providerSyncSnapshot(0, 0)).toEqual({
      take: true,
      partial: undefined,
    });
  });

  it("tags the snapshot partial when only some items failed", () => {
    expect(providerSyncSnapshot(2, 1)).toEqual({ take: true, partial: true });
  });

  it("takes no snapshot when every item failed", () => {
    expect(providerSyncSnapshot(0, 2)).toEqual({
      take: false,
      partial: undefined,
    });
  });
});

describe("snapshotPartial", () => {
  it("keeps a partial row partial on a manual or single-provider write", () => {
    expect(snapshotPartial(true, undefined)).toBe(true);
  });

  it("lets a full sync set or clear the flag", () => {
    expect(snapshotPartial(true, false)).toBeUndefined();
    expect(snapshotPartial(undefined, true)).toBe(true);
    expect(snapshotPartial(false, true)).toBe(true);
  });

  it("leaves a complete or new row unflagged on a manual write", () => {
    expect(snapshotPartial(undefined, undefined)).toBeUndefined();
    expect(snapshotPartial(false, undefined)).toBeUndefined();
  });
});
