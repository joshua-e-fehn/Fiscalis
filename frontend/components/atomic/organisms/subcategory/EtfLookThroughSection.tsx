"use client";

/**
 * What the user's ETFs hold underneath (ENG-373), beneath the Costs tab of
 * a subcategory page whose config sets `lookThrough`: the combined top
 * underlying holdings, the sector look-through and the pairwise overlap
 * of the ETFs. The maths is services/portfolio/etfOverlap.ts; holdings
 * and sectors are Yahoo's (convex/securityMetadata.ts).
 *
 * Every holding figure is over each ETF's top 10 only, and is labelled so:
 * it is a lower bound, never the full exposure. Share classes of one
 * issuer (GOOGL / GOOG) are one holding (services/portfolio/issuers.ts).
 */

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { Layers, Grid3x3, PieChart } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/shadcn/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/shadcn/table";
import { Skeleton } from "@/components/ui/shadcn/skeleton";
import { cn } from "@/lib/utils";
import { formatCurrency, formatPercent } from "@/lib/utils/currency";
import type { PositionMetadata } from "@/hooks/convex/securityMetadata";
import { useSectorName } from "@/hooks/securityLabels";
import type { SubcategoryPosition } from "@/hooks/convex/subcategorySummary";
import type { InvestmentCurrency } from "@/lib/types/investments";
import {
  lookThroughHoldings,
  lookThroughSectors,
  overlapMatrix,
  type LookThroughFund,
} from "@/../services/portfolio/etfOverlap";

/** Underlying holdings listed */
const TOP_UNDERLYING = 15;
/** Sectors listed */
const TOP_SECTORS = 8;
/** An overlap this large is a full-strength heatmap cell */
const OVERLAP_SCALE = 0.3;
/**
 * The strongest cell's opacity. The colour is a chart token, defined for
 * both themes (app/globals.css); kept translucent over the card so the
 * foreground text stays readable in light and dark mode.
 */
const MAX_HEAT_ALPHA = 0.55;

/** A heatmap cell's background for an overlap 0..1. */
const heatColor = (overlap: number) =>
  `hsl(var(--chart-2) / ${(Math.min(1, overlap / OVERLAP_SCALE) * MAX_HEAT_ALPHA).toFixed(3)})`;

/** A weight as a percentage, always two decimals, so a column lines up (ENG-404) */
const share = (weight: number) => formatPercent(weight * 100, false, 2, 2);

interface EtfLookThroughSectionProps {
  positions: SubcategoryPosition[];
  metadata: Map<string, PositionMetadata>;
  currency: InvestmentCurrency;
  isLoading: boolean;
}

export function EtfLookThroughSection({
  positions,
  metadata,
  currency,
  isLoading,
}: EtfLookThroughSectionProps) {
  const t = useTranslations("assets.subcategoryPage.lookThrough");

  const funds = useMemo<LookThroughFund[]>(
    () =>
      positions
        .filter((p) => p.valueInBaseCurrency > 0)
        .map((p) => {
          const m = metadata.get(p._id);
          return {
            key: p._id,
            value: p.valueInBaseCurrency,
            holdings: m?.topHoldings ?? [],
            sectorWeights: m?.sectorWeights,
          };
        }),
    [positions, metadata],
  );
  const lookThrough = useMemo(() => lookThroughHoldings(funds), [funds]);
  const sectors = useMemo(() => lookThroughSectors(funds).slice(0, TOP_SECTORS), [funds]);
  const matrix = useMemo(() => overlapMatrix(funds), [funds]);
  const labelOf = useMemo(() => {
    const labels = new Map(positions.map((p) => [p._id, p.symbol || p.name]));
    return (key: string) => labels.get(key) ?? key;
  }, [positions]);

  const sectorName = useSectorName();

  if (isLoading) return <Skeleton className="h-64 w-full" />;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Layers className="h-5 w-5" />
            {t("holdings.title")}
          </CardTitle>
          <CardDescription>
            {t("holdings.description", {
              explained: share(lookThrough.explainedWeight),
            })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {lookThrough.holdings.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("empty")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("holdings.holding")}</TableHead>
                  <TableHead className="text-end">{t("holdings.exposure")}</TableHead>
                  <TableHead className="text-end">{t("holdings.value")}</TableHead>
                  <TableHead>{t("holdings.via")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lookThrough.holdings.slice(0, TOP_UNDERLYING).map((h) => (
                  <TableRow key={h.key}>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="font-medium">{h.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {h.symbols.join(" · ")}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="text-end font-mono text-sm">{share(h.weight)}</TableCell>
                    <TableCell className="text-end font-mono text-sm">
                      {formatCurrency(h.value, currency)}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {h.funds.map(labelOf).join(", ")}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p className="mt-3 text-xs text-muted-foreground">{t("caveat")}</p>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Grid3x3 className="h-5 w-5" />
              {t("overlap.title")}
            </CardTitle>
            <CardDescription>{t("overlap.description")}</CardDescription>
          </CardHeader>
          <CardContent>
            {matrix.keys.length < 2 ? (
              <p className="text-sm text-muted-foreground">{t("overlap.empty")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="text-xs">
                  <thead>
                    <tr>
                      <th className="p-1" />
                      {matrix.keys.map((key) => (
                        <th key={key} className="p-1 font-medium text-muted-foreground">
                          {labelOf(key)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {matrix.keys.map((row, i) => (
                      <tr key={row}>
                        <th className="p-1 text-start font-medium text-muted-foreground">
                          {labelOf(row)}
                        </th>
                        {matrix.cells[i].map((overlap, j) => (
                          <td
                            key={matrix.keys[j]}
                            className={cn(
                              "h-10 min-w-14 rounded p-1 text-center font-mono text-foreground",
                              i === j && "bg-muted text-muted-foreground",
                            )}
                            style={i === j ? undefined : { backgroundColor: heatColor(overlap) }}
                          >
                            {i === j ? "—" : share(overlap)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-3 text-xs text-muted-foreground">{t("caveat")}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <PieChart className="h-5 w-5" />
              {t("sectorsTitle")}
            </CardTitle>
            <CardDescription>{t("sectorsDescription")}</CardDescription>
          </CardHeader>
          <CardContent>
            {sectors.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("empty")}</p>
            ) : (
              <ul className="space-y-2">
                {sectors.map((s) => (
                  <li key={s.sector} className="space-y-1">
                    <div className="flex justify-between text-sm">
                      <span>{sectorName(s.sector)}</span>
                      <span className="font-mono">{share(s.weight)}</span>
                    </div>
                    <div className="h-2 rounded-full bg-secondary">
                      <div
                        className="h-2 rounded-full bg-primary"
                        style={{ width: `${Math.min(100, s.weight * 100)}%` }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
