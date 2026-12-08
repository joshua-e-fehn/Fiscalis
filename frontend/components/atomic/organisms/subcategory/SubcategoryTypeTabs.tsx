"use client";

/**
 * The bodies of a subcategory page's per-type "analysis" tab (ENG-350),
 * one per SubcategoryTypeTab (lib/config/subcategoryPages.ts): the
 * concentration of a stock book and the expiry ladder of an options book,
 * with each contract's moneyness against its underlying's last price
 * (ENG-377, hooks/convex/optionQuotes.ts).
 * Like the other tab bodies they take the page config and the
 * subcategory's data, whose amounts are already in the display currency;
 * the maths is in services/portfolio (concentration.ts, options.ts). The
 * warning threshold and the expiring-soon window are the viewer's
 * investment settings (ENG-402, useInvestmentSettings).
 */

import { useMemo, useState, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { AlertTriangle, CalendarClock, Layers, PieChart } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/shadcn/card";
import { Badge } from "@/components/ui/shadcn/badge";
import { Skeleton } from "@/components/ui/shadcn/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/shadcn/table";
import { cn } from "@/lib/utils";
import { allocationColor } from "@/lib/config/categoryUI";
import {
  formatCurrency,
  formatNumber,
  formatPercent,
} from "@/lib/utils/currency";
import { useInvestmentSettings } from "@/hooks/convex/investmentSettings";
import { concentration } from "@/../services/portfolio/concentration";
import {
  ASSIGNMENT_RISK_DAYS,
  exchangeToday,
  expiryLadder,
  ladderRowMoneyness,
  type ExpiryGroup,
  type Moneyness,
  type UnderlyingQuote,
} from "@/../services/portfolio/options";
import { useOptionUnderlyingQuotes } from "@/hooks/convex/optionQuotes";
import type { SubcategoryTabProps } from "./SubcategoryTabs";
import { SectorExposureSection } from "./SectorExposureSection";

// ═══════════════════════════════════════════════════════════════
// Shared pieces
// ═══════════════════════════════════════════════════════════════

/** A KPI figure with a caption, in the dashboard's card style. */
export function FigureCard({
  title,
  icon: Icon,
  figure,
  caption,
  isLoading,
}: {
  title: string;
  icon: typeof PieChart;
  figure: ReactNode;
  caption?: ReactNode;
  isLoading: boolean;
}) {
  return (
    <Card className="h-full min-w-0">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          <Icon className="h-4 w-4" />
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <>
            <Skeleton className="h-9 w-32" />
            <Skeleton className="h-4 w-24 mt-2" />
          </>
        ) : (
          <>
            <span className="text-3xl font-bold">{figure}</span>
            {caption && (
              <p className="text-xs text-muted-foreground mt-1 truncate">
                {caption}
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** The subcategory has no positions: where they come from. */
function useEmptyHint(config: SubcategoryTabProps["config"]) {
  const t = useTranslations("assets.subcategoryPage");
  return config.entry === "manual" ? t("emptyManual") : t("emptyBroker");
}

function EmptyCard({ title, hint }: { title: string; hint: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-sm text-muted-foreground py-6 text-center">{hint}</p>
      </CardContent>
    </Card>
  );
}

// ═══════════════════════════════════════════════════════════════
// Concentration (stocks)
// ═══════════════════════════════════════════════════════════════

/**
 * How concentrated the subcategory is: its effective number of holdings
 * (1/HHI), the largest and top-five shares, a warning when one position
 * is above the viewer's largest-position warning (LARGEST_POSITION_WARNING
 * by default), and every position's weight. With `sectorExposure` in the
 * config, the sectors of the positions combined with the ETFs' sector
 * look-through follow (ENG-409).
 */
export function SubcategoryConcentrationTab({
  config,
  data,
}: SubcategoryTabProps) {
  const t = useTranslations("assets.subcategoryPage.concentration");
  const emptyHint = useEmptyHint(config);
  const { settings, isLoading: settingsLoading } = useInvestmentSettings();
  const warnAbove = settings.largestPositionWarning;
  const { positions, currency } = data;
  const isLoading = data.isLoading || settingsLoading;

  const summary = useMemo(() => {
    // The same symbol at two brokers is one holding (PositionsAllocationChart)
    const symbols = new Set<string>();
    const holdings = positions.map((p) => {
      const key = p.symbol ? p.symbol.toUpperCase() : p.id;
      if (p.symbol) symbols.add(key);
      return { key, name: p.name || p.symbol, value: p.valueInBaseCurrency };
    });
    return { ...concentration(holdings, { warnAbove }), symbols };
  }, [positions, warnAbove]);

  if (!isLoading && summary.weights.length === 0) {
    return <EmptyCard title={t("weightsTitle")} hint={emptyHint} />;
  }

  const threshold = formatPercent(warnAbove * 100, false, 0, 2);
  const share = (weight: number) => formatPercent(weight * 100, false, 1, 1);

  return (
    <div className="space-y-6">
      {!isLoading && summary.largestAboveThreshold && summary.largest && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-lg border border-amber-500/50 bg-amber-500/10 p-4"
        >
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="space-y-1">
            <p className="font-medium">{t("warningTitle")}</p>
            <p className="text-sm text-muted-foreground">
              {t("warning", {
                name: summary.largest.name,
                share: share(summary.largest.weight),
                threshold,
              })}
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <FigureCard
          title={t("effectiveTitle")}
          icon={Layers}
          isLoading={isLoading}
          figure={formatNumber(summary.effectiveCount ?? 0, {
            fractionDigits: 1,
          })}
          caption={t("effectiveCaption", { count: summary.weights.length })}
        />
        <FigureCard
          title={t("largestTitle")}
          icon={PieChart}
          isLoading={isLoading}
          figure={share(summary.top1Share)}
          caption={summary.largest?.name}
        />
        <FigureCard
          title={t("topTitle", { count: summary.topN })}
          icon={PieChart}
          isLoading={isLoading}
          figure={share(summary.topNShare)}
          caption={t("topCaption")}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">{t("weightsTitle")}</CardTitle>
          <CardDescription>
            {t("weightsDescription", { threshold })}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {isLoading
            ? Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))
            : summary.weights.map((w, index) => {
                const symbol = summary.symbols.has(w.key) ? w.key : null;
                const over = w.weight > warnAbove;
                return (
                  <div key={w.key} className="space-y-1">
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                      <div className="flex min-w-0 items-baseline gap-2">
                        <span className="truncate font-medium">{w.name}</span>
                        {symbol && symbol !== w.name && (
                          <span className="text-xs text-muted-foreground">
                            {symbol}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-baseline gap-3">
                        <span className="text-muted-foreground">
                          {formatCurrency(w.value, currency)}
                        </span>
                        <span
                          className={cn(
                            "w-16 text-end font-medium",
                            over && "text-amber-600 dark:text-amber-400",
                          )}
                        >
                          {share(w.weight)}
                        </span>
                      </div>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${w.weight * 100}%`,
                          backgroundColor: allocationColor(index),
                        }}
                      />
                    </div>
                  </div>
                );
              })}
          {!isLoading && summary.excluded > 0 && (
            <p className="text-xs text-muted-foreground">
              {t("excluded", { count: summary.excluded })}
            </p>
          )}
        </CardContent>
      </Card>

      {config.sectorExposure && (
        <SectorExposureSection positions={positions} currency={currency} isLoading={isLoading} />
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════
// Expiry ladder (options)
// ═══════════════════════════════════════════════════════════════

/** "today", "in 3 days", "expired 2 days ago" */
function useDaysLabel() {
  const t = useTranslations("assets.subcategoryPage.expiry");
  return (days: number): string => {
    if (days === 0) return t("today");
    return days < 0 ? t("expiredAgo", { days: -days }) : t("inDays", { days });
  };
}

/** A stored YYYY-MM-DD as a date that never shifts a day (dateOnly). */
export function civilDate(iso: string): Date {
  return new Date(`${iso}T00:00:00Z`);
}

/**
 * The options book grouped by expiry, soonest first: each contract's
 * underlying, call or put, strike, long or short, contracts and value,
 * with the expiries within the viewer's expiring-soon window
 * (EXPIRING_SOON_DAYS by default) highlighted. Days are counted from
 * today in New York, where the contracts expire (options.ts
 * exchangeToday), not from the viewer's local date. Against the
 * underlying's last price each contract is in, at or out of the money,
 * with its intrinsic value and distance to the strike; a short in the
 * money within ASSIGNMENT_RISK_DAYS is flagged for assignment. Contracts
 * whose symbol could not be read are listed last under an unknown expiry.
 */
export function SubcategoryExpiryTab({ config, data }: SubcategoryTabProps) {
  const t = useTranslations("assets.subcategoryPage.expiry");
  const format = useFormatter();
  const daysLabel = useDaysLabel();
  const emptyHint = useEmptyHint(config);
  const { settings, isLoading: settingsLoading } = useInvestmentSettings();
  const soonDays = settings.expiringSoonDays;
  // The time the page mounted, as the insights judge expiry
  const [now] = useState(() => Date.now());
  const { positions, currency } = data;
  const quotes = useOptionUnderlyingQuotes();
  const isLoading = data.isLoading || settingsLoading || quotes.isLoading;

  const ladder = useMemo(
    () =>
      expiryLadder(
        positions.map((p) => ({
          id: p.id,
          symbol: p.symbol,
          name: p.name,
          quantity: p.quantity,
          value: p.valueInBaseCurrency,
          currency: p.currency,
        })),
        exchangeToday(now),
        { soonDays },
      ),
    [positions, soonDays, now],
  );

  if (!isLoading && ladder.length === 0) {
    return <EmptyCard title={t("tab")} hint={emptyHint} />;
  }

  const live = ladder.filter(
    (g) => g.status === "soon" || g.status === "later",
  );
  const next = live[0];
  const soon = ladder.filter((g) => g.status === "soon");
  const soonCount = soon.reduce((n, g) => n + g.rows.length, 0);
  const soonValue = soon.reduce((sum, g) => sum + g.value, 0);
  const total = ladder.reduce((sum, g) => sum + g.value, 0);
  const count = ladder.reduce((n, g) => n + g.rows.length, 0);
  const atRisk = ladder.reduce(
    (n, g) =>
      n +
      g.rows.filter(
        (row) =>
          ladderRowMoneyness(row, g.daysToExpiry, quotes.bySymbol)
            ?.assignmentRisk,
      ).length,
    0,
  );

  return (
    <div className="space-y-6">
      {!isLoading && atRisk > 0 && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-lg border border-red-500/50 bg-red-500/10 p-4"
        >
          <AlertTriangle className="h-5 w-5 shrink-0 text-red-600 dark:text-red-400" />
          <div className="space-y-1">
            <p className="font-medium">{t("assignmentTitle")}</p>
            <p className="text-sm text-muted-foreground">
              {t("assignmentWarning", {
                count: atRisk,
                days: ASSIGNMENT_RISK_DAYS,
              })}
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <FigureCard
          title={t("totalTitle")}
          icon={Layers}
          isLoading={isLoading}
          figure={formatCurrency(total, currency)}
          caption={t("positions", { count })}
        />
        <FigureCard
          title={t("nextTitle")}
          icon={CalendarClock}
          isLoading={isLoading}
          figure={
            next?.expiry
              ? format.dateTime(civilDate(next.expiry), "dateOnly")
              : t("noUpcoming")
          }
          caption={
            next?.daysToExpiry != null ? daysLabel(next.daysToExpiry) : null
          }
        />
        <FigureCard
          title={t("soonTitle", { days: soonDays })}
          icon={AlertTriangle}
          isLoading={isLoading}
          figure={formatCurrency(soonValue, currency)}
          caption={t("positions", { count: soonCount })}
        />
      </div>

      {isLoading ? (
        <Card>
          <CardContent className="space-y-3 pt-6">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </CardContent>
        </Card>
      ) : (
        ladder.map((group) => (
          <ExpiryGroupCard
            key={group.expiry ?? "unknown"}
            group={group}
            currency={currency}
            quotes={quotes.bySymbol}
          />
        ))
      )}
      {!isLoading && (
        <p className="text-xs text-muted-foreground">
          {t("moneynessNote", { days: ASSIGNMENT_RISK_DAYS })}
        </p>
      )}
    </div>
  );
}

type LadderGroup = ExpiryGroup<{
  id: string;
  symbol: string;
  name?: string;
  quantity: number;
  value: number;
  currency: string;
}>;

const MONEYNESS_STYLE: Record<Moneyness, string> = {
  itm: "border-transparent bg-profit/15 text-profit hover:bg-profit/15",
  atm: "border-transparent bg-sky-500/15 text-sky-700 hover:bg-sky-500/15 dark:text-sky-400",
  otm: "border-transparent bg-muted text-muted-foreground hover:bg-muted",
};

function ExpiryGroupCard({
  group,
  currency,
  quotes,
}: {
  group: LadderGroup;
  currency: SubcategoryTabProps["data"]["currency"];
  quotes: ReadonlyMap<string, UnderlyingQuote>;
}) {
  const t = useTranslations("assets.subcategoryPage.expiry");
  const format = useFormatter();
  const daysLabel = useDaysLabel();
  const soon = group.status === "soon";
  const days = group.daysToExpiry;

  return (
    <Card className={cn(soon && "border-amber-500/60 bg-amber-500/5")}>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-base">
              {group.expiry
                ? format.dateTime(civilDate(group.expiry), "dateOnly")
                : t("unknownExpiry")}
            </CardTitle>
            {days !== null && (
              <span className="text-sm text-muted-foreground">
                {daysLabel(days)}
              </span>
            )}
            {soon && (
              <Badge className="border-transparent bg-amber-500/15 text-amber-700 hover:bg-amber-500/15 dark:text-amber-400">
                {t("soonBadge")}
              </Badge>
            )}
            {group.status === "expired" && (
              <Badge variant="secondary">{t("expiredBadge")}</Badge>
            )}
          </div>
          <span className="text-sm font-medium">
            {formatCurrency(group.value, currency)}
          </span>
        </div>
        {group.status === "unknown" && (
          <CardDescription>{t("unknownHint")}</CardDescription>
        )}
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.underlying")}</TableHead>
              <TableHead>{t("columns.right")}</TableHead>
              <TableHead className="text-end">{t("columns.strike")}</TableHead>
              <TableHead>{t("columns.side")}</TableHead>
              <TableHead className="text-end">
                {t("columns.underlyingPrice")}
              </TableHead>
              <TableHead>{t("columns.moneyness")}</TableHead>
              <TableHead className="text-end">
                {t("columns.distance")}
              </TableHead>
              <TableHead className="text-end">
                {t("columns.intrinsic")}
              </TableHead>
              <TableHead className="text-end">
                {t("columns.contracts")}
              </TableHead>
              <TableHead className="text-end">{t("columns.value")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {group.rows.map((row) => {
              const { position, contract, side } = row;
              const m = ladderRowMoneyness(row, days, quotes);
              return (
                <TableRow key={position.id}>
                  <TableCell className="font-medium">
                    {contract?.underlying ?? position.symbol}
                  </TableCell>
                  <TableCell>{contract ? t(contract.right) : "—"}</TableCell>
                  <TableCell className="text-end">
                    {contract ? formatNumber(contract.strike) : "—"}
                  </TableCell>
                  <TableCell>
                    <span
                      className={cn(
                        side === "short" &&
                          "text-amber-700 dark:text-amber-400",
                      )}
                    >
                      {t(side)}
                    </span>
                  </TableCell>
                  <TableCell className="text-end">
                    {m ? formatCurrency(m.underlyingPrice, m.currency) : "—"}
                  </TableCell>
                  <TableCell>
                    {m ? (
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge className={MONEYNESS_STYLE[m.moneyness]}>
                          {t(`moneyness.${m.moneyness}`)}
                        </Badge>
                        {m.assignmentRisk && (
                          <Badge className="border-transparent bg-red-500/15 text-red-700 hover:bg-red-500/15 dark:text-red-400">
                            {t("assignmentBadge")}
                          </Badge>
                        )}
                      </div>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell className="text-end">
                    {m ? formatPercent(m.distance * 100, true, 1, 1) : "—"}
                  </TableCell>
                  <TableCell className="text-end">
                    {m ? formatCurrency(m.intrinsicValue, m.currency) : "—"}
                  </TableCell>
                  <TableCell className="text-end">
                    {formatNumber(Math.abs(position.quantity))}
                  </TableCell>
                  <TableCell className="text-end">
                    {formatCurrency(position.value, currency)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
