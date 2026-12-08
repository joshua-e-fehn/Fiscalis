"use client";

/**
 * The dividends on a stock or ETF page's Overview (ENG-378, `dividends`
 * in lib/config/subcategoryPages.ts): what the positions paid over the
 * last twelve months, what they are expected to pay over the next twelve
 * and at what yield, and the dividends coming up with their ex and
 * payment dates. Figures come from useSubcategoryDividends in the display
 * currency; the maths is services/portfolio/dividends.ts.
 */

import { useFormatter, useTranslations } from "next-intl";
import { CalendarClock, Coins, Percent, TrendingUp } from "lucide-react";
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
import { formatCurrency, formatPercent } from "@/lib/utils/currency";
import type { SubcategoryDividends } from "@/hooks/convex/dividends";
import { civilDate, FigureCard } from "./SubcategoryTypeTabs";

/** Received (12 months), expected (next 12 months) and the forward yield. */
export function DividendFigures({ dividends }: { dividends: SubcategoryDividends }) {
  const t = useTranslations("assets.subcategoryPage.dividends");
  const { received, forward, currency, isLoading } = dividends;
  const coverage =
    forward.coverage !== null && forward.coverage < 1
      ? t("coverage", { share: formatPercent(forward.coverage * 100, false, 0, 0) })
      : t("forwardCaption");

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
      <FigureCard
        title={t("receivedTitle")}
        icon={Coins}
        isLoading={isLoading}
        figure={formatCurrency(received.total, currency)}
        caption={
          received.notConverted > 0
            ? t("receivedLeftOut", { count: received.count, leftOut: received.notConverted })
            : t("receivedCaption", { count: received.count })
        }
      />
      <FigureCard
        title={t("forwardTitle")}
        icon={TrendingUp}
        isLoading={isLoading}
        figure={
          forward.coverage ? formatCurrency(forward.total, currency) : t("unknown")
        }
        caption={coverage}
      />
      <FigureCard
        title={t("yieldTitle")}
        icon={Percent}
        isLoading={isLoading}
        figure={
          forward.yield !== null
            ? formatPercent(forward.yield * 100, false, 2, 2)
            : t("unknown")
        }
        caption={t("yieldCaption")}
      />
    </div>
  );
}

/** The dividends coming up, soonest first, with their expected amounts. */
export function UpcomingDividendsCard({ dividends }: { dividends: SubcategoryDividends }) {
  const t = useTranslations("assets.subcategoryPage.dividends");
  const format = useFormatter();
  const { upcoming, currency, isLoading } = dividends;
  const date = (iso: string | undefined) =>
    iso ? format.dateTime(civilDate(iso), "dateOnly") : "—";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2">
          <CalendarClock className="h-5 w-5" />
          {t("upcomingTitle")}
        </CardTitle>
        <CardDescription>{t("upcomingDescription")}</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : upcoming.length === 0 ? (
          <p className="text-sm text-muted-foreground py-6 text-center">
            {t("upcomingEmpty")}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.security")}</TableHead>
                <TableHead>{t("columns.exDate")}</TableHead>
                <TableHead>{t("columns.payDate")}</TableHead>
                <TableHead className="text-end">{t("columns.amount")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {upcoming.map((d) => (
                <TableRow key={d.id}>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{d.name}</span>
                      {d.symbol && d.symbol !== d.name && (
                        <span className="text-xs text-muted-foreground">{d.symbol}</span>
                      )}
                      {d.earned && <Badge variant="secondary">{t("earned")}</Badge>}
                    </div>
                  </TableCell>
                  <TableCell>{date(d.exDividendDate)}</TableCell>
                  <TableCell>{date(d.payDate)}</TableCell>
                  <TableCell className="text-end">
                    {d.amount !== null ? formatCurrency(d.amount, currency) : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <p className="text-xs text-muted-foreground mt-3">{t("estimateNote")}</p>
      </CardContent>
    </Card>
  );
}
