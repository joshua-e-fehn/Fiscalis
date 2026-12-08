import { describe, expect, it } from "vitest";
import fixtures from "../pricing/fixtures/yahooQuoteSummary.json";
import { parseFundMetadata } from "../pricing/yahooFundMetadata";
import {
  lookThroughHoldings,
  lookThroughSectors,
  overlapMatrix,
  pairOverlap,
} from "./etfOverlap";

const h = (symbol: string, weight: number, name = symbol) => ({ symbol, name, weight });

describe("lookThroughHoldings", () => {
  it("weights each ETF's holdings by the ETF's share and combines by symbol", () => {
    const lt = lookThroughHoldings([
      { key: "A", value: 3_000, holdings: [h("AAPL", 0.1), h("MSFT", 0.05)] },
      { key: "B", value: 1_000, holdings: [h("aapl", 0.2), h("TSM", 0.04)] },
    ]);
    expect(lt.totalValue).toBe(4_000);
    expect(lt.coveredValue).toBe(4_000);
    const aapl = lt.holdings[0];
    expect(aapl.symbols).toEqual(["AAPL"]);
    // 0.75 × 0.1 + 0.25 × 0.2
    expect(aapl.weight).toBeCloseTo(0.125);
    expect(aapl.value).toBeCloseTo(500);
    expect(aapl.funds).toEqual(["A", "B"]);
    expect(lt.holdings.map((x) => x.symbols[0])).toEqual(["AAPL", "MSFT", "TSM"]);
    expect(lt.explainedWeight).toBeCloseTo(0.125 + 0.0375 + 0.01);
  });

  it("combines an issuer's share classes (ENG-410)", () => {
    const lt = lookThroughHoldings([
      {
        key: "A",
        value: 1_000,
        holdings: [h("GOOGL", 0.03, "Alphabet Inc Class A"), h("GOOG", 0.02, "Alphabet Inc Class C")],
      },
      { key: "B", value: 1_000, holdings: [h("GOOG", 0.04, "Alphabet Inc Class C")] },
    ]);
    expect(lt.holdings).toHaveLength(1);
    expect(lt.holdings[0]).toMatchObject({
      name: "Alphabet Inc",
      symbols: ["GOOGL", "GOOG"],
      funds: ["A", "B"],
    });
    expect(lt.holdings[0].weight).toBeCloseTo(0.5 * 0.05 + 0.5 * 0.04);
  });

  it("counts an ETF without holdings in the total but not as covered", () => {
    const lt = lookThroughHoldings([
      { key: "A", value: 1_000, holdings: [h("AAPL", 0.1)] },
      { key: "B", value: 1_000, holdings: [] },
      { key: "C", value: -50, holdings: [h("X", 0.5)] },
    ]);
    expect(lt.totalValue).toBe(2_000);
    expect(lt.coveredValue).toBe(1_000);
    expect(lt.holdings).toHaveLength(1);
    expect(lt.holdings[0].weight).toBeCloseTo(0.05);
  });

  it("is empty without value", () => {
    expect(lookThroughHoldings([])).toEqual({
      totalValue: 0,
      coveredValue: 0,
      holdings: [],
      explainedWeight: 0,
    });
  });
});

describe("pairOverlap", () => {
  it("sums the smaller weight of each shared holding", () => {
    expect(
      pairOverlap([h("AAPL", 0.05), h("MSFT", 0.04), h("X", 0.01)], [h("AAPL", 0.06), h("msft", 0.02)]),
    ).toBeCloseTo(0.05 + 0.02);
    expect(pairOverlap([h("A", 0.1)], [h("B", 0.1)])).toBe(0);
  });

  it("overlaps one ETF's GOOGL with another's GOOG", () => {
    expect(
      pairOverlap(
        [h("GOOGL", 0.03, "Alphabet Inc Class A"), h("GOOG", 0.02, "Alphabet Inc Class C")],
        [h("GOOG", 0.04, "Alphabet Inc Class C")],
      ),
    ).toBeCloseTo(0.04);
    expect(pairOverlap([h("BRK-A", 0.02)], [h("BRK-B", 0.03)])).toBeCloseTo(0.02);
  });

  it("finds the recorded IWDA / VWCE top-10 overlap", () => {
    const iwda = parseFundMetadata(fixtures["IWDA.AS"])!.topHoldings;
    const vwce = parseFundMetadata(fixtures["VWCE.DE"])!.topHoldings;
    const overlap = pairOverlap(iwda, vwce);
    // 9 shared names (VWCE has TSMC instead of LLY): a sizeable lower bound
    expect(overlap).toBeGreaterThan(0.18);
    expect(overlap).toBeLessThan(pairOverlap(iwda, iwda));
  });
});

describe("overlapMatrix", () => {
  it("is symmetric with each top 10's total on the diagonal", () => {
    const m = overlapMatrix([
      { key: "A", value: 1, holdings: [h("X", 0.1), h("Y", 0.2)] },
      { key: "NONE", value: 1, holdings: [] },
      { key: "B", value: 1, holdings: [h("Y", 0.1), h("Z", 0.3)] },
    ]);
    expect(m.keys).toEqual(["A", "B"]);
    expect(m.cells[0][0]).toBeCloseTo(0.3);
    expect(m.cells[0][1]).toBeCloseTo(0.1);
    expect(m.cells[1][0]).toBeCloseTo(0.1);
    expect(m.cells[1][1]).toBeCloseTo(0.4);
  });
});

describe("lookThroughSectors", () => {
  it("weights sectors over the ETFs that report them", () => {
    expect(
      lookThroughSectors([
        { key: "A", value: 3_000, holdings: [], sectorWeights: { technology: 0.4, energy: 0.1 } },
        { key: "B", value: 1_000, holdings: [], sectorWeights: { technology: 0.2, healthcare: 0.3 } },
        { key: "C", value: 9_000, holdings: [] },
      ]),
    ).toEqual([
      { sector: "technology", weight: expect.closeTo(0.35) },
      { sector: "energy", weight: expect.closeTo(0.075) },
      { sector: "healthcare", weight: expect.closeTo(0.075) },
    ]);
  });
});
