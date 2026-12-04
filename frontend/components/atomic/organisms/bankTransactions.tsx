"use client";

/**
 * Bank transactions (ENG-190): filters (account, date range, description
 * search), a paginated table in each account's currency, and the empty
 * states for no bank, no transactions yet and no matches. PayPal
 * transactions are merged in by date (ENG-328), badged and named by their
 * counterparty; a PayPal connection is one more choice in the account
 * filter. A bank row that is the bank leg of a PayPal transaction is
 * badged as a PayPal transfer and named by the PayPal counterparty
 * (ENG-331).
 */

import * as React from "react";
import { useEffect, useMemo, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  ChevronDown,
  Loader2,
  Receipt,
  SearchX,
} from "lucide-react";
import { Badge } from "@/components/ui/shadcn/badge";
import { Button } from "@/components/ui/shadcn/button";
import { Card, CardContent } from "@/components/ui/shadcn/card";
import { Input } from "@/components/ui/shadcn/input";
import { Label } from "@/components/ui/shadcn/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/shadcn/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/shadcn/table";
import { IntegrationEmptyState } from "@/components/atomic/molecules/integrations";
import { PlaidLinkButton } from "@/components/atomic/atoms/plaidLinkButton";
import {
  TRANSACTIONS_PAGE_SIZE,
  usePlaidAccounts,
  usePlaidItems,
  useTransactions,
} from "@/hooks/convex";
import { usePaypalConnections } from "@/hooks/convex/banking";
import type { Id } from "@/convex/_generated/dataModel";
import { formatCurrency } from "@/lib/utils/currency";
import { cn } from "@/lib/utils";
import {
  normalizeDateRange,
  rowDirection,
  transactionCurrency,
} from "@/../services/banking/transactionDisplay";

const ALL_ACCOUNTS = "all";
/** Account filter values that pick a PayPal connection: `paypal:<id>`. */
const PAYPAL_PREFIX = "paypal:";
const SEARCH_DEBOUNCE_MS = 300;

interface BankTransactionsProps {
  /** Sync button for the "no transactions yet" state */
  syncAction: React.ReactNode;
}

export function BankTransactions({ syncAction }: BankTransactionsProps) {
  const t = useTranslations("integrations.banking.transactions");
  const format = useFormatter();
  const items = usePlaidItems();
  const accounts = usePlaidAccounts();
  const paypalConnections = usePaypalConnections();

  const [accountId, setAccountId] = useState(ALL_ACCOUNTS);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");

  useEffect(() => {
    const timer = setTimeout(
      () => setSearch(searchInput.trim()),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [searchInput]);

  const { startDate, endDate } = normalizeDateRange(from, to);
  const filtered =
    accountId !== ALL_ACCOUNTS || !!startDate || !!endDate || !!search;

  const paypalConnectionId = accountId.startsWith(PAYPAL_PREFIX)
    ? (accountId.slice(PAYPAL_PREFIX.length) as Id<"paypalConnections">)
    : undefined;
  const { results, status, loadMore } = useTransactions({
    accountId:
      accountId === ALL_ACCOUNTS || paypalConnectionId ? undefined : accountId,
    paypalConnectionId,
    startDate,
    endDate,
    search: search || undefined,
  });

  // A filtered read can end a page with no match yet and more to read
  // (listTransactions caps the rows a PayPal search reads per page): keep
  // reading until a row turns up or the list is exhausted, instead of
  // calling it "no matches"
  const seeking =
    results.length === 0 &&
    (status === "CanLoadMore" || status === "LoadingMore");
  useEffect(() => {
    if (results.length === 0 && status === "CanLoadMore") {
      loadMore(TRANSACTIONS_PAGE_SIZE);
    }
  }, [results.length, status, loadMore]);

  const accountsById = useMemo(
    () => new Map((accounts ?? []).map((a) => [a.accountId, a])),
    [accounts],
  );
  const paypalNames = useMemo(
    () =>
      new Map<string, string>(
        (paypalConnections ?? []).map((c) => [
          c._id,
          c.label ? t("paypalAccount", { name: c.label }) : t("paypal"),
        ]),
      ),
    [paypalConnections, t],
  );
  const hasPaypal = paypalNames.size > 0;

  const clearFilters = () => {
    setAccountId(ALL_ACCOUNTS);
    setFrom("");
    setTo("");
    setSearchInput("");
    setSearch("");
  };

  if (
    items !== undefined &&
    items !== null &&
    items.length === 0 &&
    paypalConnections !== undefined &&
    !hasPaypal
  ) {
    return (
      <IntegrationEmptyState
        icon={Building2}
        title={t("empty.noBankTitle")}
        description={t("empty.noBankDescription")}
      >
        <PlaidLinkButton />
      </IntegrationEmptyState>
    );
  }

  const loading = status === "LoadingFirstPage" || seeking;
  const empty = status === "Exhausted" && results.length === 0;

  if (empty && !filtered) {
    return (
      <IntegrationEmptyState
        icon={Receipt}
        title={t("empty.noTransactionsTitle")}
        description={t("empty.noTransactionsDescription")}
      >
        {syncAction}
      </IntegrationEmptyState>
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1.5fr)_auto_auto_auto] lg:items-end">
        <div className="space-y-1.5">
          <Label htmlFor="transactions-search">{t("filters.search")}</Label>
          <Input
            id="transactions-search"
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t("filters.searchPlaceholder")}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="transactions-account">{t("filters.account")}</Label>
          <Select value={accountId} onValueChange={setAccountId}>
            <SelectTrigger id="transactions-account">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_ACCOUNTS}>
                {t("filters.allAccounts")}
              </SelectItem>
              {(accounts ?? []).map((account) => (
                <SelectItem key={account.accountId} value={account.accountId}>
                  {account.mask
                    ? `${account.name} ··${account.mask}`
                    : account.name}
                </SelectItem>
              ))}
              {[...paypalNames].map(([id, name]) => (
                <SelectItem key={id} value={`${PAYPAL_PREFIX}${id}`}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="transactions-from">{t("filters.from")}</Label>
          <Input
            id="transactions-from"
            type="date"
            value={from}
            max={to || undefined}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="transactions-to">{t("filters.to")}</Label>
          <Input
            id="transactions-to"
            type="date"
            value={to}
            min={from || undefined}
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
        <Button
          variant="ghost"
          onClick={clearFilters}
          disabled={!filtered && !searchInput}
        >
          {t("filters.clear")}
        </Button>
      </div>

      {search && (
        <p className="text-xs text-muted-foreground">
          {paypalConnectionId
            ? t("searchPaypalOrder")
            : hasPaypal
              ? `${t("searchOrder")} ${t("searchPaypalHint")}`
              : t("searchOrder")}
        </p>
      )}

      {empty ? (
        <IntegrationEmptyState
          icon={SearchX}
          title={t("empty.noMatchesTitle")}
          description={t("empty.noMatchesDescription")}
        >
          <Button variant="outline" onClick={clearFilters}>
            {t("filters.clear")}
          </Button>
        </IntegrationEmptyState>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-32">{t("columns.date")}</TableHead>
                  <TableHead>{t("columns.description")}</TableHead>
                  <TableHead className="hidden md:table-cell">
                    {t("columns.account")}
                  </TableHead>
                  <TableHead className="text-end">
                    {t("columns.amount")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={4} className="py-10 text-center">
                      <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
                    </TableCell>
                  </TableRow>
                ) : (
                  results.map((txn) => {
                    const account = txn.accountId
                      ? accountsById.get(txn.accountId)
                      : undefined;
                    const accountName = txn.connectionId
                      ? paypalNames.get(txn.connectionId)
                      : account &&
                        (account.mask
                          ? `${account.name} ··${account.mask}`
                          : account.name);
                    const currency = transactionCurrency(
                      txn.currency,
                      account?.currency,
                    );
                    const credit = rowDirection(txn.amount) === "credit";
                    const DirectionIcon = credit ? ArrowDownLeft : ArrowUpRight;
                    return (
                      <TableRow key={txn.id}>
                        <TableCell className="whitespace-nowrap text-muted-foreground">
                          {format.dateTime(new Date(`${txn.date}T00:00:00Z`), {
                            dateStyle: "medium",
                            timeZone: "UTC",
                          })}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium">
                              {txn.title ?? t("paypal")}
                            </span>
                            {txn.source === "paypal" && (
                              <Badge variant="secondary">{t("paypal")}</Badge>
                            )}
                            {txn.paypalTransfer && (
                              <Badge
                                variant="secondary"
                                title={t("paypalTransferHint")}
                              >
                                {t("paypalTransfer")}
                              </Badge>
                            )}
                            {txn.pending && (
                              <Badge variant="outline">{t("pending")}</Badge>
                            )}
                          </div>
                          {txn.detail && (
                            <p className="text-xs text-muted-foreground">
                              {txn.detail}
                            </p>
                          )}
                          {txn.fee !== undefined && (
                            <p className="text-xs text-muted-foreground">
                              {t("fee", {
                                amount: formatCurrency(txn.fee, currency),
                              })}
                            </p>
                          )}
                          <p className="text-xs text-muted-foreground md:hidden">
                            {accountName}
                          </p>
                        </TableCell>
                        <TableCell className="hidden md:table-cell text-muted-foreground">
                          {accountName ?? "—"}
                        </TableCell>
                        <TableCell
                          className={cn(
                            "whitespace-nowrap text-end font-medium tabular-nums",
                            credit && "text-emerald-600 dark:text-emerald-400",
                          )}
                        >
                          <span className="inline-flex items-center gap-1">
                            <DirectionIcon
                              className="h-3.5 w-3.5"
                              role="img"
                              aria-label={credit ? t("moneyIn") : t("moneyOut")}
                            />
                            {formatCurrency(txn.amount, currency, {
                              showSign: true,
                            })}
                          </span>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {!seeking && (status === "CanLoadMore" || status === "LoadingMore") && (
        <div className="flex justify-center">
          <Button
            variant="outline"
            onClick={() => loadMore(TRANSACTIONS_PAGE_SIZE)}
            disabled={status === "LoadingMore"}
          >
            {status === "LoadingMore" ? (
              <>
                <Loader2 className="me-2 h-4 w-4 animate-spin" />
                {t("loadingMore")}
              </>
            ) : (
              <>
                <ChevronDown className="me-2 h-4 w-4" />
                {t("loadMore")}
              </>
            )}
          </Button>
        </div>
      )}
    </div>
  );
}
