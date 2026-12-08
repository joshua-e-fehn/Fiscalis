import { describe, expect, it } from "vitest";

import {
  CONCENTRATION_THRESHOLD,
  INSIGHT_RULES,
  STALE_PRICE_DAYS,
  concentration,
  evaluateInsights,
  missingCostBasis,
  staleValuation,
  staleValuationCutoff,
  stalePrice,
  toInsightPosition,
  type InsightContext,
  type InsightPosition,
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
): InsightContext {
  return { positions, profitLossCoverage, now: NOW };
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
