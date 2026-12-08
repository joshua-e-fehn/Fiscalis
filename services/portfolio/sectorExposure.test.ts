import { describe, expect, it } from "vitest";
import fixtures from "../pricing/fixtures/yahooQuoteSummary.json";
import { parseFundMetadata } from "../pricing/yahooFundMetadata";
import {
  SECTOR_KEYS,
  UNKNOWN_GROUP,
  allocationGroup,
  combinedSectorExposure,
  isSectorKey,
  sectorKey,
} from "./sectorExposure";

describe("sectorKey", () => {
  it("maps Yahoo's stock sectors onto the ETF keys", () => {
    expect(sectorKey("Technology")).toBe("technology");
    expect(sectorKey("Financial Services")).toBe("financial_services");
    expect(sectorKey("Real Estate")).toBe("realestate");
    expect(sectorKey("Consumer Cyclical")).toBe("consumer_cyclical");
    expect(sectorKey("Communication Services")).toBe("communication_services");
    expect(sectorKey("Basic Materials")).toBe("basic_materials");
    expect(sectorKey("Health Care")).toBe("healthcare");
  });

  it("keeps the ETF keys as they are", () => {
    for (const key of SECTOR_KEYS) expect(sectorKey(key)).toBe(key);
  });

  it("is null for none and keeps an unknown sector readable", () => {
    expect(sectorKey(null)).toBeNull();
    expect(sectorKey("  ")).toBeNull();
    expect(sectorKey("Space & Defence")).toBe("space_defence");
    expect(isSectorKey("space_defence")).toBe(false);
  });

  it("reads the recorded AAPL sector as a known key", () => {
    const aapl = parseFundMetadata(fixtures.AAPL)!;
    expect(isSectorKey(sectorKey(aapl.sector)!)).toBe(true);
  });
});

describe("allocationGroup", () => {
  it("groups by sector key or country, unknown when Yahoo says nothing", () => {
    const m = { sector: "Technology", country: "United States" };
    expect(allocationGroup("sector", m)).toBe("technology");
    expect(allocationGroup("country", m)).toBe("United States");
    expect(allocationGroup("sector", undefined)).toBe(UNKNOWN_GROUP);
    expect(allocationGroup("country", { country: " " })).toBe(UNKNOWN_GROUP);
  });
});

describe("combinedSectorExposure", () => {
  it("adds stocks' sectors to the ETFs' sector look-through", () => {
    const result = combinedSectorExposure({
      stocks: [
        { value: 1_000, sector: "Technology" },
        { value: 500, sector: "Financial Services" },
        { value: 250, sector: null },
        { value: -100, sector: "Energy" },
      ],
      funds: [
        { key: "A", value: 2_000, holdings: [], sectorWeights: { technology: 0.5, financial_services: 0.4 } },
        { key: "B", value: 250, holdings: [] },
      ],
    });
    expect(result.totalValue).toBe(4_000);
    expect(result.hasFundSectors).toBe(true);
    expect(result.sectors).toEqual([
      { sector: "technology", direct: 1_000, viaFunds: 1_000, value: 2_000, weight: 0.5 },
      { sector: "financial_services", direct: 500, viaFunds: 800, value: 1_300, weight: 0.325 },
    ]);
    // A: 10% unweighted (cash), B: no sectors at all
    expect(result.unclassified).toEqual({ direct: 250, viaFunds: 200 + 250 });
  });

  it("never places more than an ETF is worth", () => {
    const result = combinedSectorExposure({
      stocks: [],
      funds: [{ key: "A", value: 100, holdings: [], sectorWeights: { technology: 0.8, energy: 0.6 } }],
    });
    expect(result.sectors.reduce((s, x) => s + x.value, 0)).toBeCloseTo(100);
    expect(result.unclassified.viaFunds).toBeCloseTo(0);
  });

  it("is empty without value", () => {
    expect(combinedSectorExposure({ stocks: [], funds: [] })).toEqual({
      totalValue: 0,
      sectors: [],
      unclassified: { direct: 0, viaFunds: 0 },
      hasFundSectors: false,
    });
  });
});
