import { describe, expect, it } from "vitest";
import {
  BENCHMARK_BACKFILL_RANGE,
  DEFAULT_BENCHMARK,
  benchmarkChoice,
  benchmarkFetchRange,
  benchmarkOverlay,
  closeOnOrBefore,
  isBenchmarkChoice,
} from "./benchmark";

describe("benchmarkChoice", () => {
  it("keeps an offered choice, none included", () => {
    expect(benchmarkChoice("sp500")).toBe("sp500");
    expect(benchmarkChoice("none")).toBe("none");
  });

  it("falls back to the default for nothing or an unknown id", () => {
    expect(benchmarkChoice(undefined)).toBe(DEFAULT_BENCHMARK);
    expect(benchmarkChoice(null)).toBe(DEFAULT_BENCHMARK);
    expect(benchmarkChoice("dax")).toBe(DEFAULT_BENCHMARK);
    expect(isBenchmarkChoice("toString")).toBe(false);
  });
});

describe("benchmarkFetchRange", () => {
  it("backfills without a stored close", () => {
    expect(benchmarkFetchRange(null, "2026-12-08")).toBe(BENCHMARK_BACKFILL_RANGE);
  });

  it("fetches the shortest range that reaches back past the latest close", () => {
    expect(benchmarkFetchRange("2026-12-05", "2026-12-08")).toBe("1mo");
    expect(benchmarkFetchRange("2026-10-01", "2026-12-08")).toBe("3mo");
    expect(benchmarkFetchRange("2026-03-01", "2026-12-08")).toBe("1y");
    expect(benchmarkFetchRange("2024-01-01", "2026-12-08")).toBe("5y");
  });
});

describe("closeOnOrBefore", () => {
  const closes = [
    { date: "2026-12-04", close: 100 },
    { date: "2026-12-07", close: 102 },
  ];

  it("holds the last close over a weekend", () => {
    expect(closeOnOrBefore(closes, "2026-12-06")).toBe(100);
    expect(closeOnOrBefore(closes, "2026-12-07")).toBe(102);
    expect(closeOnOrBefore(closes, "2027-01-01")).toBe(102);
  });

  it("is null before the first close", () => {
    expect(closeOnOrBefore(closes, "2026-12-01")).toBeNull();
    expect(closeOnOrBefore([], "2026-12-01")).toBeNull();
  });
});

describe("benchmarkOverlay", () => {
  it("starts at the series' first return and moves with the level", () => {
    const levels = [200, 210, 190];
    expect(
      benchmarkOverlay(
        [0, 1, 2].map((timestamp) => ({ timestamp, returnPercent: timestamp * 3 })),
        (t) => levels[t],
      ).map((x) => Number(x!.toFixed(6))),
    ).toEqual([0, 5, -5]);
  });

  it("rebases where the benchmark is first known", () => {
    const overlay = benchmarkOverlay(
      [
        { timestamp: 0, returnPercent: 0 },
        { timestamp: 1, returnPercent: 10 },
        { timestamp: 2, returnPercent: 12 },
      ],
      (t) => (t === 0 ? null : t === 1 ? 50 : 55),
    );
    expect(overlay[0]).toBeNull();
    expect(overlay[1]).toBeCloseTo(10);
    // 1.10 × 55/50 = 1.21
    expect(overlay[2]).toBeCloseTo(21);
  });

  it("waits for a known return to rebase on", () => {
    expect(
      benchmarkOverlay(
        [
          { timestamp: 0, returnPercent: null },
          { timestamp: 1, returnPercent: 0 },
        ],
        () => 10,
      ),
    ).toEqual([null, 0]);
  });
});
