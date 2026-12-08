"use client";

/**
 * Holdings Allocation Chart
 *
 * A donut of the share each slice (a position, a provider, ...) holds of a
 * total, with a legend. Presentational: the caller groups and colours the
 * slices (e.g. groupSmallSlices in services/portfolio/categorySummary.ts);
 * the crypto and subcategory pages feed it.
 */

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/shadcn/card";
import { cn } from "@/lib/utils";
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from "recharts";

export interface AllocationSlice {
  /** Stable key (symbol, id, ...) */
  key: string;
  /** Short legend label */
  name: string;
  /** Tooltip label; defaults to `name` */
  fullName?: string;
  /** Share of the total, 0..100 */
  percentage: number;
  color: string;
}

interface HoldingsAllocationChartProps {
  title: string;
  /** Shown when there are no slices */
  emptyLabel: string;
  slices: AllocationSlice[];
  isLoading?: boolean;
  className?: string;
  /** Beside the title, e.g. a switch of what the slices are */
  headerAction?: React.ReactNode;
  /** Below the donut, e.g. what it leaves out */
  note?: React.ReactNode;
}

function ChartCard({
  title,
  className,
  contentClassName,
  headerAction,
  children,
}: {
  title: string;
  className?: string;
  contentClassName?: string;
  headerAction?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Card className={cn("h-full", className)}>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {title}
        </CardTitle>
        {headerAction}
      </CardHeader>
      <CardContent className={contentClassName}>{children}</CardContent>
    </Card>
  );
}

export function HoldingsAllocationChart({
  title,
  emptyLabel,
  slices,
  isLoading = false,
  className,
  headerAction,
  note,
}: HoldingsAllocationChartProps) {
  const noteLine = note ? (
    <p className="mt-3 text-center text-xs text-muted-foreground">{note}</p>
  ) : null;
  if (isLoading) {
    return (
      <ChartCard
        title={title}
        className={className}
        headerAction={headerAction}
        contentClassName="flex items-center justify-center h-48"
      >
        <div className="h-32 w-32 rounded-full bg-muted animate-pulse" />
      </ChartCard>
    );
  }

  if (slices.length === 0) {
    return (
      <ChartCard
        title={title}
        className={className}
        headerAction={headerAction}
        contentClassName="flex flex-col items-center justify-center h-48"
      >
        {/* Empty state donut placeholder */}
        <div className="relative h-32 w-32">
          <div className="absolute inset-0 rounded-full border-8 border-muted" />
          <div className="absolute inset-4 rounded-full bg-background" />
        </div>
        <span className="text-sm text-muted-foreground mt-4">
          {emptyLabel}
        </span>
        {noteLine}
      </ChartCard>
    );
  }

  return (
    <ChartCard title={title} className={className} headerAction={headerAction}>
      <div className="h-48">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={slices}
              dataKey="percentage"
              nameKey="name"
              cx="50%"
              cy="50%"
              innerRadius={50}
              outerRadius={75}
              paddingAngle={2}
            >
              {slices.map((slice) => (
                <Cell key={slice.key} fill={slice.color} stroke="none" />
              ))}
            </Pie>
            <Tooltip
              formatter={(value: number, name: string) => [
                `${value.toFixed(1)}%`,
                slices.find((s) => s.name === name)?.fullName || name,
              ]}
              contentStyle={{
                backgroundColor: "hsl(var(--card))",
                border: "1px solid hsl(var(--border))",
                borderRadius: "6px",
                fontSize: "12px",
              }}
            />
          </PieChart>
        </ResponsiveContainer>
      </div>
      {/* Legend */}
      <div className="flex flex-wrap justify-center gap-3 mt-2">
        {slices.map((slice) => (
          <div key={slice.key} className="flex items-center gap-1.5 text-xs">
            <div
              className="w-2.5 h-2.5 rounded-full"
              style={{ backgroundColor: slice.color }}
            />
            <span className="text-muted-foreground">{slice.name}</span>
          </div>
        ))}
      </div>
      {noteLine}
    </ChartCard>
  );
}
