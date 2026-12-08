"use client";

/**
 * Crypto Hooks
 *
 * Crypto is an asset class aggregated across all providers (brokers + Bitpanda)
 * via the unified `categories.getCrypto` / `categories.getCryptoTransactions`
 * queries.
 *
 * The server values positions in EUR; these hooks return them in the
 * display currency at the latest rate (`currency`). A position's native
 * amounts (marketValue, prices) and transactions stay in their own currency.
 */

import { useMemo } from "react";
import { createElement } from "react";
import {
  ACTIVITY_PAGE_SIZE,
  useCategoryPositionsQuery,
  useCryptoTransactionsQuery,
} from "./workspace";
import type { CategoryPosition } from "@/convex/categories";
import {
  CategorySummary,
  InvestmentCurrency,
  SubcategoryData,
} from "@/lib/types/investments";
import {
  cryptoSubcategoryUI,
  cryptoDisplayGroups,
  makeSubcategoryBase,
} from "@/lib/config/categoryUI";
import {
  positionAllocations,
  positionToHolding,
  positionValue,
  summarizeHoldings,
} from "@/../services/portfolio/categorySummary";
import {
  categorySummaryInCurrency,
  fromEur,
  scaleMoney,
} from "@/../services/finance/displayCurrency";
import { useDisplayCurrency } from "./displayCurrency";
import { allocationColor } from "@/lib/config/categoryUI";
import {
  summaryProfitLoss,
  toCategorySummary,
  toTopHoldingRows,
} from "./categorySummary";

// ═══════════════════════════════════════════════════════════════
// SHARED HELPERS
// ═══════════════════════════════════════════════════════════════

type CryptoBucket = "btc-eth" | "altcoins" | "stablecoins" | "defi";

/** Map a position's investment subcategory to the crypto display bucket. */
function displayBucket(subcategory?: string): CryptoBucket {
  switch (subcategory) {
    case "bitcoin":
    case "ethereum":
      return "btc-eth";
    case "stablecoins":
      return "stablecoins";
    case "defi":
      return "defi";
    default:
      return "altcoins";
  }
}

// ═══════════════════════════════════════════════════════════════
// DATA HOOKS
// ═══════════════════════════════════════════════════════════════

/** Raw unified crypto data (positions + summary, EUR) for the current user. */
export function useCryptoData() {
  return useCategoryPositionsQuery("crypto");
}

/**
 * EUR fields of a crypto position. A broker position may have all three; a
 * Bitpanda holding has valueInBaseCurrency and, when its trades give one,
 * costBasisInBaseCurrency (convex/lib/netWorth.ts). Absent fields stay absent.
 */
const BASE_FIELDS = [
  "valueInBaseCurrency",
  "costBasisInBaseCurrency",
  "unrealizedPLInBaseCurrency",
] as const;

/** A crypto position with its value in the display currency. */
export type DisplayCryptoPosition = CategoryPosition & {
  /** The stored EUR value (positionValue) in `currency` */
  displayValue: number;
  currency: InvestmentCurrency;
};

/**
 * All crypto positions across providers, their base-currency fields
 * (valueInBaseCurrency, costBasisInBaseCurrency, …) and displayValue in
 * the display currency, each converted once from the stored EUR value;
 * undefined while loading.
 */
export function useCryptoPositions(): DisplayCryptoPosition[] | undefined {
  const positions = useCryptoData()?.positions;
  const display = useDisplayCurrency();
  const { unitsPerEur, currency } = display;
  return useMemo(() => {
    if (positions === undefined || display.isLoading) return undefined;
    return positions.map(
      (p): DisplayCryptoPosition => ({
        ...(unitsPerEur === 1 ? p : scaleMoney(p, BASE_FIELDS, unitsPerEur)),
        // From the stored (EUR) position, not the scaled copy
        displayValue: fromEur(positionValue(p), unitsPerEur),
        currency,
      }),
    );
  }, [positions, display.isLoading, unitsPerEur, currency]);
}

/**
 * A Bitpanda position whose price did not come from the latest sync: stale
 * (an earlier sync's price, as of `asOf`) or missing (never priced, so it
 * has no value). Null for a live price and for broker positions.
 */
export function positionPriceIssue(
  position: CategoryPosition,
): { status: "stale"; asOf?: number } | { status: "missing" } | null {
  if (position.provider !== "bitpanda") return null;
  if (position.priceStatus === "stale") {
    return { status: "stale", asOf: position.priceAsOf };
  }
  if (position.priceStatus === "missing") return { status: "missing" };
  return null;
}

/** Whether the user holds any crypto. */
export function useHasCryptoHoldings(): boolean {
  const data = useCryptoData();
  return (data?.positions?.length ?? 0) > 0;
}

/**
 * Unified crypto transactions across providers, newest first, a page at a
 * time: `loadMore` reads the next ACTIVITY_PAGE_SIZE (absent once all
 * are loaded).
 */
export function useCryptoTransactions() {
  const result = useCryptoTransactionsQuery();
  const { loadMore, status } = result;
  return {
    transactions: result.results,
    isLoading: status === "LoadingFirstPage",
    isLoadingMore: status === "LoadingMore",
    loadMore: status === "CanLoadMore" ? () => loadMore(ACTIVITY_PAGE_SIZE) : undefined,
  };
}

// ═══════════════════════════════════════════════════════════════
// CATEGORY SUMMARY (for the crypto dashboard)
// ═══════════════════════════════════════════════════════════════

const btcEthGroup = cryptoDisplayGroups[0]; // merged BTC + ETH card

/** Display buckets in card order, with their (empty) card. */
const BUCKETS: { id: CryptoBucket; base: SubcategoryData }[] = [
  {
    id: "btc-eth",
    base: {
      ...makeSubcategoryBase("btc-eth", cryptoSubcategoryUI.bitcoin),
      label: btcEthGroup.label,
      href: btcEthGroup.href,
      icon: createElement(btcEthGroup.icon, { className: "h-4 w-4" }),
      color: btcEthGroup.color,
    },
  },
  {
    id: "altcoins",
    base: makeSubcategoryBase("altcoins", cryptoSubcategoryUI.altcoins),
  },
  {
    id: "stablecoins",
    base: makeSubcategoryBase("stablecoins", cryptoSubcategoryUI.stablecoins),
  },
  { id: "defi", base: makeSubcategoryBase("defi", cryptoSubcategoryUI.defi) },
];

/**
 * Crypto category summary aggregated across providers, grouped into the
 * display buckets BTC & ETH / Altcoins / Stablecoins / DeFi. Cost basis and
 * P/L cover only positions that report a cost basis (broker crypto).
 */
export function useCryptoSummary(): {
  summary: CategorySummary | null;
  currency: InvestmentCurrency;
  isLoading: boolean;
} {
  const data = useCryptoData();
  const display = useDisplayCurrency();
  const { unitsPerEur } = display;

  const summary = useMemo<CategorySummary | null>(() => {
    // No figures until the rate is known
    if (data == null || display.isLoading) return null;
    const { positions, manualHoldings, summary: total } = data;
    // Provider positions and manual assets (DeFi) side by side
    const holdings = [
      ...positions.map((p) => {
        const h = positionToHolding(p);
        return { ...h, name: p.name || h.name };
      }),
      ...manualHoldings,
    ];

    const subcategories = BUCKETS.map(({ id, base }): SubcategoryData => {
      const inBucket = holdings.filter(
        (h) => displayBucket(h.subcategory) === id,
      );
      const bucket = summarizeHoldings(inBucket);
      return {
        ...base,
        totalValue: bucket.value,
        ...summaryProfitLoss(bucket),
        topHoldings: toTopHoldingRows(inBucket, id, bucket.value, 5),
        holdingsCount: bucket.count,
        implemented: true,
      };
    });

    return categorySummaryInCurrency(
      toCategorySummary(total, subcategories),
      unitsPerEur,
    );
  }, [data, display.isLoading, unitsPerEur]);

  return {
    summary,
    currency: display.currency,
    isLoading: data === undefined || display.isLoading,
  };
}

// ═══════════════════════════════════════════════════════════════
// POSITION ALLOCATION (for the allocation chart)
// ═══════════════════════════════════════════════════════════════


/**
 * Symbol of the slice that groups the positions under 2%; its name is
 * empty, the chart writes it in the user's language.
 */
export const OTHER_ALLOCATION_SYMBOL = "OTHER";

export interface PositionAllocation {
  symbol: string;
  name: string;
  value: number;
  percentage: number;
  color: string;
}

/**
 * Crypto positions aggregated by symbol for allocation charts, values in
 * the display currency (`currency`).
 */
export function useCryptoPositionAllocations(maxPositions: number = 8): {
  allocations: PositionAllocation[];
  totalValue: number;
  currency: InvestmentCurrency;
  isLoading: boolean;
} {
  const data = useCryptoData();
  const display = useDisplayCurrency();
  const { unitsPerEur } = display;

  const result = useMemo(() => {
    // No figures until the rate is known
    const positions = display.isLoading ? [] : (data?.positions ?? []);
    if (positions.length === 0) {
      return { allocations: [] as PositionAllocation[], totalValue: 0 };
    }

    const shares = positionAllocations(
      positions.map((p) => {
        const symbol = p.symbol.toUpperCase();
        return { key: symbol, name: p.name || symbol, value: positionValue(p) };
      }),
      { maxSlices: maxPositions },
    );
    const total = shares.reduce((sum, s) => sum + s.value, 0);

    // Shares are scale-invariant: computed on EUR, amounts converted
    const allocations: PositionAllocation[] = shares.map((s, index) => ({
      symbol: s.other ? OTHER_ALLOCATION_SYMBOL : s.key,
      name: s.name,
      value: fromEur(s.value, unitsPerEur),
      percentage: s.percentage,
      color: allocationColor(index),
    }));

    return { allocations, totalValue: fromEur(total, unitsPerEur) };
  }, [data, display.isLoading, maxPositions, unitsPerEur]);

  return {
    allocations: result.allocations,
    totalValue: result.totalValue,
    currency: display.currency,
    isLoading: data === undefined || display.isLoading,
  };
}
