/**
 * Performance Calculation Service - Unit Tests
 *
 * Tests for discrete, continuous, and hybrid performance calculation strategies.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DiscretePerformanceStrategy,
  calculateDiscretePerformance,
  getDiscreteStrategy,
} from "./strategies/discrete";
import type {
  DiscretePerformanceInput,
  PerformanceCalculationOptions,
} from "./strategies/types";
import type { SnapshotData } from "./types";

// ═══════════════════════════════════════════════════════════════
// Test Utilities
// ═══════════════════════════════════════════════════════════════

const MS_PER_DAY = 86400000;
const TOTAL = { kind: "totalAssets" } as const;

// Pinned clock: fixtures and calculations all read this time
const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * Create a mock snapshot at a given timestamp
 */
function createSnapshot(
  daysAgo: number,
  totalAssets: number,
  options?: {
    totalCostBasis?: number;
    totalLiabilities?: number;
    categoryBreakdown?: Array<{
      category: string;
      value: number;
      costBasis?: number;
    }>;
  },
): SnapshotData {
  const now = Date.now();
  const timestamp = now - daysAgo * MS_PER_DAY;
  const date = new Date(timestamp).toISOString().split("T")[0];

  return {
    timestamp,
    date,
    totalAssets,
    totalLiabilities: options?.totalLiabilities ?? 0,
    netWorth: totalAssets - (options?.totalLiabilities ?? 0),
    totalCostBasis: options?.totalCostBasis,
    categoryBreakdown: options?.categoryBreakdown,
  };
}

/**
 * Create a series of snapshots with linear growth
 */
function createLinearGrowthSnapshots(
  count: number,
  startValue: number,
  endValue: number,
  daysSpan: number,
): SnapshotData[] {
  const snapshots: SnapshotData[] = [];
  const valueStep = (endValue - startValue) / (count - 1);
  const dayStep = daysSpan / (count - 1);

  for (let i = 0; i < count; i++) {
    const daysAgo = daysSpan - i * dayStep;
    const value = startValue + i * valueStep;
    snapshots.push(createSnapshot(daysAgo, value));
  }

  return snapshots;
}

// ═══════════════════════════════════════════════════════════════
// Discrete Performance Strategy Tests
// ═══════════════════════════════════════════════════════════════

describe("DiscretePerformanceStrategy", () => {
  let strategy: DiscretePerformanceStrategy;

  beforeEach(() => {
    strategy = new DiscretePerformanceStrategy();
  });

  describe("calculate", () => {
    it("should return empty metrics for empty snapshots", () => {
      const input: DiscretePerformanceInput = {
        snapshots: [],
        metric: TOTAL,
      };
      const options: PerformanceCalculationOptions = {
        timeRange: "Month",
        includeDataPoints: true,
      };

      const result = strategy.calculate(input, options);

      expect(result.metrics.startValue).toBeNull();
      expect(result.metrics.endValue).toBe(0);
      expect(result.metrics.absoluteChange).toBeNull();
      expect(result.metrics.percentChange).toBeNull();
      expect(result.metrics.insufficientHistory).toBe(true);
      expect(result.metrics.dataQuality).toBe("low");
      expect(result.valueType).toBe("discrete");
    });

    it("should calculate positive growth correctly", () => {
      const snapshots = createLinearGrowthSnapshots(10, 10000, 12000, 30);
      const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
      const options: PerformanceCalculationOptions = {
        timeRange: "Month",
        includeDataPoints: true,
      };

      const result = strategy.calculate(input, options);

      expect(result.metrics.absoluteChange).toBeCloseTo(2000, -1);
      expect(result.metrics.percentChange).toBeCloseTo(20, 0);
      expect(result.metrics.startValue).toBeCloseTo(10000, -1);
      expect(result.metrics.endValue).toBeCloseTo(12000, -1);
    });

    it("should calculate negative growth (loss) correctly", () => {
      const snapshots = createLinearGrowthSnapshots(10, 10000, 8000, 30);
      const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
      const options: PerformanceCalculationOptions = {
        timeRange: "Month",
        includeDataPoints: true,
      };

      const result = strategy.calculate(input, options);

      expect(result.metrics.absoluteChange).toBeCloseTo(-2000, -1);
      expect(result.metrics.percentChange).toBeCloseTo(-20, 0);
    });

    it("should handle single snapshot", () => {
      const snapshots = [createSnapshot(15, 10000)];
      const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
      const options: PerformanceCalculationOptions = {
        timeRange: "Month",
        includeDataPoints: true,
      };

      const result = strategy.calculate(input, options);

      // History starts mid-range: no value at the range start, so no change
      // (never carried backward), and the series is held flat from it
      expect(result.metrics.startValue).toBeNull();
      expect(result.metrics.insufficientHistory).toBe(true);
      expect(result.metrics.firstPointTimestamp).toBe(snapshots[0].timestamp);
      expect(result.metrics.endValue).toBe(10000);
      expect(result.metrics.highValue).toBe(result.metrics.lowValue);
    });

    it("should filter by category when categoryFilter is provided", () => {
      const snapshots = [
        createSnapshot(30, 15000, {
          categoryBreakdown: [
            { category: "equities", value: 10000 },
            { category: "cash", value: 5000 },
          ],
        }),
        createSnapshot(0, 17000, {
          categoryBreakdown: [
            { category: "equities", value: 12000 },
            { category: "cash", value: 5000 },
          ],
        }),
      ];

      const input: DiscretePerformanceInput = {
        snapshots,
        metric: { kind: "category", category: "equities" },
      };
      const options: PerformanceCalculationOptions = {
        timeRange: "Month",
        includeDataPoints: true,
      };

      const result = strategy.calculate(input, options);

      // Should only consider equities: 10000 -> 12000 = 20% gain
      expect(result.metrics.absoluteChange).toBeCloseTo(2000, -1);
      expect(result.metrics.percentChange).toBeCloseTo(20, 0);
    });

    it("should calculate high and low values correctly", () => {
      const snapshots = [
        createSnapshot(30, 10000),
        createSnapshot(20, 12000), // high
        createSnapshot(10, 9000), // low
        createSnapshot(0, 11000),
      ];
      const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
      const options: PerformanceCalculationOptions = {
        timeRange: "Month",
        includeDataPoints: true,
      };

      const result = strategy.calculate(input, options);

      expect(result.metrics.highValue).toBeGreaterThanOrEqual(11000);
      expect(result.metrics.lowValue).toBeLessThanOrEqual(10000);
    });
  });

  describe("generateDataPoints", () => {
    it("should generate data points for the requested time range", () => {
      const snapshots = createLinearGrowthSnapshots(10, 10000, 12000, 30);
      const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
      const options: PerformanceCalculationOptions = {
        timeRange: "Month",
        includeDataPoints: true,
      };

      const dataPoints = strategy.generateDataPoints(input, options);

      expect(dataPoints.length).toBeGreaterThan(0);
      expect(dataPoints[0]).toHaveProperty("timestamp");
      expect(dataPoints[0]).toHaveProperty("value");
      expect(dataPoints[0]).toHaveProperty("source");
    });

    it("should include interpolated points when gaps exist", () => {
      const snapshots = [createSnapshot(30, 10000), createSnapshot(0, 12000)];
      const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
      const options: PerformanceCalculationOptions = {
        timeRange: "Month",
        includeDataPoints: true,
      };

      const dataPoints = strategy.generateDataPoints(input, options);

      const interpolatedPoints = dataPoints.filter(
        (p) => p.source === "interpolated",
      );
      expect(interpolatedPoints.length).toBeGreaterThan(0);
    });

    it("should mark snapshot-derived points with source=snapshot", () => {
      const snapshots = createLinearGrowthSnapshots(30, 10000, 11000, 30);
      const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
      const options: PerformanceCalculationOptions = {
        timeRange: "Month",
        includeDataPoints: true,
      };

      const dataPoints = strategy.generateDataPoints(input, options);

      const snapshotPoints = dataPoints.filter((p) => p.source === "snapshot");
      expect(snapshotPoints.length).toBeGreaterThan(0);
    });
  });

  describe("getDiscreteStrategy singleton", () => {
    it("should return the same instance on multiple calls", () => {
      const instance1 = getDiscreteStrategy();
      const instance2 = getDiscreteStrategy();

      expect(instance1).toBe(instance2);
    });
  });

  describe("calculateDiscretePerformance convenience function", () => {
    it("should work correctly", () => {
      const snapshots = createLinearGrowthSnapshots(10, 10000, 12000, 30);
      const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
      const options: PerformanceCalculationOptions = {
        timeRange: "Month",
        includeDataPoints: false,
      };

      const result = calculateDiscretePerformance(input, options);

      expect(result.metrics.percentChange).toBeCloseTo(20, 0);
    });
  });
});

// ═══════════════════════════════════════════════════════════════
// Edge Cases
// ═══════════════════════════════════════════════════════════════

describe("DiscretePerformanceStrategy - Edge Cases", () => {
  let strategy: DiscretePerformanceStrategy;

  beforeEach(() => {
    strategy = new DiscretePerformanceStrategy();
  });

  it("should handle snapshots outside the requested time range", () => {
    // Snapshots from 60-90 days ago, but requesting Month (30 days)
    const snapshots = [createSnapshot(90, 10000), createSnapshot(60, 11000)];
    const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
    const options: PerformanceCalculationOptions = {
      timeRange: "Month",
      includeDataPoints: true,
    };

    const result = strategy.calculate(input, options);

    // Should still provide metrics using carry-forward logic
    expect(result.metrics).toBeDefined();
  });

  it("should handle zero value snapshots", () => {
    const snapshots = [createSnapshot(30, 0), createSnapshot(0, 10000)];
    const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
    const options: PerformanceCalculationOptions = {
      timeRange: "Month",
      includeDataPoints: true,
    };

    const result = strategy.calculate(input, options);

    // A start of 0 has no percentage; the change in value is still known
    expect(result.metrics.startValue).toBe(0);
    expect(result.metrics.percentChange).toBeNull();
    expect(result.metrics.absoluteChange).toBe(10000);
  });

  it("should handle very short time ranges (Week)", () => {
    const snapshots = createLinearGrowthSnapshots(7, 10000, 10500, 7);
    const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
    const options: PerformanceCalculationOptions = {
      timeRange: "Week",
      includeDataPoints: true,
    };

    const result = strategy.calculate(input, options);

    expect(result.metrics.absoluteChange).toBeCloseTo(500, -1);
    expect(result.metrics.percentChange).toBeCloseTo(5, 0);
  });

  it("should handle long time ranges (Year)", () => {
    const snapshots = createLinearGrowthSnapshots(52, 10000, 15000, 365);
    const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
    const options: PerformanceCalculationOptions = {
      timeRange: "Year",
      includeDataPoints: true,
    };

    const result = strategy.calculate(input, options);

    expect(result.metrics.absoluteChange).toBeCloseTo(5000, -1);
    expect(result.metrics.percentChange).toBeCloseTo(50, 0);
  });

  it("should handle YTD time range correctly", () => {
    // Create snapshots that span the year start
    const now = new Date();
    const yearStart = new Date(now.getFullYear(), 0, 1);
    const daysSinceYearStart = Math.floor(
      (now.getTime() - yearStart.getTime()) / MS_PER_DAY,
    );

    // Only test if we're at least a few days into the year
    if (daysSinceYearStart > 7) {
      const snapshots = createLinearGrowthSnapshots(
        Math.min(daysSinceYearStart, 30),
        10000,
        11000,
        Math.min(daysSinceYearStart, 30),
      );
      const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
      const options: PerformanceCalculationOptions = {
        timeRange: "YTD",
        includeDataPoints: true,
      };

      const result = strategy.calculate(input, options);

      expect(result.metrics).toBeDefined();
      expect(result.metrics.timeRange).toBe("YTD");
    }
  });

  it("should handle snapshots with identical timestamps", () => {
    const timestamp = Date.now() - 15 * MS_PER_DAY;
    const snapshots: SnapshotData[] = [
      {
        timestamp,
        date: new Date(timestamp).toISOString().split("T")[0],
        totalAssets: 10000,
        totalLiabilities: 0,
        netWorth: 10000,
      },
      {
        timestamp, // Same timestamp!
        date: new Date(timestamp).toISOString().split("T")[0],
        totalAssets: 10500,
        totalLiabilities: 0,
        netWorth: 10500,
      },
    ];
    const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
    const options: PerformanceCalculationOptions = {
      timeRange: "Month",
      includeDataPoints: true,
    };

    // Should not throw
    const result = strategy.calculate(input, options);
    expect(result.metrics).toBeDefined();
  });

  it("should handle unordered snapshots", () => {
    // Snapshots not in chronological order
    const snapshots = [
      createSnapshot(10, 11000),
      createSnapshot(30, 10000),
      createSnapshot(0, 12000),
      createSnapshot(20, 10500),
    ];
    const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
    const options: PerformanceCalculationOptions = {
      timeRange: "Month",
      includeDataPoints: true,
    };

    const result = strategy.calculate(input, options);

    // Should correctly identify 10000 -> 12000 = 20% gain
    expect(result.metrics.absoluteChange).toBeCloseTo(2000, -1);
    expect(result.metrics.percentChange).toBeCloseTo(20, 0);
  });

  it("reports insufficient history when the only snapshot is from today", () => {
    // Simulate crypto scenario: only one snapshot with crypto value exists
    // No historical crypto data before Jan 1
    const now = Date.now();

    // Single snapshot from "today" - represents first and only crypto sync
    const snapshots: SnapshotData[] = [
      {
        timestamp: now,
        date: new Date(now).toISOString().split("T")[0],
        totalAssets: 5000,
        totalLiabilities: 0,
        netWorth: 5000,
        categoryBreakdown: [{ category: "crypto", value: 5000 }],
      },
    ];

    const input: DiscretePerformanceInput = {
      snapshots,
      metric: { kind: "category", category: "crypto" },
    };
    const options: PerformanceCalculationOptions = {
      timeRange: "YTD",
      includeDataPoints: true,
    };

    const result = strategy.calculate(input, options);

    // No value at 1 Jan: no change is reported (not a fake 0%)
    expect(result.metrics.insufficientHistory).toBe(true);
    expect(result.metrics.percentChange).toBeNull();
    expect(result.metrics.absoluteChange).toBeNull();
    expect(result.metrics.startValue).toBeNull();
    expect(result.metrics.endValue).toBe(5000);
  });

  it("starts from 0 when the category was empty at the range start", () => {
    // Scenario: Crypto was added in 2026, but snapshots from 2025 exist with 0 crypto value
    // This happens when user had other assets synced in 2025, but crypto was added later
    const now = Date.now();
    const dec2024 = new Date(2024, 11, 15).getTime(); // Dec 15, 2024

    // Create snapshots with categoryBreakdown - crypto had 0 value before
    const snapshots: SnapshotData[] = [
      {
        timestamp: dec2024,
        date: "2024-12-15",
        totalAssets: 10000, // Total portfolio had value
        totalLiabilities: 0,
        netWorth: 10000,
        categoryBreakdown: [
          { category: "equities", value: 10000 },
          { category: "crypto", value: 0 }, // Crypto was 0 back then
        ],
      },
      {
        timestamp: now,
        date: new Date(now).toISOString().split("T")[0],
        totalAssets: 10161.61,
        totalLiabilities: 0,
        netWorth: 10161.61,
        categoryBreakdown: [
          { category: "equities", value: 10000 },
          { category: "crypto", value: 161.61 }, // Crypto added now
        ],
      },
    ];

    // Filter by crypto category
    const input: DiscretePerformanceInput = {
      snapshots,
      metric: { kind: "category", category: "crypto" },
    };
    const options: PerformanceCalculationOptions = {
      timeRange: "YTD",
      includeDataPoints: true,
    };

    const result = strategy.calculate(input, options);

    // The category held 0 on 1 Jan: the change is the whole value and the
    // percentage is undefined (no flattening to 0%)
    expect(result.metrics.startValue).toBe(0);
    expect(result.metrics.absoluteChange).toBeCloseTo(161.61, 2);
    expect(result.metrics.percentChange).toBeNull();
    expect(result.metrics.endValue).toBeCloseTo(161.61, 2);
  });

  it("should show actual change when historical snapshot exists before range start", () => {
    // If there's a snapshot from last year, it provides a valid baseline
    const now = Date.now();
    const dec2024 = new Date(2024, 11, 15).getTime(); // Dec 15, 2024

    const snapshots: SnapshotData[] = [
      {
        timestamp: dec2024,
        date: "2024-12-15",
        totalAssets: 4000,
        totalLiabilities: 0,
        netWorth: 4000,
      },
      {
        timestamp: now,
        date: new Date(now).toISOString().split("T")[0],
        totalAssets: 5000,
        totalLiabilities: 0,
        netWorth: 5000,
      },
    ];

    const input: DiscretePerformanceInput = { snapshots, metric: TOTAL };
    const options: PerformanceCalculationOptions = {
      timeRange: "YTD",
      includeDataPoints: true,
    };

    const result = strategy.calculate(input, options);

    // With historical data before range start, we should see non-zero change
    // (the exact value depends on interpolation from Dec 15 to Jan 1)
    // The important thing is that it's NOT flattened to 0% like when there's no history
    expect(result.metrics.percentChange).not.toBe(0);
    expect(result.metrics.absoluteChange).not.toBe(0);
    // End value should be the current snapshot
    expect(result.metrics.endValue).toBe(5000);
  });
});

// ═══════════════════════════════════════════════════════════════
// Snapshots not aligned to the grid (perf-calc-02 / PF-01)
// ═══════════════════════════════════════════════════════════════

describe("DiscretePerformanceStrategy - snapshots off the grid", () => {
  const MS_PER_HOUR = 3_600_000;
  // A fixed "now" mid-day, with daily snapshots stamped at 06:00 UTC, the
  // way the cron writes them. No grid point (now - 30d + k days) lands on
  // a snapshot to the millisecond.
  const END = Date.parse("2026-11-11T15:37:12.345Z");
  const day0 = Date.parse("2026-10-01T06:00:00.000Z");

  function dailySnapshots(days: number): SnapshotData[] {
    return Array.from({ length: days }, (_, i) => {
      const timestamp = day0 + i * MS_PER_DAY;
      return {
        timestamp,
        date: new Date(timestamp).toISOString().split("T")[0],
        totalAssets: 1000 + i * 10,
        totalLiabilities: 0,
        netWorth: 1000 + i * 10,
        totalCostBasis: 800,
      };
    });
  }

  const options: PerformanceCalculationOptions = {
    timeRange: "Month",
    endTimestamp: END,
    includeDataPoints: true,
  };

  it("marks grid points with a snapshot within half an interval as 'snapshot'", () => {
    const snapshots = dailySnapshots(42); // through 2026-11-11 06:00
    const result = calculateDiscretePerformance({ snapshots, metric: TOTAL }, options);

    const snapshotPoints = result.dataPoints.filter(
      (p) => p.source === "snapshot",
    );
    expect(snapshotPoints.length).toBeGreaterThan(0);
    expect(snapshotPoints.length).toBe(result.dataPoints.length);
    expect(result.metrics.interpolatedPointCount).toBe(0);
    // The last point carries the latest real snapshot value.
    expect(result.metrics.endValue).toBe(1000 + 41 * 10);
  });

  it("interpolates grid points with no snapshot nearby", () => {
    // Only two snapshots 20 days apart: points in the middle are interpolated.
    const snapshots = [dailySnapshots(42)[10], dailySnapshots(42)[30]];
    const result = calculateDiscretePerformance({ snapshots, metric: TOTAL }, options);

    const snapshotPoints = result.dataPoints.filter(
      (p) => p.source === "snapshot",
    );
    expect(snapshotPoints.length).toBeLessThanOrEqual(2);
    expect(result.metrics.interpolatedPointCount).toBeGreaterThan(10);
  });

  it("reports the real snapshot timestamps, ascending, up to the range end", () => {
    const snapshots = dailySnapshots(42).reverse();
    const future = { ...snapshots[0], timestamp: END + MS_PER_HOUR };
    const result = calculateDiscretePerformance(
      { snapshots: [future, ...snapshots], metric: TOTAL },
      options,
    );

    expect(result.actualSnapshotTimestamps).toEqual(
      dailySnapshots(42).map((s) => s.timestamp),
    );
  });

  it("anchors the range start to endTimestamp", () => {
    const result = calculateDiscretePerformance(
      { snapshots: dailySnapshots(42), metric: TOTAL },
      options,
    );
    expect(result.metrics.startTimestamp).toBe(END - 30 * MS_PER_DAY);
    expect(result.metrics.endTimestamp).toBe(END);
  });

  it("reports no snapshot timestamps for empty input", () => {
    const result = calculateDiscretePerformance({ snapshots: [], metric: TOTAL }, options);
    expect(result.actualSnapshotTimestamps).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════
// No look-ahead when matching snapshots to the grid
// ═══════════════════════════════════════════════════════════════

describe("DiscretePerformanceStrategy - no look-ahead", () => {
  const END = Date.parse("2026-11-11T15:37:12.345Z");
  const options: PerformanceCalculationOptions = {
    timeRange: "Month",
    endTimestamp: END,
    includeDataPoints: true,
  };

  // Daily snapshots at 20:00 UTC: for a 15:37 grid point the next snapshot
  // (4.4h later) is nearer than the previous one (19.6h earlier).
  const first = Date.parse("2026-10-01T20:00:00.000Z");
  const snapshots: SnapshotData[] = Array.from({ length: 41 }, (_, i) => {
    const timestamp = first + i * MS_PER_DAY; // last: 2026-11-10 20:00
    return {
      timestamp,
      date: new Date(timestamp).toISOString().split("T")[0],
      totalAssets: 1000 + i * 10,
      totalLiabilities: 0,
      netWorth: 1000 + i * 10,
      totalCostBasis: 800,
    };
  });

  it("uses the latest snapshot at or before each grid point, not a nearer later one", () => {
    const result = calculateDiscretePerformance({ snapshots, metric: TOTAL }, options);
    const points = result.dataPoints;
    expect(points.every((p) => p.source === "snapshot")).toBe(true);

    const last = points[points.length - 1];
    const previous = points[points.length - 2];
    expect(last.timestamp).toBe(END);
    expect(last.value).toBe(1000 + 40 * 10); // 2026-11-10 20:00
    expect(previous.value).toBe(1000 + 39 * 10); // 2026-11-09 20:00, not 11-10
  });

  it("falls back to the following snapshot only where no earlier one exists", () => {
    // History starts 2h after the first grid point.
    const start = END - 30 * MS_PER_DAY;
    const later = [
      { ...snapshots[0], timestamp: start + 2 * 3_600_000, totalAssets: 500 },
      { ...snapshots[1], timestamp: start + 26 * 3_600_000, totalAssets: 600 },
    ];
    const result = calculateDiscretePerformance(
      { snapshots: later, metric: TOTAL },
      options,
    );
    expect(result.dataPoints[0].source).toBe("snapshot");
    expect(result.dataPoints[0].value).toBe(500);
    // The second grid point has an earlier snapshot (22h before): it uses it
    // rather than the one 2h later.
    expect(result.dataPoints[1].value).toBe(500);
  });
});

// ═══════════════════════════════════════════════════════════════
// Cost line from snapshots with a partial cost basis
// ═══════════════════════════════════════════════════════════════

describe("DiscretePerformanceStrategy - cost line", () => {
  const END = Date.parse("2026-11-11T15:37:12.345Z");
  const options: PerformanceCalculationOptions = {
    timeRange: "Month",
    endTimestamp: END,
    includeDataPoints: true,
  };
  const day0 = Date.parse("2026-10-01T06:00:00.000Z");

  // Commodities 6200, of which only 1200 carry a cost (1000); 300 cash
  function snapshots(withCoveredValue: boolean): SnapshotData[] {
    return Array.from({ length: 42 }, (_, i) => {
      const timestamp = day0 + i * MS_PER_DAY;
      return {
        timestamp,
        date: new Date(timestamp).toISOString().split("T")[0],
        totalAssets: 6_500,
        totalLiabilities: 0,
        netWorth: 6_500,
        totalCostBasis: 1_000,
        ...(withCoveredValue ? { totalCoveredValue: 1_200 } : {}),
        categoryBreakdown: [
          { category: "cash", value: 300 },
          {
            category: "commodities",
            value: 6_200,
            costBasis: 1_000,
            ...(withCoveredValue ? { coveredValue: 1_200 } : {}),
          },
        ],
      };
    });
  }

  it("never counts value without a cost basis as profit", () => {
    const category = calculateDiscretePerformance(
      { snapshots: snapshots(true), metric: { kind: "category", category: "commodities" } },
      options,
    );
    for (const p of category.dataPoints) {
      expect(p.value - p.costBasis!).toBe(200);
    }

    const total = calculateDiscretePerformance(
      { snapshots: snapshots(true), metric: TOTAL },
      options,
    );
    for (const p of total.dataPoints) {
      expect(p.value - p.costBasis!).toBe(200);
    }
  });

  it("keeps the stored cost basis for snapshots without coveredValue", () => {
    const category = calculateDiscretePerformance(
      { snapshots: snapshots(false), metric: { kind: "category", category: "commodities" } },
      options,
    );
    expect(category.dataPoints.every((p) => p.costBasis === 1_000)).toBe(true);
  });
});

describe("DiscretePerformanceStrategy - subcategory metric (ENG-348)", () => {
  const END = Date.parse("2026-11-11T15:37:12.345Z");
  const options: PerformanceCalculationOptions = {
    timeRange: "Month",
    endTimestamp: END,
    includeDataPoints: true,
    baseline: "firstPoint",
  };
  const STOCKS = { kind: "subcategory", category: "equities", subcategory: "stocks" } as const;
  const day = (i: number) => END - (10 - i) * MS_PER_DAY;

  /** Equities = stocks + ETFs; `subs` false writes a row from before ENG-348 */
  function row(
    i: number,
    stocks: { value: number; costBasis?: number; netFlow?: number } | null,
    etfs: number,
    subs = true,
  ): SnapshotData {
    const stocksValue = stocks?.value ?? 0;
    return {
      timestamp: day(i),
      date: new Date(day(i)).toISOString().split("T")[0],
      totalAssets: stocksValue + etfs,
      totalLiabilities: 0,
      netWorth: stocksValue + etfs,
      categoryBreakdown: [
        {
          category: "equities",
          value: stocksValue + etfs,
          ...(subs
            ? {
                subcategories: [
                  ...(stocks
                    ? [
                        {
                          subcategory: "stocks",
                          value: stocks.value,
                          ...(stocks.costBasis !== undefined
                            ? { costBasis: stocks.costBasis, coveredValue: stocks.value }
                            : {}),
                          ...(stocks.netFlow !== undefined ? { netFlow: stocks.netFlow } : {}),
                        },
                      ]
                    : []),
                  { subcategory: "etfs", value: etfs },
                ],
              }
            : {}),
        },
      ],
    };
  }

  it("measures the subcategory alone, net of its stored flows", () => {
    const result = calculateDiscretePerformance(
      {
        snapshots: [
          row(0, { value: 1_000, costBasis: 900 }, 5_000),
          // Bought 500 more and gained 100; the ETFs fell, which is not the stocks'
          row(5, { value: 1_600, costBasis: 1_400, netFlow: 500 }, 4_000),
        ],
        metric: STOCKS,
      },
      options,
    );
    expect(result.metrics.startValue).toBe(1_000);
    expect(result.metrics.endValue).toBe(1_600);
    expect(result.metrics.flowCoverage).toBe("complete");
    expect(result.metrics.profitLoss).toBe(100);
    // The cost line is the subcategory's
    expect(result.dataPoints.at(-1)!.costBasis).toBe(1_400);
  });

  it("returns the cumulative time-weighted return of each point (ENG-379)", () => {
    const result = calculateDiscretePerformance(
      {
        snapshots: [
          row(0, { value: 1_000, costBasis: 900 }, 5_000),
          row(3, { value: 1_100, costBasis: 900 }, 5_000),
          row(5, { value: 1_600, costBasis: 1_400, netFlow: 500 }, 4_000),
        ],
        metric: STOCKS,
      },
      options,
    );
    const series = result.returnSeries!;
    expect(series.map((r) => r.timestamp)).toEqual(result.dataPoints.map((p) => p.timestamp));
    expect(series[0].percent).toBe(0);
    expect(series.at(-1)!.percent).toBeCloseTo(result.metrics.timeWeightedPercent!, 10);
    // Without data points, no series
    expect(
      calculateDiscretePerformance(
        { snapshots: [row(0, { value: 1_000 }, 5_000)], metric: STOCKS },
        { ...options, includeDataPoints: false },
      ).returnSeries,
    ).toBeUndefined();
  });

  it("has no return series for a measure that is not flow-adjusted", () => {
    const result = calculateDiscretePerformance(
      { snapshots: [row(0, { value: 1_000 }, 5_000), row(5, { value: 1_100 }, 5_000)], metric: { kind: "netWorth" } },
      options,
    );
    expect(result.returnSeries).toBeUndefined();
  });

  it("starts the history with the first row that records subcategories", () => {
    const result = calculateDiscretePerformance(
      {
        snapshots: [
          row(0, { value: 1_000 }, 5_000, false),
          row(5, { value: 1_100 }, 5_000),
          row(8, { value: 1_200 }, 5_000),
        ],
        metric: STOCKS,
      },
      { ...options, baseline: "rangeStart" },
    );
    expect(result.metrics.firstPointTimestamp).toBe(day(5));
    expect(result.metrics.insufficientHistory).toBe(true);
  });

  it("skips an old row that lacks the category altogether, not reading it as empty", () => {
    const cashOnly: SnapshotData = {
      ...row(0, null, 0, false),
      categoryBreakdown: [{ category: "cash", value: 300 }],
    };
    const result = calculateDiscretePerformance(
      {
        snapshots: [cashOnly, row(2, { value: 1_000 }, 0, false), row(5, { value: 1_200 }, 0)],
        metric: STOCKS,
      },
      options,
    );
    expect(result.metrics.firstPointTimestamp).toBe(day(5));
    expect(result.dataPoints.every((p) => p.value === 1_200)).toBe(true);
  });

  it("reads a subcategory missing from a row as empty, and its appearance as money in", () => {
    const result = calculateDiscretePerformance(
      {
        snapshots: [row(0, null, 5_000), row(5, { value: 700 }, 5_000)],
        metric: STOCKS,
      },
      options,
    );
    expect(result.metrics.startValue).toBe(0);
    expect(result.metrics.endValue).toBe(700);
    // Appeared at 700: a purchase, not a gain
    expect(result.metrics.profitLoss).toBe(0);
  });
});
