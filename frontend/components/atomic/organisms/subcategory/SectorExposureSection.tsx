"use client";

/**
 * Sector exposure across stocks and ETFs (ENG-409), beneath the analysis
 * tab of a subcategory page whose config sets `sectorExposure` (stocks):
 * each sector's value held directly through the page's stocks (their
 * Yahoo sector) plus through the user's ETFs (the ETFs' sector weights,
 * the same look-through as EtfLookThroughSection), as one bar each. The
 * maths is services/portfolio/sectorExposure.ts; amounts are in the
 * display currency, like the page's.
 */

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { Layers } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/shadcn/card";
import { Skeleton } from "@/components/ui/shadcn/skeleton";
import { formatCurrency, formatPercent } from "@/lib/utils/currency";
import { usePositionMetadata } from "@/hooks/convex/securityMetadata";
import { useUnifiedPositions } from "@/hooks/convex/providers";
import { useSectorName } from "@/hooks/securityLabels";
import type { SubcategoryPosition } from "@/hooks/convex/subcategorySummary";
import type { InvestmentCurrency } from "@/lib/types/investments";
import { combinedSectorExposure } from "@/../services/portfolio/sectorExposure";

/** The ETFs whose sector look-through is added (lib/types/classification.ts). */
const FUND_CATEGORY = "equities";
const FUND_SUBCATEGORY = "etfs";

const share = (weight: number) => formatPercent(weight * 100, false, 1, 1);

interface SectorExposureSectionProps {
  /** The page's own positions (stocks), held directly */
  positions: SubcategoryPosition[];
  currency: InvestmentCurrency;
  isLoading: boolean;
}

export function SectorExposureSection({
  positions,
  currency,
  isLoading,
}: SectorExposureSectionProps) {
  const t = useTranslations("assets.subcategoryPage.sectorExposure");
  const sectorName = useSectorName();
  const { byHoldingId, isLoading: metadataLoading } = usePositionMetadata();
  const { positions: all, isLoading: allLoading } = useUnifiedPositions();

  const exposure = useMemo(() => {
    const funds = all
      .filter((p) => p.category === FUND_CATEGORY && p.subcategory === FUND_SUBCATEGORY)
      .map((p) => ({
        key: p._id,
        value: p.valueInBaseCurrency,
        holdings: [],
        sectorWeights: byHoldingId.get(p._id)?.sectorWeights,
      }));
    return combinedSectorExposure({
      stocks: positions.map((p) => ({
        value: p.valueInBaseCurrency,
        sector: byHoldingId.get(p._id)?.sector,
      })),
      funds,
    });
  }, [all, positions, byHoldingId]);

  const loading = isLoading || metadataLoading || allLoading;
  const largest = exposure.sectors[0]?.value ?? 0;
  const unclassified = exposure.unclassified.direct + exposure.unclassified.viaFunds;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Layers className="h-5 w-5" />
          {t("title")}
        </CardTitle>
        <CardDescription>
          {exposure.hasFundSectors ? t("description") : t("descriptionStocksOnly")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {loading ? (
          <Skeleton className="h-40 w-full" />
        ) : exposure.sectors.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-primary" />
                {t("direct")}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-primary/40" />
                {t("viaFunds")}
              </span>
            </div>
            <ul className="space-y-3">
              {exposure.sectors.map((s) => (
                <li key={s.sector} className="space-y-1">
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="truncate font-medium">{sectorName(s.sector)}</span>
                    <div className="flex shrink-0 items-baseline gap-3">
                      <span className="text-muted-foreground">
                        {formatCurrency(s.value, currency)}
                      </span>
                      <span className="w-14 text-end font-mono">{share(s.weight)}</span>
                    </div>
                  </div>
                  <div
                    className="flex h-2 overflow-hidden rounded-full bg-muted"
                    title={t("split", {
                      direct: formatCurrency(s.direct, currency),
                      viaFunds: formatCurrency(s.viaFunds, currency),
                    })}
                  >
                    <div
                      className="h-full bg-primary"
                      style={{ width: `${largest > 0 ? (s.direct / largest) * 100 : 0}%` }}
                    />
                    <div
                      className="h-full bg-primary/40"
                      style={{ width: `${largest > 0 ? (s.viaFunds / largest) * 100 : 0}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
            {unclassified > 0 && (
              <p className="text-xs text-muted-foreground">
                {t("unclassified", {
                  value: formatCurrency(unclassified, currency),
                  share: share(exposure.totalValue > 0 ? unclassified / exposure.totalValue : 0),
                })}
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
