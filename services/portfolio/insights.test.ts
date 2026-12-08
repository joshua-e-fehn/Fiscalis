import { describe, expect, it } from "vitest";

import {
  CONCENTRATION_THRESHOLD,
  DEFAULT_INSIGHT_THRESHOLDS,
  ETF_OVERLAP_THRESHOLD,
  HIGH_TER_THRESHOLD,
  INSIGHT_RULES,
  METADATA_RULES,
  STALE_PRICE_DAYS,
  concentration,
  etfOverlap,
  evaluateInsights,
  highTer,
  missingCostBasis,
  optionsExpiring,
  staleValuation,
  staleValuationCutoff,
  stalePrice,
  terUnknown,
  toInsightPosition,
  type InsightContext,
  type InsightPosition,
  type InsightThresholds,
} from "./insights";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

let seq = 0;
function position(overrides: Partial<InsightPosition> = {}): InsightPosition {
  seq += 1;
  return {
    key: `P${seq}`,
    name: "SAP",
    value: 100,
    hasProfitLoss: true,
    pricedAt: NOW - DAY,
    valuedOn: null,
    ...overrides,
  };
}

function context(
  positions: InsightPosition[],
  profitLossCoverage: number | null = null,
  thresholds?: Partial<InsightThresholds>,
): InsightContext {
  return {
    positions,
    profitLossCoverage,
    now: NOW,
    ...(thresholds
      ? { thresholds: { ...DEFAULT_INSIGHT_THRESHOLDS, ...thresholds } }
      : {}),
  };
}

describe("missingCostBasis", () => {
  it("says nothing when every position has a P/L", () => {
    expect(missingCostBasis(context([position(), position()], 1))).toEqual([]);
  });

  it("counts the positions without a cost basis, with the summary's coverage", () => {
    const positions = [
      position({ value: 300 }),
      position({ value: 100, hasProfitLoss: false }),
    ];
    expect(missingCostBasis(context(positions, 0.7))).toEqual([
      {
        id: "missing-cost-basis",
        severity: "info",
        messageKey: "missingCostBasis",
        values: { count: 1, coverage: 0.7 },
      },
    ]);
  });

  it("derives the coverage from the positions when the summary has none", () => {
    const positions = [
      position({ value: 300 }),
      position({ value: 100, hasProfitLoss: false }),
    ];
    expect(missingCostBasis(context(positions))[0].values.coverage).toBe(0.75);
  });

  it("says there is no P/L when no position has a cost basis", () => {
    const positions = [
      position({ hasProfitLoss: false }),
      position({ hasProfitLoss: false }),
    ];
    expect(missingCostBasis(context(positions, 0))).toEqual([
      {
        id: "missing-cost-basis",
        severity: "info",
        messageKey: "missingCostBasisAll",
        values: { count: 2 },
      },
    ]);
  });

  it("says nothing when the P/L covers (nearly) all of the value", () => {
    // 99.9 % would read "covers only 100 %"; the P/L KPI calls it full too
    const positions = [
      position({ value: 9990 }),
      position({ value: 10, hasProfitLoss: false }),
    ];
    expect(missingCostBasis(context(positions, 0.999))).toEqual([]);
    expect(missingCostBasis(context(positions))).toEqual([]);
  });

  it("ignores empty positions", () => {
    const positions = [position(), position({ value: 0, hasProfitLoss: false })];
    expect(missingCostBasis(context(positions, 1))).toEqual([]);
  });
});

describe("stalePrice", () => {
  it("says nothing within the window", () => {
    const fresh = position({ pricedAt: NOW - STALE_PRICE_DAYS * DAY + 1 });
    expect(stalePrice(context([fresh]))).toEqual([]);
  });

  it("counts stale synced prices and the oldest one's age in days", () => {
    const positions = [
      position({ pricedAt: NOW - 10 * DAY }),
      position({ pricedAt: NOW - 30.5 * DAY }),
      position(),
    ];
    expect(stalePrice(context(positions))).toEqual([
      {
        id: "stale-price",
        severity: "warning",
        messageKey: "stalePrice",
        values: { count: 2, days: 30 },
      },
    ]);
  });

  it("ignores the user's own records, which have no price time", () => {
    expect(stalePrice(context([position({ pricedAt: null })]))).toEqual([]);
  });
});

describe("stalePrice with the user's window", () => {
  it("judges by the user's stale-price days", () => {
    const positions = [position({ pricedAt: NOW - 3 * DAY })];
    expect(stalePrice(context(positions))).toEqual([]);
    expect(
      stalePrice(context(positions, null, { stalePriceDays: 2 }))[0].values,
    ).toEqual({ count: 1, days: 3 });
  });
});

describe("staleValuation", () => {
  it("dates the cutoff twelve calendar months back", () => {
    expect(staleValuationCutoff(NOW)).toBe("2025-12-08");
    expect(staleValuationCutoff(Date.parse("2028-02-29T00:00:00Z"))).toBe(
      "2027-02-28",
    );
  });

  it("flags valuations older than twelve months", () => {
    const positions = [
      position({ pricedAt: null, valuedOn: "2025-12-07" }),
      position({ pricedAt: null, valuedOn: "2025-12-08" }),
      position({ pricedAt: null, valuedOn: "2024-01-01" }),
    ];
    expect(staleValuation(context(positions))).toEqual([
      {
        id: "stale-valuation",
        severity: "warning",
        messageKey: "staleValuation",
        values: { count: 2, months: 12 },
      },
    ]);
  });

  it("ignores positions without a manual valuation", () => {
    expect(staleValuation(context([position()]))).toEqual([]);
  });

  it("judges by the user's stale-valuation months", () => {
    const positions = [position({ pricedAt: null, valuedOn: "2026-05-01" })];
    expect(staleValuation(context(positions))).toEqual([]);
    expect(
      staleValuation(context(positions, null, { staleValuationMonths: 6 }))[0]
        .values,
    ).toEqual({ count: 1, months: 6 });
    expect(staleValuationCutoff(NOW, 6)).toBe("2026-06-08");
  });
});

describe("concentration", () => {
  it("names the largest position above the threshold", () => {
    const positions = [
      position({ name: "NVDA", value: 600 }),
      position({ name: "SAP", value: 400 }),
    ];
    expect(concentration(context(positions))).toEqual([
      {
        id: "concentration",
        severity: "info",
        messageKey: "concentration",
        values: { name: "NVDA", share: 0.6 },
      },
    ]);
  });

  it("says nothing at or below the threshold", () => {
    const positions = [1, 2, 3, 4].map((i) =>
      position({ name: `P${i}`, value: 100 }),
    );
    // Each holds exactly the threshold
    expect(100 / 400).toBe(CONCENTRATION_THRESHOLD);
    expect(concentration(context(positions))).toEqual([]);
  });

  it("says nothing about a single position", () => {
    expect(concentration(context([position()]))).toEqual([]);
  });

  it("judges by the user's concentration threshold", () => {
    const positions = [
      position({ name: "NVDA", value: 600 }),
      position({ name: "SAP", value: 400 }),
    ];
    expect(
      concentration(context(positions, null, { concentrationThreshold: 0.6 })),
    ).toEqual([]);
    expect(
      concentration(context(positions, null, { concentrationThreshold: 0.5 })),
    ).toHaveLength(1);
  });

  it("says nothing when nothing is held", () => {
    expect(concentration(context([position({ value: 0 }), position({ value: 0 })]))).toEqual([]);
  });

  it("weighs the same symbol at two brokers as one holding", () => {
    // 3 × 100 of SAP vs 2 × 150 elsewhere: SAP is 30 %, not 10 %
    const positions = [
      position({ key: "SAP", value: 100 }),
      position({ key: "SAP", value: 100 }),
      position({ key: "SAP", value: 100 }),
      position({ key: "NVDA", name: "NVDA", value: 350 }),
      position({ key: "MSFT", name: "MSFT", value: 350 }),
    ];
    expect(concentration(context(positions))).toEqual([
      expect.objectContaining({ values: { name: "NVDA", share: 0.35 } }),
    ]);
  });
});

/** An option position whose symbol is an OCC contract expiring on `expiry` */
function option(expiry: string, overrides: Partial<InsightPosition> = {}) {
  const [y, m, d] = expiry.split("-");
  return position({
    symbol: `AAPL  ${y.slice(2)}${m}${d}C00150000`,
    name: "AAPL call",
    quantity: 1,
    ...overrides,
  });
}

describe("optionsExpiring", () => {
  // NOW is 2026-12-08 12:00 UTC, 07:00 in New York
  it("counts the contracts expiring within the window and the soonest", () => {
    const positions = [
      option("2026-12-11"),
      option("2026-12-18"),
      option("2026-12-22"),
      option("2027-01-15"),
    ];
    expect(optionsExpiring(context(positions))).toEqual([
      {
        id: "options-expiring",
        severity: "warning",
        messageKey: "optionsExpiring",
        values: { count: 3, days: 14, soonest: 3 },
      },
    ]);
  });

  it("leaves out expired contracts and unreadable symbols", () => {
    const positions = [
      option("2026-12-01"),
      position({ symbol: "MYSTERY", name: "Some option", quantity: 1 }),
    ];
    expect(optionsExpiring(context(positions))).toEqual([]);
  });

  it("uses the user's window", () => {
    const positions = [option("2026-12-18")];
    expect(
      optionsExpiring(context(positions, null, { expiringSoonDays: 7 })),
    ).toEqual([]);
    expect(
      optionsExpiring(context(positions, null, { expiringSoonDays: 30 }))[0]
        .values,
    ).toEqual({ count: 1, days: 30, soonest: 10 });
  });

  it("counts from the New York date, not the UTC one", () => {
    // 02:00 UTC on Dec 9 is still Dec 8 in New York: a Dec 8 contract
    // expires today rather than having expired yesterday
    const lateNight: InsightContext = {
      ...context([option("2026-12-08")]),
      now: Date.parse("2026-12-09T02:00:00Z"),
    };
    expect(optionsExpiring(lateNight)[0].values).toEqual({
      count: 1,
      days: 14,
      soonest: 0,
    });
  });
});

const holding = (symbol: string, weight: number) => ({
  symbol,
  name: symbol,
  weight,
});
const WORLD = [holding("AAPL", 0.05), holding("MSFT", 0.045), holding("NVDA", 0.04)];
const SP500 = [holding("AAPL", 0.07), holding("MSFT", 0.065), holding("NVDA", 0.06)];
const EM = [holding("TSM", 0.09), holding("TCEHY", 0.04)];

describe("etfOverlap", () => {
  it("names the pair with the largest top-10 overlap above the threshold", () => {
    const positions = [
      position({ key: "IWDA", name: "MSCI World", topHoldings: WORLD.map((h) => ({ ...h, weight: h.weight * 2 })) }),
      position({ key: "CSPX", name: "S&P 500", topHoldings: SP500.map((h) => ({ ...h, weight: h.weight * 2 })) }),
      position({ key: "EIMI", name: "EM", topHoldings: EM }),
    ];
    const [insight] = etfOverlap(context(positions));
    expect(insight).toMatchObject({
      id: "etf-overlap",
      severity: "info",
      messageKey: "etfOverlap",
      values: { first: "MSCI World", second: "S&P 500" },
    });
    expect(insight.values.overlap).toBeCloseTo(0.27);
  });

  it("says how many more pairs are above the threshold", () => {
    const positions = ["A", "B", "C"].map((key) =>
      position({ key, name: key, topHoldings: SP500.map((h) => ({ ...h, weight: h.weight * 2 })) }),
    );
    const [insight] = etfOverlap(context(positions));
    expect(insight.messageKey).toBe("etfOverlapMore");
    expect(insight.values.more).toBe(2);
  });

  it("says nothing at or below the threshold, or without holdings", () => {
    const positions = [
      position({ key: "IWDA", name: "World", topHoldings: WORLD }),
      position({ key: "CSPX", name: "S&P", topHoldings: SP500 }),
      position({ key: "X", name: "No data", topHoldings: [] }),
    ];
    // 0.135 in common: below the default 20 %
    expect(ETF_OVERLAP_THRESHOLD).toBe(0.2);
    expect(etfOverlap(context(positions))).toEqual([]);
    expect(
      etfOverlap(context(positions, null, { etfOverlapThreshold: 0.1 })),
    ).toHaveLength(1);
  });

  it("never compares an ETF held at two brokers with itself", () => {
    const positions = [
      position({ key: "CSPX", name: "S&P", topHoldings: SP500 }),
      position({ key: "CSPX", name: "S&P", topHoldings: SP500 }),
    ];
    expect(etfOverlap(context(positions, null, { etfOverlapThreshold: 0.01 }))).toEqual([]);
  });
});

describe("highTer", () => {
  it("flags a weighted TER above the threshold with the yearly fees", () => {
    const positions = [
      position({ key: "ACTIVE", value: 10_000, ter: 0.015 }),
      position({ key: "IWDA", value: 10_000, ter: 0.002 }),
      position({ key: "UNKNOWN", value: 50_000, ter: null }),
    ];
    const [insight] = highTer(context(positions));
    expect(insight).toMatchObject({
      id: "high-ter",
      severity: "info",
      messageKey: "highTer",
      values: { threshold: HIGH_TER_THRESHOLD },
    });
    // Over the funds with a known TER only
    expect(insight.values.ter).toBeCloseTo(0.0085);
    expect(insight.amounts!.fees).toBeCloseTo(170);
  });

  it("says nothing at or below the threshold, or when no TER is known", () => {
    expect(highTer(context([position({ ter: 0.005 })]))).toEqual([]);
    expect(highTer(context([position({ ter: null })]))).toEqual([]);
    expect(
      highTer(context([position({ ter: 0.003 })], null, { highTerThreshold: 0.002 })),
    ).toHaveLength(1);
  });
});

describe("terUnknown", () => {
  it("counts the funds without a TER and the share of value they hold", () => {
    const positions = [
      position({ key: "A", value: 300, ter: null }),
      position({ key: "B", value: 100, ter: 0.002 }),
      position({ key: "C", value: 0, ter: null }),
    ];
    expect(terUnknown(context(positions))).toEqual([
      {
        id: "ter-unknown",
        severity: "info",
        messageKey: "terUnknown",
        values: { count: 1, share: 0.75 },
      },
    ]);
  });

  it("says nothing when every TER is known", () => {
    expect(terUnknown(context([position({ ter: 0.002 })]))).toEqual([]);
  });

  it("counts a fund held at two brokers once", () => {
    const positions = [
      position({ key: "A", ter: null }),
      position({ key: "A", ter: null }),
    ];
    expect(terUnknown(context(positions))[0].values.count).toBe(1);
  });
});

describe("METADATA_RULES", () => {
  it("lists the rules that read the Yahoo metadata", () => {
    expect([...METADATA_RULES].sort()).toEqual(["etf-overlap", "high-ter", "ter-unknown"]);
  });
});

describe("evaluateInsights", () => {
  it("runs only the listed rules, warnings first, else in config order", () => {
    const positions = [
      position({ name: "NVDA", value: 900, pricedAt: NOW - 20 * DAY }),
      position({ value: 100, hasProfitLoss: false }),
    ];
    const ids = evaluateInsights(
      ["missing-cost-basis", "concentration", "stale-price"],
      context(positions, 0.9),
    ).map((i) => i.id);
    expect(ids).toEqual(["stale-price", "missing-cost-basis", "concentration"]);
    expect(
      evaluateInsights(["concentration"], context(positions)).map((i) => i.id),
    ).toEqual(["concentration"]);
  });

  it("is empty when there is nothing to say", () => {
    expect(
      evaluateInsights(Object.keys(INSIGHT_RULES) as never, context([])),
    ).toEqual([]);
  });
});

describe("toInsightPosition", () => {
  it("reads a synced broker position", () => {
    expect(
      toInsightPosition({
        id: "pos1",
        symbol: "sap",
        name: "SAP",
        valueInBaseCurrency: 500,
        unrealizedPL: 20,
        pricedAt: NOW,
      }),
    ).toEqual({
      key: "SAP",
      name: "SAP",
      symbol: "sap",
      quantity: undefined,
      ter: null,
      topHoldings: [],
      value: 500,
      hasProfitLoss: true,
      pricedAt: NOW,
      valuedOn: null,
    });
  });

  it("reads a manual asset's latest valuation date", () => {
    const p = toInsightPosition({
      id: "asset1",
      name: "Startup GmbH",
      valueInBaseCurrency: 10_000,
      metadata: { valuedOn: "2025-01-31" },
    });
    expect(p).toMatchObject({
      hasProfitLoss: false,
      pricedAt: null,
      valuedOn: "2025-01-31",
    });
  });

  it("reads the fund's TER and top holdings from its metadata", () => {
    const p = toInsightPosition(
      { id: "x", symbol: "IWDA", name: "World", valueInBaseCurrency: 1, quantity: 3 },
      { ter: 0.002, topHoldings: WORLD },
    );
    expect(p).toMatchObject({ quantity: 3, ter: 0.002, topHoldings: WORLD });
  });

  it("reads a manual-price override's date, not a mark-to-model one", () => {
    const manual = toInsightPosition({
      id: "x",
      name: "X",
      valueInBaseCurrency: 1,
      valuation: { override: { kind: "manualPrice", asOf: "2025-06-01" } },
    });
    const model = toInsightPosition({
      id: "x",
      name: "X",
      valueInBaseCurrency: 1,
      valuation: { override: { kind: "markToModel", asOf: "2025-06-01" } },
    });
    expect(manual.valuedOn).toBe("2025-06-01");
    expect(model.valuedOn).toBeNull();
  });
});
