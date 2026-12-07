"use client";

/**
 * The allocation of a set of positions (a subcategory page's Overview):
 * by position (the same symbol at two brokers is one slice) or by
 * provider. The positions come in the display currency; shares are
 * scale-invariant, so no conversion is needed.
 */

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { allocationColor } from "@/lib/config/categoryUI";
import type { AllocationDimension } from "@/lib/config/subcategoryPages";
import type { SubcategoryPosition } from "@/hooks/convex/subcategorySummary";
import { positionAllocations } from "@/../services/portfolio/categorySummary";
import { HoldingsAllocationChart } from "./HoldingsAllocationChart";

/** At most this many slices; the rest are grouped into "other" */
const MAX_SLICES = 8;

interface PositionsAllocationChartProps {
  positions: SubcategoryPosition[];
  by: AllocationDimension;
  isLoading?: boolean;
  className?: string;
}

export function PositionsAllocationChart({
  positions,
  by,
  isLoading = false,
  className,
}: PositionsAllocationChartProps) {
  const t = useTranslations("dashboard.allocationChart");
  const tPositions = useTranslations("dashboard.positions");

  const slices = useMemo(() => {
    const shares = positionAllocations(
      positions
        .filter((p) => p.valueInBaseCurrency > 0)
        .map((p) =>
          by === "provider"
            ? {
                key: p.provider,
                name: tPositions(`providers.${p.provider}`),
                value: p.valueInBaseCurrency,
              }
            : {
                // A manual asset has no symbol; its id keeps it apart
                key: p.symbol ? p.symbol.toUpperCase() : p.id,
                name: p.symbol || p.name,
                value: p.valueInBaseCurrency,
              },
        ),
      { maxSlices: MAX_SLICES },
    );
    // A symbol's full name in the tooltip: the first position's, like
    // the slice's (positionAllocations keeps the first name)
    const fullNames = new Map<string, string>();
    for (const p of positions) {
      const symbol = p.symbol.toUpperCase();
      if (!fullNames.has(symbol)) fullNames.set(symbol, p.name);
    }
    return shares.map((s, index) => ({
      key: s.key,
      name: s.other ? t("otherShort") : s.name,
      fullName: s.other
        ? t("other")
        : by === "position"
          ? (fullNames.get(s.key) ?? s.name)
          : s.name,
      percentage: s.percentage,
      color: allocationColor(index),
    }));
  }, [positions, by, t, tPositions]);

  return (
    <HoldingsAllocationChart
      title={by === "provider" ? t("byProvider") : t("byPosition")}
      emptyLabel={t("empty")}
      slices={slices}
      isLoading={isLoading}
      className={className}
    />
  );
}
