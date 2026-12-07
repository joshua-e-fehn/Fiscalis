"use client";

/**
 * Crypto Allocation Chart
 *
 * A donut chart showing portfolio allocation by cryptocurrency position.
 * Shows top holdings (BTC, ETH, SOL, etc.) rather than by category/exchange.
 */

import { useTranslations } from "next-intl";
import {
  OTHER_ALLOCATION_SYMBOL,
  useCryptoPositionAllocations,
} from "@/hooks/convex/crypto";
import { HoldingsAllocationChart } from "@/components/atomic/molecules/investments/HoldingsAllocationChart";

interface CryptoAllocationChartProps {
  maxPositions?: number;
  className?: string;
}

export function CryptoAllocationChart({
  maxPositions = 8,
  className,
}: CryptoAllocationChartProps) {
  const t = useTranslations("assets.crypto.allocation");
  const { allocations, totalValue, isLoading } =
    useCryptoPositionAllocations(maxPositions);

  // The grouped small slices carry a sentinel symbol and no name
  const slices =
    totalValue === 0
      ? []
      : allocations.map((a) => {
          const isOther = a.symbol === OTHER_ALLOCATION_SYMBOL;
          return {
            key: a.symbol,
            name: isOther ? t("otherShort") : a.symbol,
            fullName: isOther ? t("other") : a.name,
            percentage: a.percentage,
            color: a.color,
          };
        });

  return (
    <HoldingsAllocationChart
      title={t("title")}
      emptyLabel={t("empty")}
      slices={slices}
      isLoading={isLoading}
      className={className}
    />
  );
}
