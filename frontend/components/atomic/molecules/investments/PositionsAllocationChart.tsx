"use client";

/**
 * The allocation of a set of positions (a subcategory page's Overview):
 * by position (the same symbol at two brokers is one slice), by provider,
 * or (ENG-409) by a security's sector or country from its Yahoo metadata
 * (services/portfolio/sectorExposure.ts allocationGroup; a security Yahoo
 * says nothing about is its own "unknown" slice). With more than one
 * dimension the card offers a switch. The positions come in the display
 * currency; shares are scale-invariant, so no conversion is needed.
 * A short position (negative value, a written option) has no share of a
 * donut: it is left out, and a note under the donut names it (ENG-404).
 */

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { allocationColor } from "@/lib/config/categoryUI";
import type { AllocationDimension } from "@/lib/config/subcategoryPages";
import type { SubcategoryPosition } from "@/hooks/convex/subcategorySummary";
import { usePositionMetadata } from "@/hooks/convex/securityMetadata";
import { useCountryLabel, useSectorName } from "@/hooks/securityLabels";
import { positionAllocations } from "@/../services/portfolio/categorySummary";
import { allocationGroup } from "@/../services/portfolio/sectorExposure";
import { HoldingsAllocationChart } from "./HoldingsAllocationChart";

/** At most this many slices; the rest are grouped into "other" */
const MAX_SLICES = 8;

const TITLE_KEYS = {
  position: "byPosition",
  provider: "byProvider",
  sector: "bySector",
  country: "byCountry",
} as const satisfies Record<AllocationDimension, string>;

interface PositionsAllocationChartProps {
  positions: SubcategoryPosition[];
  /** The dimensions offered, the first shown first */
  by: readonly AllocationDimension[];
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
  const [dimension, setDimension] = useState<AllocationDimension>(by[0] ?? "position");
  const usesMetadata = dimension === "sector" || dimension === "country";
  const { byHoldingId, isLoading: metadataLoading } = usePositionMetadata();
  const sectorName = useSectorName();
  const countryLabel = useCountryLabel();

  const slices = useMemo(() => {
    const groupName = (key: string) =>
      dimension === "sector" ? sectorName(key) : countryLabel(key);
    const shares = positionAllocations(
      positions
        .filter((p) => p.valueInBaseCurrency > 0)
        .map((p) => {
          switch (dimension) {
            case "provider":
              return {
                key: p.provider,
                name: tPositions(`providers.${p.provider}`),
                value: p.valueInBaseCurrency,
              };
            case "sector":
            case "country": {
              const key = allocationGroup(dimension, byHoldingId.get(p._id));
              return { key, name: groupName(key), value: p.valueInBaseCurrency };
            }
            default:
              return {
                // A manual asset has no symbol; its id keeps it apart
                key: p.symbol ? p.symbol.toUpperCase() : p.id,
                name: p.symbol || p.name,
                value: p.valueInBaseCurrency,
              };
          }
        }),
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
        : dimension === "position"
          ? (fullNames.get(s.key) ?? s.name)
          : s.name,
      percentage: s.percentage,
      color: allocationColor(index),
    }));
  }, [positions, dimension, byHoldingId, t, tPositions, sectorName, countryLabel]);

  const shorts = useMemo(
    () =>
      positions
        .filter((p) => p.valueInBaseCurrency < 0)
        .map((p) => p.symbol || p.name),
    [positions],
  );

  return (
    <HoldingsAllocationChart
      title={t(TITLE_KEYS[dimension])}
      emptyLabel={t("empty")}
      slices={slices}
      isLoading={isLoading || (usesMetadata && metadataLoading)}
      className={className}
      note={
        shorts.length > 0
          ? t("excludedShorts", { count: shorts.length, names: shorts.join(", ") })
          : undefined
      }
      headerAction={
        by.length > 1 && (
          <div className="flex gap-1" role="group" aria-label={t("splitBy")}>
            {by.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDimension(d)}
                aria-pressed={dimension === d}
                className={cn(
                  "rounded px-2 py-1 text-xs transition-colors",
                  dimension === d
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-muted",
                )}
              >
                {t(`dimensions.${d}`)}
              </button>
            ))}
          </div>
        )
      }
    />
  );
}
