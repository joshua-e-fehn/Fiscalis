"use client";

/**
 * The Activity tab of a subcategory page (ENG-349). What it lists is the
 * config's `activity` (lib/config/subcategoryPages.ts): the providers'
 * transactions of the subcategory's securities, or, for a subcategory
 * entered by hand, the valuation history of its manual assets. Both go
 * through the generic ActivityList; amounts are in the display currency at
 * the rates of their date (hooks/convex/activity.ts), with the native
 * amount beside a foreign one.
 */

import { useCallback } from "react";
import { useFormatter, useTranslations } from "next-intl";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Coins,
  Receipt,
  UserRound,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { formatCurrency, formatNumber } from "@/lib/utils/currency";
import { inMajorUnits } from "@/../services/finance/currency";
import {
  ActivityList,
  type ActivitySummaryItem,
} from "@/components/atomic/molecules/activity";
import {
  useEquitiesActivity,
  useManualValuationActivity,
  type DisplayActivityRow,
  type DisplayValuationRow,
} from "@/hooks/convex/activity";
import type { RowOwner } from "@/convex/teamViews";
import type { InvestmentCurrency } from "@/lib/types/investments";
import {
  ACTIVITY_TYPES,
  activityTotals,
  type ActivitySubcategory,
  type ActivityType,
} from "@/../services/portfolio/activity";
import type { SubcategoryTabProps } from "./SubcategoryTabs";

/** Transactions of the subcategory's securities, or its manual valuations. */
export function SubcategoryActivityTab({ config }: SubcategoryTabProps) {
  return config.activity === "valuations" ? (
    <ValuationActivity category={config.category} subcategory={config.slug} />
  ) : (
    <TransactionActivity subcategory={config.slug as ActivitySubcategory} />
  );
}

// ─── Transactions ──────────────────────────────────────────────

/** Whether an amount stored in `stored` is in another currency than `display` (GBp is GBP). */
function isForeign(stored: string, display: InvestmentCurrency): boolean {
  return inMajorUnits(0, stored).currency !== display.toUpperCase();
}

/** Money in (+) or out (−) of the account, by type; none for a transfer or other. */
const CASH_SIGN: Record<ActivityType, 1 | -1 | 0> = {
  buy: -1,
  sell: 1,
  dividend: 1,
  interest: 1,
  fee: -1,
  transfer: 0,
  other: 0,
};

const TYPE_COLORS: Record<ActivityType, string> = {
  buy: "text-profit bg-profit/10",
  sell: "text-loss bg-loss/10",
  dividend: "text-sky-600 bg-sky-500/10",
  interest: "text-sky-600 bg-sky-500/10",
  fee: "text-amber-600 bg-amber-500/10",
  transfer: "text-muted-foreground bg-muted",
  other: "text-muted-foreground bg-muted",
};

const transactionDate = (row: DisplayActivityRow) => row.date;
const transactionText = (row: DisplayActivityRow) => [row.symbol, row.name, row.isin];

function TransactionActivity({ subcategory }: { subcategory: ActivitySubcategory }) {
  const t = useTranslations("assets.subcategoryPage.activity");
  const { rows, currency, isLoading, loadMore, isLoadingMore } =
    useEquitiesActivity(subcategory);

  const summary = useCallback(
    (listed: readonly DisplayActivityRow[]): ActivitySummaryItem[] => {
      const totals = activityTotals(
        listed,
        (row) => row.amountDisplay,
        (row) => row.feeDisplay,
      );
      const note = (count: number) =>
        totals.notConverted > 0
          ? t("summary.countWithLeftOut", { count, leftOut: totals.notConverted })
          : t("summary.count", { count });
      return [
        {
          id: "bought",
          label: t("summary.bought"),
          value: formatCurrency(totals.bought, currency),
          note: note(totals.buyCount),
          icon: ArrowDownLeft,
          iconClassName: "text-profit",
        },
        {
          id: "sold",
          label: t("summary.sold"),
          value: formatCurrency(totals.sold, currency),
          note: note(totals.sellCount),
          icon: ArrowUpRight,
          iconClassName: "text-loss",
        },
        {
          id: "dividends",
          label: t("summary.dividends"),
          value: formatCurrency(totals.dividends, currency),
          note: note(totals.dividendCount),
          icon: Coins,
          iconClassName: "text-sky-600",
        },
        {
          id: "fees",
          label: t("summary.fees"),
          value: formatCurrency(totals.fees, currency),
          note: t("summary.feesNote"),
          icon: Receipt,
          iconClassName: "text-amber-600",
        },
      ];
    },
    [t, currency],
  );

  return (
    <ActivityList
      rows={rows}
      isLoading={isLoading}
      dateOf={transactionDate}
      searchTextOf={transactionText}
      renderRow={(row) => <TransactionRow row={row} currency={currency} />}
      summary={summary}
      typeOptions={ACTIVITY_TYPES.map((type) => ({
        value: type,
        label: t(`types.${type}`),
      }))}
      loadMore={loadMore}
      isLoadingMore={isLoadingMore}
      searchPlaceholder={t("searchTransactions")}
      emptyText={t("emptyTransactions")}
    />
  );
}

/** A calendar day of an ISO date, in UTC so a date-only value never shifts. */
function useDayLabel() {
  const t = useTranslations("assets.subcategoryPage.activity");
  const format = useFormatter();
  return (date: string | null) =>
    date === null
      ? t("dateUnknown")
      : format.dateTime(new Date(date), { day: "numeric", month: "short", timeZone: "UTC" });
}

/**
 * One transaction. `compact` (one security's drawer) names the provider
 * in place of the security and puts quantity × price under it.
 */
export function TransactionRow({
  row,
  currency,
  compact = false,
}: {
  row: DisplayActivityRow;
  currency: InvestmentCurrency;
  compact?: boolean;
}) {
  const t = useTranslations("assets.subcategoryPage.activity");
  const tProvider = useTranslations("dashboard.positions.providers");
  const dayLabel = useDayLabel();
  const sign = CASH_SIGN[row.type];
  const foreign = isForeign(row.currency, currency);
  const signed = (amount: number) => (sign === 0 ? amount : sign * amount);
  const quantityAtPrice =
    row.quantity !== null && row.quantity !== 0 && row.price !== null
      ? t("quantityAtPrice", {
          quantity: formatNumber(Math.abs(row.quantity), { maximumFractionDigits: 6 }),
          price: formatCurrency(row.price, row.currency),
        })
      : null;

  return (
    <div className="flex items-center gap-4 py-3 px-4 hover:bg-muted/50 transition-colors">
      <div className="w-16 shrink-0 text-sm text-muted-foreground">{dayLabel(row.date)}</div>
      <div
        className={cn(
          "w-24 shrink-0 px-2 py-1 rounded-md text-xs font-medium text-center",
          TYPE_COLORS[row.type],
        )}
        title={row.rawType}
      >
        {t(`types.${row.type}`)}
      </div>
      <div className="flex-1 min-w-0">
        <div className="font-medium truncate">
          {compact ? tProvider(row.provider) : row.name}
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground truncate">
          {compact ? (
            quantityAtPrice && <span>{quantityAtPrice}</span>
          ) : (
            <>
              <span>{row.symbol}</span>
              <span>{tProvider(row.provider)}</span>
            </>
          )}
          {row.owner && <OwnerLabel owner={row.owner} />}
        </div>
      </div>
      {!compact && (
        <div className="hidden sm:block w-36 shrink-0 text-end text-sm text-muted-foreground">
          {quantityAtPrice}
        </div>
      )}
      <div className="w-32 shrink-0 text-end">
        <div
          className={cn(
            "font-medium",
            sign > 0 && "text-profit",
            sign < 0 && "text-foreground",
          )}
        >
          {row.amountDisplay !== null
            ? formatCurrency(signed(row.amountDisplay), currency, { showSign: sign > 0 })
            : formatCurrency(signed(row.amount), row.currency, { showSign: sign > 0 })}
        </div>
        {row.amountDisplay === null ? (
          <div className="text-xs text-muted-foreground">{t("noRate")}</div>
        ) : foreign ? (
          <div className="text-xs text-muted-foreground">
            {formatCurrency(row.amount, row.currency)}
          </div>
        ) : null}
        {row.fee !== undefined && (
          <div className="text-xs text-muted-foreground">
            {t("fee", {
              amount:
                row.feeDisplay != null
                  ? formatCurrency(row.feeDisplay, currency)
                  : formatCurrency(row.fee, row.currency),
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function OwnerLabel({ owner }: { owner: RowOwner }) {
  const tTeams = useTranslations("teams");
  return (
    <span className="flex items-center gap-1" title={tTeams("workspace.owner")}>
      <UserRound className="h-3 w-3" aria-label={tTeams("workspace.owner")} />
      {owner.isMe ? tTeams("team.you") : (owner.displayName ?? tTeams("team.unnamed"))}
    </span>
  );
}

// ─── Manual valuations ─────────────────────────────────────────

const valuationDate = (row: DisplayValuationRow) => row.date;
const valuationText = (row: DisplayValuationRow) => [row.assetName];

function ValuationActivity({
  category,
  subcategory,
}: {
  category: string;
  subcategory: string;
}) {
  const t = useTranslations("assets.subcategoryPage.activity");
  const { rows, currency, isLoading } = useManualValuationActivity(category, subcategory, true);
  return (
    <ActivityList
      rows={rows}
      isLoading={isLoading}
      dateOf={valuationDate}
      searchTextOf={valuationText}
      renderRow={(row) => <ValuationRow row={row} currency={currency} />}
      searchPlaceholder={t("searchValuations")}
      emptyText={t("emptyValuations")}
    />
  );
}

function ValuationRow({
  row,
  currency,
}: {
  row: DisplayValuationRow;
  currency: InvestmentCurrency;
}) {
  const t = useTranslations("assets.subcategoryPage.activity");
  const dayLabel = useDayLabel();
  const foreign = isForeign(row.currency, currency);
  const change = row.changeDisplay ?? row.change;
  const changeCurrency = row.changeDisplay !== null ? currency : row.currency;

  return (
    <div className="flex items-center gap-4 py-3 px-4 hover:bg-muted/50 transition-colors">
      <div className="w-16 shrink-0 text-sm text-muted-foreground">{dayLabel(row.date)}</div>
      <div className="hidden sm:block w-24 shrink-0 px-2 py-1 rounded-md text-xs font-medium text-center text-primary bg-primary/10">
        {t("valuation")}
      </div>
      <div className="flex-1 min-w-0">
        <div className="font-medium truncate">{row.assetName}</div>
        {/* The change column is hidden on phones; its figure moves here */}
        {change !== null && (
          <div className="sm:hidden text-xs">
            <span className={cn(change > 0 && "text-profit", change < 0 && "text-loss")}>
              {formatCurrency(change, changeCurrency, { showSign: true })}
            </span>
          </div>
        )}
        {row.owner && (
          <div className="text-xs text-muted-foreground">
            <OwnerLabel owner={row.owner} />
          </div>
        )}
      </div>
      <div className="hidden sm:block w-32 shrink-0 text-end text-sm">
        {change === null ? (
          <span className="text-muted-foreground">{t("firstValuation")}</span>
        ) : (
          <span className={cn(change > 0 && "text-profit", change < 0 && "text-loss")}>
            {formatCurrency(change, changeCurrency, { showSign: true })}
          </span>
        )}
      </div>
      <div className="w-28 sm:w-32 shrink-0 text-end">
        <div className="font-medium">
          {row.valueDisplay !== null
            ? formatCurrency(row.valueDisplay, currency)
            : formatCurrency(row.value, row.currency)}
        </div>
        {row.valueDisplay === null ? (
          <div className="text-xs text-muted-foreground">{t("noRate")}</div>
        ) : foreign ? (
          <div className="text-xs text-muted-foreground">
            {formatCurrency(row.value, row.currency)}
          </div>
        ) : null}
      </div>
    </div>
  );
}
