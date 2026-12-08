"use client";

/**
 * A dated list of activity (ENG-349): a summary strip, a search box, an
 * optional type filter and further select filters (a metal, ...) over rows
 * grouped by month, newest first, and a "load more" button for a paged
 * list (ENG-401). Generic in its rows: the caller renders each row and
 * gives the summary's figures, so the equities activity, a manual asset's
 * valuation history, the metals ledger and the crypto transactions share
 * it. The filtering and month grouping are services/portfolio/activity.ts
 * filterActivity and groupByMonth.
 */

import { useMemo, useState, type ComponentType, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/shadcn/button";
import { Card, CardContent } from "@/components/ui/shadcn/card";
import { Input } from "@/components/ui/shadcn/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/shadcn/select";
import { Skeleton } from "@/components/ui/shadcn/skeleton";
import { TransactionRowSkeleton } from "@/components/atomic/atoms/metals";
import {
  filterActivity,
  groupByMonth,
} from "@/../services/portfolio/activity";

/** One figure of the summary strip, already formatted. */
export interface ActivitySummaryItem {
  id: string;
  label: string;
  value: string;
  note?: string;
  icon: ComponentType<{ className?: string }>;
  /** Tailwind classes of the icon, e.g. "text-profit" */
  iconClassName?: string;
  /** Tailwind classes of the value, e.g. "text-loss" */
  valueClassName?: string;
}

/** A select filter beside the type filter, over a field of the rows. */
export interface ActivityFilter<T> {
  id: string;
  /** The label of the option that keeps every row */
  allLabel: string;
  options: readonly { value: string; label: string }[];
  /** The row's value of the field filtered on */
  valueOf: (row: T) => string | null | undefined;
}

export interface ActivityListProps<T extends { id: string; type: string }> {
  rows: readonly T[];
  isLoading?: boolean;
  /** ISO date of a row; null when unknown (listed last) */
  dateOf: (row: T) => string | null;
  /** The texts the search matches (symbol, name, ...) */
  searchTextOf: (row: T) => readonly (string | null | undefined)[];
  renderRow: (row: T) => ReactNode;
  /**
   * The summary strip of the rows the filters leave; none when absent.
   * Called with the filtered rows.
   */
  summary?: (rows: readonly T[]) => ActivitySummaryItem[];
  /** The type filter's options (a row's `type` and its label); no filter when absent */
  typeOptions?: readonly { value: string; label: string }[];
  /** Further select filters, after the type filter */
  filters?: readonly ActivityFilter<T>[];
  /** Controls after the filters (an export of the rows the filters leave) */
  actions?: (rows: readonly T[]) => ReactNode;
  /** Reads the next page of a paged list; no button when absent (all loaded) */
  loadMore?: () => void;
  isLoadingMore?: boolean;
  searchPlaceholder: string;
  /** Shown when there is no row at all */
  emptyText: string;
  className?: string;
}

const ALL = "all";

export function ActivityList<T extends { id: string; type: string }>({
  rows,
  isLoading = false,
  dateOf,
  searchTextOf,
  renderRow,
  summary,
  typeOptions,
  filters,
  actions,
  loadMore,
  isLoadingMore = false,
  searchPlaceholder,
  emptyText,
  className,
}: ActivityListProps<T>) {
  const t = useTranslations("assets.subcategoryPage.activity");
  const format = useFormatter();
  const [query, setQuery] = useState("");
  const [type, setType] = useState(ALL);
  const [filterValues, setFilterValues] = useState<Record<string, string>>({});

  const filtered = useMemo(() => {
    const byFilters = (filters ?? []).reduce<readonly T[]>((kept, filter) => {
      const value = filterValues[filter.id] ?? ALL;
      return value === ALL ? kept : kept.filter((row) => filter.valueOf(row) === value);
    }, rows);
    return filterActivity(byFilters, type, query, searchTextOf);
  }, [rows, filters, filterValues, type, query, searchTextOf]);
  const groups = useMemo(() => groupByMonth(filtered, dateOf), [filtered, dateOf]);
  const items = useMemo(() => summary?.(filtered) ?? [], [summary, filtered]);

  if (isLoading) {
    return (
      <div className={cn("space-y-4", className)}>
        {summary && <Skeleton className="h-[88px] w-full rounded-xl" />}
        <div className="border rounded-lg divide-y">
          <TransactionRowSkeleton />
          <TransactionRowSkeleton />
          <TransactionRowSkeleton />
        </div>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <Card className={className}>
        <CardContent className="flex items-center justify-center h-48 text-center text-muted-foreground">
          {emptyText}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className={cn("space-y-4", className)}>
      {items.length > 0 && (
        <Card>
          <CardContent className="py-4">
            <div
              className={cn(
                "grid grid-cols-2 gap-4",
                items.length > 4 ? "md:grid-cols-3 lg:grid-cols-6" : "md:grid-cols-4",
              )}
            >
              {items.map(({ id, label, value, note, icon: Icon, iconClassName, valueClassName }) => (
                <div key={id} className="space-y-1">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Icon className={cn("h-3.5 w-3.5", iconClassName)} />
                    {label}
                  </div>
                  <div className={cn("text-lg font-semibold", valueClassName)}>{value}</div>
                  {note && <div className="text-xs text-muted-foreground">{note}</div>}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder={searchPlaceholder}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="ps-9"
          />
        </div>
        {typeOptions && (
          <Select value={type} onValueChange={setType}>
            <SelectTrigger className="w-[160px]">
              <SelectValue placeholder={t("allTypes")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t("allTypes")}</SelectItem>
              {typeOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {filters?.map((filter) => (
          <Select
            key={filter.id}
            value={filterValues[filter.id] ?? ALL}
            onValueChange={(value) =>
              setFilterValues((current) => ({ ...current, [filter.id]: value }))
            }
          >
            <SelectTrigger className="w-[160px]">
              <SelectValue placeholder={filter.allLabel} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{filter.allLabel}</SelectItem>
              {filter.options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ))}
        {actions?.(filtered)}
      </div>

      {groups.length === 0 ? (
        <div className="flex items-center justify-center h-32 text-muted-foreground">
          {t("noMatch")}
        </div>
      ) : (
        <div className="space-y-6">
          {groups.map((group) => (
            <section key={group.month ?? "unknown"}>
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide px-4 mb-2">
                {group.month === null
                  ? t("dateUnknown")
                  : format.dateTime(new Date(`${group.month}-01T00:00:00Z`), {
                      month: "long",
                      year: "numeric",
                      timeZone: "UTC",
                    })}
              </h3>
              <div className="border rounded-lg divide-y">
                {group.items.map((row) => (
                  <div key={row.id}>{renderRow(row)}</div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {(loadMore || isLoadingMore) && (
        <div className="flex justify-center">
          <Button variant="outline" onClick={loadMore} disabled={!loadMore || isLoadingMore}>
            {isLoadingMore ? t("loadingMore") : t("loadMore")}
          </Button>
        </div>
      )}
    </div>
  );
}
