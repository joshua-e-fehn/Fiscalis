"use client";

import { useMemo } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { InvestmentCurrency } from "@/lib/types/investments";
import { Transaction, TransactionRow } from "./TransactionRow";
import {
  TransactionRowSkeleton,
  StaggerContainer,
  StaggerItem,
  FadeIn,
} from "@/components/atomic/atoms/metals";
import { groupByMonth } from "@/../services/portfolio/activity";

interface TransactionListProps {
  transactions: Transaction[];
  /**
   * Accepted for callers but unused: each row shows its price as entered,
   * in the transaction's own currency; the totals in the display currency
   * are TransactionSummary's
   */
  displayCurrency?: InvestmentCurrency;
  isLoading?: boolean;
  /** Shows a delete action on each row (ENG-200) */
  onDelete?: (transaction: Transaction) => void;
  className?: string;
}

/**
 * The transactions by UTC month, in list order (services/portfolio/activity.ts
 * groupByMonth). Opening balances of unknown date (held since before any
 * range) come last: before any dated transaction in the newest-first list.
 */
function groupTransactionsByMonth(transactions: Transaction[]) {
  return groupByMonth(transactions, (tx) => tx.transactionDate).map((group) => ({
    month: group.month,
    date: group.month === null ? null : new Date(`${group.month}-01T00:00:00Z`),
    transactions: group.items,
  }));
}

export function TransactionList({
  transactions,
  isLoading = false,
  onDelete,
  className,
}: TransactionListProps) {
  const t = useTranslations("metals.transactions");
  const format = useFormatter();
  const groupedTransactions = useMemo(
    () => groupTransactionsByMonth(transactions),
    [transactions],
  );

  if (isLoading) {
    return (
      <div className={cn("space-y-4", className)}>
        {[1, 2, 3].map((i) => (
          <div key={i} className="space-y-2">
            <div className="h-4 w-32 bg-muted animate-pulse rounded" />
            <div className="border rounded-lg divide-y">
              <TransactionRowSkeleton />
              <TransactionRowSkeleton />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (transactions.length === 0) {
    return (
      <div
        className={cn(
          "flex items-center justify-center h-48 text-muted-foreground",
          className,
        )}
      >
        {t("empty")}
      </div>
    );
  }

  return (
    <div className={cn("max-h-[500px] overflow-y-auto", className)}>
      <StaggerContainer className="space-y-6">
        {groupedTransactions.map((group, groupIndex) => (
          <StaggerItem key={group.month ?? "unknown"}>
            <FadeIn delay={groupIndex * 0.1}>
              {/* Month header */}
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide px-4 mb-2">
                {group.date === null
                  ? t("dateUnknown")
                  : format.dateTime(group.date, {
                      month: "long",
                      year: "numeric",
                      timeZone: "UTC",
                    })}
              </h3>

              {/* Transactions for this month */}
              <div className="border rounded-lg divide-y">
                {group.transactions.map((tx) => (
                  <TransactionRow
                    key={tx._id}
                    transaction={tx}
                    onDelete={onDelete}
                  />
                ))}
              </div>
            </FadeIn>
          </StaggerItem>
        ))}
      </StaggerContainer>
    </div>
  );
}
