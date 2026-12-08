/**
 * Sector and country exposure of an equities book (ENG-409). Stocks carry
 * Yahoo's sector and country (convex/securityMetadata.ts, assetProfile);
 * ETFs carry sector weights (topHoldings.sectorWeightings). The two spell
 * sectors differently ("Financial Services" vs "financial_services",
 * "Real Estate" vs "realestate"), so both are mapped onto the ETF keys
 * (SECTOR_KEYS) before they are combined.
 *
 * - allocationGroup: the slice a stock falls in when the allocation chart
 *   splits by sector or country; "unknown" when Yahoo says nothing.
 * - combinedSectorExposure: each sector's value held directly (stocks)
 *   plus through ETFs (ETF value × its sector weight), over the value of
 *   both. What cannot be placed (a stock without a sector, an ETF without
 *   sector weights, the part of an ETF its weights do not cover, e.g.
 *   cash) is reported as unclassified, never spread over the sectors.
 *
 * Values may be in any one currency. Framework-free: imported by the app
 * and vitest.
 */

import type { LookThroughFund } from "./etfOverlap";

/** Yahoo's sector keys, as ETF sector weights name them. */
export const SECTOR_KEYS = [
  "realestate",
  "consumer_cyclical",
  "basic_materials",
  "consumer_defensive",
  "technology",
  "communication_services",
  "financial_services",
  "utilities",
  "industrials",
  "energy",
  "healthcare",
] as const;
export type SectorKey = (typeof SECTOR_KEYS)[number];

export const isSectorKey = (key: string): key is SectorKey =>
  (SECTOR_KEYS as readonly string[]).includes(key);

/** Stock sector names Yahoo writes another way than the ETF keys. */
const SECTOR_SYNONYMS: Record<string, SectorKey> = {
  real_estate: "realestate",
  financial: "financial_services",
  financials: "financial_services",
  health_care: "healthcare",
  materials: "basic_materials",
  communication: "communication_services",
  telecommunication_services: "communication_services",
  consumer_discretionary: "consumer_cyclical",
  consumer_staples: "consumer_defensive",
  information_technology: "technology",
};

/**
 * A sector as an ETF key: "Financial Services" → "financial_services",
 * "Real Estate" → "realestate". An unrecognised sector keeps its snake
 * case form; null for none.
 */
export function sectorKey(sector: string | null | undefined): string | null {
  const key = sector
    ?.trim()
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_and_/g, "_");
  if (!key) return null;
  return SECTOR_SYNONYMS[key] ?? key;
}

/** What the allocation chart splits a security book by, besides position and provider. */
export type SecurityGroupDimension = "sector" | "country";

/** The slice key of a security that Yahoo says nothing about. */
export const UNKNOWN_GROUP = "unknown";

/** The sector (ETF key) or country (Yahoo's English name) of a security. */
export function allocationGroup(
  by: SecurityGroupDimension,
  metadata: { sector?: string | null; country?: string | null } | undefined,
): string {
  if (by === "sector") return sectorKey(metadata?.sector) ?? UNKNOWN_GROUP;
  return metadata?.country?.trim() || UNKNOWN_GROUP;
}

/** A stock held directly, with its sector. */
export interface DirectHolding {
  value: number;
  sector: string | null | undefined;
}

export interface SectorExposure {
  /** ETF sector key (sectorKey) */
  sector: string;
  /** Held through stocks */
  direct: number;
  /** Held through ETFs (ETF value × sector weight) */
  viaFunds: number;
  /** direct + viaFunds */
  value: number;
  /** value / the combined total, 0..1 */
  weight: number;
}

export interface CombinedSectorExposure {
  /** Positive value of the stocks and the ETFs together */
  totalValue: number;
  /** Largest first */
  sectors: SectorExposure[];
  /** Value no sector could be named for */
  unclassified: { direct: number; viaFunds: number };
  /** Whether any ETF reported sector weights */
  hasFundSectors: boolean;
}

/**
 * Stocks' sectors and ETFs' sector look-through combined into one
 * exposure per sector, by value.
 */
export function combinedSectorExposure(input: {
  stocks: readonly DirectHolding[];
  funds: readonly LookThroughFund[];
}): CombinedSectorExposure {
  const bySector = new Map<string, { direct: number; viaFunds: number }>();
  const add = (sector: string, direct: number, viaFunds: number) => {
    const seen = bySector.get(sector) ?? { direct: 0, viaFunds: 0 };
    seen.direct += direct;
    seen.viaFunds += viaFunds;
    bySector.set(sector, seen);
  };
  const unclassified = { direct: 0, viaFunds: 0 };
  let totalValue = 0;
  let hasFundSectors = false;

  for (const stock of input.stocks) {
    if (!(Number.isFinite(stock.value) && stock.value > 0)) continue;
    totalValue += stock.value;
    const sector = sectorKey(stock.sector);
    if (sector) add(sector, stock.value, 0);
    else unclassified.direct += stock.value;
  }
  for (const fund of input.funds) {
    if (!(Number.isFinite(fund.value) && fund.value > 0)) continue;
    totalValue += fund.value;
    let placed = 0;
    for (const [sector, share] of Object.entries(fund.sectorWeights ?? {})) {
      if (!(share > 0)) continue;
      // Weights above 1 in total are a misread: never place more than the fund
      const part = Math.min(share * fund.value, fund.value - placed);
      if (part <= 0) break;
      add(sectorKey(sector) ?? sector, 0, part);
      placed += part;
      hasFundSectors = true;
    }
    unclassified.viaFunds += fund.value - placed;
  }

  const sectors = [...bySector.entries()]
    .map(([sector, { direct, viaFunds }]) => ({
      sector,
      direct,
      viaFunds,
      value: direct + viaFunds,
      weight: totalValue > 0 ? (direct + viaFunds) / totalValue : 0,
    }))
    .sort((a, b) => b.value - a.value || a.sector.localeCompare(b.sector));
  return { totalValue, sectors, unclassified, hasFundSectors };
}
