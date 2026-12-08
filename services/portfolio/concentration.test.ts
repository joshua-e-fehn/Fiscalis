import { describe, expect, it } from "vitest";

import {
  concentration,
  effectiveHoldings,
  herfindahlIndex,
  holdingWeights,
  LARGEST_POSITION_WARNING,
  topShare,
} from "./concentration";

const h = (key: string, value: number, name = key) => ({ key, name, value });

describe("holdingWeights", () => {
  it("weighs positive holdings largest first, merging equal keys", () => {
    const w = holdingWeights([h("MSFT", 30), h("AAPL", 20), h("AAPL", 50)]);
    expect(w.map((x) => [x.key, x.value, x.weight])).toEqual([
      ["AAPL", 70, 0.7],
      ["MSFT", 30, 0.3],
    ]);
  });

  it("gives shorts and zeros no weight and never groups into other", () => {
    const many = Array.from({ length: 20 }, (_, i) => h(`S${i}`, 1));
    const w = holdingWeights([...many, h("SHORT", -5), h("ZERO", 0)]);
    expect(w).toHaveLength(20);
    expect(w.every((x) => x.weight === 0.05)).toBe(true);
  });

  it("returns nothing for no positive holding", () => {
    expect(holdingWeights([h("X", -1)])).toEqual([]);
  });
});

describe("herfindahlIndex and effectiveHoldings", () => {
  it("is 1 for a single holding and 1/n for n equal ones", () => {
    expect(herfindahlIndex([1])).toBe(1);
    expect(herfindahlIndex([0.25, 0.25, 0.25, 0.25])).toBeCloseTo(0.25);
    expect(effectiveHoldings([0.25, 0.25, 0.25, 0.25])).toBeCloseTo(4);
  });

  it("counts an unequal set as fewer holdings", () => {
    // 0.5² + 0.3² + 0.2² = 0.38
    expect(herfindahlIndex([0.5, 0.3, 0.2])).toBeCloseTo(0.38);
    expect(effectiveHoldings([0.5, 0.3, 0.2])).toBeCloseTo(1 / 0.38);
  });

  it("has no effective count without weights", () => {
    expect(herfindahlIndex([])).toBe(0);
    expect(effectiveHoldings([])).toBeNull();
  });
});

describe("topShare", () => {
  it("sums the n largest regardless of order", () => {
    expect(topShare([0.1, 0.5, 0.4], 2)).toBeCloseTo(0.9);
    expect(topShare([0.1, 0.5, 0.4], 10)).toBeCloseTo(1);
    expect(topShare([0.1, 0.5], 0)).toBe(0);
  });
});

describe("concentration", () => {
  it("summarises weights, top shares and the warning", () => {
    const c = concentration([
      h("A", 40),
      h("B", 20),
      h("C", 15),
      h("D", 10),
      h("E", 10),
      h("F", 5),
      h("SHORT", -3),
    ]);
    expect(c.total).toBe(100);
    expect(c.largest?.key).toBe("A");
    expect(c.top1Share).toBeCloseTo(0.4);
    expect(c.topN).toBe(5);
    expect(c.topNShare).toBeCloseTo(0.95);
    expect(c.hhi).toBeCloseTo(0.16 + 0.04 + 0.0225 + 0.01 + 0.01 + 0.0025);
    expect(c.effectiveCount).toBeCloseTo(1 / c.hhi);
    expect(c.excluded).toBe(1);
    expect(c.largestAboveThreshold).toBe(true);
  });

  it("warns only above the threshold", () => {
    const even = Array.from({ length: 5 }, (_, i) => h(`S${i}`, 1));
    expect(LARGEST_POSITION_WARNING).toBe(0.2);
    expect(concentration(even).largestAboveThreshold).toBe(false);
    expect(
      concentration(even, { warnAbove: 0.1 }).largestAboveThreshold,
    ).toBe(true);
  });

  it("is empty for no positive holdings", () => {
    const c = concentration([]);
    expect(c.largest).toBeNull();
    expect(c.effectiveCount).toBeNull();
    expect(c.top1Share).toBe(0);
    expect(c.topNShare).toBe(0);
    expect(c.largestAboveThreshold).toBe(false);
  });
});
