"use client";

/**
 * CapitalAccountChart
 *
 * A private-equity capital account over time
 * (services/portfolio/privateEquity.ts jCurveSeries), two views of one
 * series:
 * - J-curve: the cumulative net cash flow (distributions − calls), which
 *   dips below zero while capital is called and climbs back as it is
 *   distributed, with the net value (net cash flow + NAV) beside it;
 * - Valuations: the NAV at each valuation against the capital paid in.
 *
 * Styled like CategoryPerformanceChart (recharts, the same axes, tooltip
 * and legend). Amounts are in the caller's (display) currency.
 */

import { useMemo, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { LineChart } from "lucide-react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/shadcn/card";
import { cn } from "@/lib/utils";
import { formatCurrency } from "@/lib/utils/currency";
import type { InvestmentCurrency } from "@/lib/types/investments";
import type { JCurvePoint } from "@/../services/portfolio/privateEquity";

type ChartView = "jCurve" | "valuations";

type SeriesKey = "netCashFlow" | "netValue" | "nav" | "paidIn";

/** The series each view draws, the first as an area */
const SERIES: Record<
  ChartView,
  readonly { key: SeriesKey; color: string; area?: boolean; dashed?: boolean }[]
> = {
  jCurve: [
    { key: "netCashFlow", color: "hsl(var(--chart-1))", area: true },
    { key: "netValue", color: "hsl(var(--profit))" },
  ],
  valuations: [
    { key: "nav", color: "hsl(var(--profit))", area: true },
    { key: "paidIn", color: "hsl(var(--muted-foreground))", dashed: true },
  ],
};

interface CapitalAccountChartProps {
  series: JCurvePoint[];
  currency: InvestmentCurrency;
  isLoading?: boolean;
  className?: string;
}

/** A YYYY-MM-DD day as a Date at UTC midnight, for the dateOnly format. */
function dayDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

export function CapitalAccountChart({
  series,
  currency,
  isLoading = false,
  className,
}: CapitalAccountChartProps) {
  const t = useTranslations("assets.subcategoryPage.capital.chart");
  const format = useFormatter();
  const [view, setView] = useState<ChartView>("jCurve");

  const data = useMemo(
    () =>
      series.map((p) => ({
        ...p,
        label: format.dateTime(dayDate(p.date), {
          month: "short",
          year: "2-digit",
          timeZone: "UTC",
        }),
      })),
    [series, format],
  );

  const header = (
    <CardHeader className="pb-2">
      <div className="flex items-center justify-between gap-2">
        <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          <LineChart className="h-4 w-4" />
          {t("title")}
        </CardTitle>
        <div className="flex gap-1 bg-muted rounded-md p-0.5">
          {(["jCurve", "valuations"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setView(mode)}
              className={cn(
                "px-2 py-1 text-xs rounded transition-colors",
                view === mode
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t(`views.${mode}`)}
            </button>
          ))}
        </div>
      </div>
    </CardHeader>
  );

  if (isLoading) {
    return (
      <Card className={cn("h-full", className)}>
        {header}
        <CardContent>
          <div className="h-56 bg-muted animate-pulse rounded" />
        </CardContent>
      </Card>
    );
  }

  if (data.length === 0) {
    return (
      <Card className={cn("h-full", className)}>
        {header}
        <CardContent className="flex h-56 items-center justify-center">
          <p className="text-sm text-muted-foreground text-center">{t("empty")}</p>
        </CardContent>
      </Card>
    );
  }

  const lines = SERIES[view];
  const whole = (value: number) => formatCurrency(value, currency, { fractionDigits: 0 });

  return (
    <Card className={cn("h-full", className)}>
      {header}
      <CardContent>
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 5, right: 5, left: 5, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.5} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                tickLine={false}
                axisLine={false}
                tickFormatter={whole}
                width={70}
              />
              <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" strokeOpacity={0.6} />
              <Tooltip
                content={({ active, payload }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const point = payload[0]?.payload as JCurvePoint | undefined;
                  return (
                    <div className="rounded-md border bg-card px-3 py-2 text-xs">
                      <p className="mb-1 font-medium">
                        {point ? format.dateTime(dayDate(point.date), "dateOnly") : null}
                      </p>
                      {payload.map((entry) => (
                        <p key={String(entry.dataKey)} style={{ color: entry.color }}>
                          {t("tooltipRow", {
                            series: t(`series.${entry.dataKey as SeriesKey}`),
                            amount: whole(entry.value as number),
                          })}
                        </p>
                      ))}
                    </div>
                  );
                }}
              />
              {lines.map((line) =>
                line.area ? (
                  <Area
                    key={line.key}
                    type="stepAfter"
                    dataKey={line.key}
                    stroke={line.color}
                    strokeWidth={2}
                    fill={line.color}
                    fillOpacity={0.15}
                  />
                ) : (
                  <Line
                    key={line.key}
                    type="stepAfter"
                    dataKey={line.key}
                    stroke={line.color}
                    strokeWidth={2}
                    strokeDasharray={line.dashed ? "5 5" : undefined}
                    dot={false}
                  />
                ),
              )}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div className="flex justify-center gap-6 mt-2">
          {lines.map((line) => (
            <div key={line.key} className="flex items-center gap-1.5 text-xs">
              <div className="w-4 h-0.5 rounded" style={{ backgroundColor: line.color }} />
              <span className="text-muted-foreground">{t(`series.${line.key}`)}</span>
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground text-center mt-1">
          {t(`hints.${view}`)}
        </p>
      </CardContent>
    </Card>
  );
}
