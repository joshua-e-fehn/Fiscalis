import { describe, expect, it } from "vitest";
import {
  REFERENCE_TER,
  feeProjection,
  fundCostSummary,
  resolveTer,
  validateTer,
} from "./fundCosts";

describe("fundCostSummary", () => {
  it("sums value × TER and weights the TER by value", () => {
    const s = fundCostSummary([
      { key: "IWDA", value: 10_000, ter: 0.002 },
      { key: "EMIM", value: 5_000, ter: 0.0018 },
    ]);
    expect(s.yearlyFees).toBeCloseTo(29);
    expect(s.weightedTer).toBeCloseTo(29 / 15_000);
    expect(s.coverage).toBe(1);
    expect(s.unknown).toEqual({ count: 0, value: 0 });
    expect(s.positions.map((p) => p.key)).toEqual(["IWDA", "EMIM"]);
    expect(s.positions[0].yearlyFee).toBeCloseTo(20);
    expect(s.positions[0].feeShare).toBeCloseTo(20 / 29);
  });

  it("reports unknown TERs apart and never counts them as 0", () => {
    const s = fundCostSummary([
      { key: "VWCE", value: 30_000, ter: null },
      { key: "IWDA", value: 10_000, ter: 0.002 },
    ]);
    expect(s.yearlyFees).toBeCloseTo(20);
    // The weighted TER is the covered funds', not diluted by VWCE
    expect(s.weightedTer).toBeCloseTo(0.002);
    expect(s.coverage).toBeCloseTo(0.25);
    expect(s.unknown).toEqual({ count: 1, value: 30_000 });
    expect(s.positions.map((p) => [p.key, p.yearlyFee])).toEqual([
      ["IWDA", 20],
      ["VWCE", null],
    ]);
  });

  it("counts a known 0% TER as free", () => {
    const s = fundCostSummary([{ key: "ZERO", value: 1_000, ter: 0 }]);
    expect(s.yearlyFees).toBe(0);
    expect(s.weightedTer).toBe(0);
    expect(s.unknown.count).toBe(0);
    expect(s.positions[0].feeShare).toBeNull();
  });

  it("is empty without positive values", () => {
    const s = fundCostSummary([
      { key: "SHORT", value: -100, ter: 0.01 },
      { key: "NAN", value: Number.NaN, ter: 0.01 },
    ]);
    expect(s).toMatchObject({
      totalValue: 0,
      yearlyFees: 0,
      weightedTer: null,
      coverage: null,
      positions: [],
    });
  });
});

describe("feeProjection", () => {
  it("compounds at the gross return less the TER", () => {
    const [ten] = feeProjection({ value: 10_000, ter: 0.01, grossReturn: 0.06, years: [10] });
    expect(ten.withoutFees).toBeCloseTo(10_000 * 1.06 ** 10);
    expect(ten.atCurrentTer).toBeCloseTo(10_000 * 1.05 ** 10);
    expect(ten.atReferenceTer).toBeCloseTo(10_000 * (1.06 - REFERENCE_TER) ** 10);
    expect(ten.costDrag).toBeCloseTo(ten.withoutFees - ten.atCurrentTer);
    expect(ten.savingsVsReference).toBeGreaterThan(0);
  });

  it("projects 10, 20 and 30 years by default, the drag growing", () => {
    const points = feeProjection({ value: 50_000, ter: 0.0075, grossReturn: 0.06 });
    expect(points.map((p) => p.years)).toEqual([10, 20, 30]);
    expect(points[1].costDrag).toBeGreaterThan(points[0].costDrag);
    expect(points[2].costDrag).toBeGreaterThan(points[1].costDrag);
  });

  it("shows a negative saving when the funds are cheaper than the reference", () => {
    const [p] = feeProjection({ value: 1_000, ter: 0.0005, grossReturn: 0.05, years: [20] });
    expect(p.savingsVsReference).toBeLessThan(0);
  });

  it("never compounds below zero", () => {
    const [p] = feeProjection({ value: 1_000, ter: 0.01, grossReturn: -1.5, years: [5] });
    expect(p.atCurrentTer).toBe(0);
    expect(p.withoutFees).toBe(0);
  });
});

describe("resolveTer (ENG-375)", () => {
  it("prefers the user's TER over Yahoo's", () => {
    expect(resolveTer(0.002, 0.0007)).toEqual({ ter: 0.0007, source: "user" });
    expect(resolveTer(0.002, undefined)).toEqual({ ter: 0.002, source: "yahoo" });
    expect(resolveTer(null, 0)).toEqual({ ter: 0, source: "user" });
  });

  it("is unknown, never 0, without a plausible TER", () => {
    expect(resolveTer(null, null)).toEqual({ ter: null, source: null });
    expect(resolveTer(0.5, undefined)).toEqual({ ter: null, source: null });
    expect(resolveTer(undefined, Number.NaN)).toEqual({ ter: null, source: null });
  });
});

describe("validateTer", () => {
  it("accepts 0 up to below 10%", () => {
    expect(validateTer(0)).toBeNull();
    expect(validateTer(0.0022)).toBeNull();
    expect(validateTer(0.1)).toBe("terInvalid");
    expect(validateTer(-0.001)).toBe("terInvalid");
    expect(validateTer(Number.POSITIVE_INFINITY)).toBe("terInvalid");
  });
});
