"use client";

/**
 * CapitalAccountSection
 *
 * Private equity's capital account (ENG-352), the body of the Capital tab
 * (SubcategoryTabs.tsx SubcategoryCapitalTab): for all investments
 * together or for one, the KPIs (TVPI, DPI, RVPI, IRR, paid-in against
 * commitment), the J-curve and valuation timeline (CapitalAccountChart),
 * a table of the investments, and the chosen one's calls and
 * distributions with add, edit and delete (CapitalFlowDialog).
 *
 * The figures come measured from useCapitalAccounts
 * (services/portfolio/privateEquity.ts), in the display currency. A
 * paid-in taken from the cost basis, distributions without any paid-in
 * to measure them against, a NAV older than 12 months and a flow without
 * an exchange rate are each called out. Another member's
 * investment in a team workspace is read-only.
 */

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Clock,
  Gauge,
  Layers,
  MoreHorizontal,
  Pencil,
  Percent,
  Plus,
  Scale,
  Trash2,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/shadcn/card";
import { Badge } from "@/components/ui/shadcn/badge";
import { Button } from "@/components/ui/shadcn/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/shadcn/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/shadcn/alert-dialog";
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
import {
  useCapitalAccounts,
  useRemoveCapitalFlow,
  type CapitalAccountView,
} from "@/hooks/convex/manualAssets";
import { useErrorMessage } from "@/i18n/errors";
import { cn } from "@/lib/utils";
import {
  formatCurrency,
  formatNumber,
  formatPercent,
} from "@/lib/utils/currency";
import type { InvestmentCurrency } from "@/lib/types/investments";
import type {
  CapitalAccountMetrics,
  PublicMarketEquivalent,
} from "@/../services/portfolio/privateEquity";
import type { BenchmarkChoice } from "@/../services/portfolio/benchmark";
import { CapitalAccountChart } from "./CapitalAccountChart";
import { CapitalFlowDialog, type CapitalFlowDialogProps } from "./CapitalFlowDialog";

const ALL = "all";

type Flow = CapitalAccountView["flows"][number];

/** A YYYY-MM-DD day as a Date at UTC midnight, for the dateOnly format. */
function dayDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

/** Distributions are recorded but nothing paid in: no multiple or IRR can be measured. */
function hasDistributionsWithoutPaidIn(m: CapitalAccountMetrics): boolean {
  return m.paidIn === 0 && m.distributed > 0;
}

/** Whether the viewer may change the investment's flows. */
function canEdit(account: CapitalAccountView): boolean {
  return account.owner === null || account.owner.isMe;
}

export function CapitalAccountSection() {
  const t = useTranslations("assets.subcategoryPage.capital");
  const { accounts, total, totalPme, currency, benchmark, staleMonths, isLoading } =
    useCapitalAccounts();
  const [selectedId, setSelectedId] = useState<string>(ALL);
  const [dialog, setDialog] = useState<Omit<CapitalFlowDialogProps, "open" | "onOpenChange"> | null>(
    null,
  );

  const selected = accounts.find((a) => a.assetId === selectedId) ?? null;
  const metrics = selected ? selected.metrics : total;
  const pme = selected ? selected.pme : totalPme;

  if (!isLoading && accounts.length === 0) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          {t("empty")}
        </CardContent>
      </Card>
    );
  }

  const openAdd = (account: CapitalAccountView) =>
    setDialog({
      assetId: account.assetId,
      assetName: account.name,
      assetCurrency: account.assetCurrency,
    });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Select value={selected ? selectedId : ALL} onValueChange={setSelectedId}>
          <SelectTrigger className="w-full sm:w-72" aria-label={t("investment")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("allInvestments")}</SelectItem>
            {accounts.map((a) => (
              <SelectItem key={a.assetId} value={a.assetId}>
                {a.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex flex-wrap items-center gap-2">
          {metrics?.isStale && <StaleBadge navDate={metrics.navDate} months={staleMonths} />}
          {selected && canEdit(selected) && (
            <Button size="sm" onClick={() => openAdd(selected)}>
              <Plus className="me-2 h-4 w-4" />
              {t("addFlow")}
            </Button>
          )}
        </div>
      </div>

      <CapitalKpis
        metrics={metrics}
        pme={pme}
        currency={currency}
        benchmark={benchmark}
        isLoading={isLoading}
      />

      {metrics?.paidInSource === "costBasis" && (
        <Notice>{t(selected ? "costBasisFallback" : "costBasisFallbackTotal")}</Notice>
      )}
      {selected && hasDistributionsWithoutPaidIn(selected.metrics) && (
        <Notice>{t("distributionsWithoutPaidIn")}</Notice>
      )}
      {!selected && accounts.some((a) => hasDistributionsWithoutPaidIn(a.metrics)) && (
        <Notice>
          {t(
            metrics && metrics.paidIn > 0
              ? "distributionsWithoutPaidInTotal"
              : "distributionsWithoutPaidIn",
          )}
        </Notice>
      )}
      {!selected && accounts.some((a) => a.toDisplay === null) && (
        <Notice>{t("unpricedLeftOut")}</Notice>
      )}
      {selected && selected.unconvertedFlows > 0 && (
        <Notice>{t("unconvertedFlows", { count: selected.unconvertedFlows })}</Notice>
      )}

      <CapitalAccountChart
        series={metrics?.jCurve ?? []}
        currency={currency}
        isLoading={isLoading}
      />

      {selected ? (
        <FlowsCard
          account={selected}
          currency={currency}
          onEdit={(flow) =>
            setDialog({
              assetId: selected.assetId,
              assetName: selected.name,
              assetCurrency: selected.assetCurrency,
              flow,
            })
          }
        />
      ) : (
        <InvestmentsTable
          accounts={accounts}
          currency={currency}
          staleMonths={staleMonths}
          isLoading={isLoading}
          onSelect={setSelectedId}
        />
      )}

      {dialog && (
        <CapitalFlowDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          {...dialog}
        />
      )}
    </div>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-xs text-muted-foreground">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      {children}
    </p>
  );
}

function StaleBadge({ navDate, months }: { navDate: string | null; months: number }) {
  const t = useTranslations("assets.subcategoryPage.capital");
  const format = useFormatter();
  return (
    <Badge
      variant="outline"
      className="gap-1 border-amber-500/50 text-amber-600 dark:text-amber-400"
      title={
        navDate
          ? t("staleHint", { date: format.dateTime(dayDate(navDate), "dateOnly"), months })
          : undefined
      }
    >
      <Clock className="h-3 w-3" />
      {t("stale")}
    </Badge>
  );
}

// ─── KPIs ─────────────────────────────────────────────────────

/** A multiple as "1.50×". */
function useMultiple() {
  const t = useTranslations("assets.subcategoryPage.capital");
  return (value: number | null) =>
    value === null ? null : t("multiple", { value: formatNumber(value, { fractionDigits: 2 }) });
}

function CapitalKpis({
  metrics,
  pme,
  currency,
  benchmark,
  isLoading,
}: {
  metrics: CapitalAccountMetrics | null;
  pme: PublicMarketEquivalent | null;
  currency: InvestmentCurrency;
  benchmark: BenchmarkChoice;
  isLoading: boolean;
}) {
  const t = useTranslations("assets.subcategoryPage.capital");
  const tChart = useTranslations("dashboard.performanceChart");
  const multiple = useMultiple();
  const money = (value: number) => formatCurrency(value, currency);
  const m = metrics;
  const noPaidIn = t(
    m && hasDistributionsWithoutPaidIn(m) ? "kpis.noPaidInWithDistributions" : "kpis.noPaidIn",
  );
  const percent = (value: number) => formatPercent(value * 100, true, 1, 1);

  const cards: {
    title: string;
    icon: LucideIcon;
    value: string | null;
    caption: string;
    /** Shown instead of the value when it is null; noPaidIn by default */
    empty?: string;
  }[] = [
    {
      title: t("kpis.tvpi"),
      icon: Layers,
      value: multiple(m?.tvpi ?? null),
      caption: m ? t("kpis.tvpiCaption", { value: money(m.distributed + m.nav) }) : "",
    },
    {
      title: t("kpis.dpi"),
      icon: ArrowDownLeft,
      value: multiple(m?.dpi ?? null),
      caption: m ? t("kpis.dpiCaption", { value: money(m.distributed) }) : "",
    },
    {
      title: t("kpis.rvpi"),
      icon: Wallet,
      value: multiple(m?.rvpi ?? null),
      caption: m ? t("kpis.rvpiCaption", { value: money(m.nav) }) : "",
    },
    {
      title: t("kpis.irr"),
      icon: Percent,
      value: m?.irr != null ? formatPercent(m.irr * 100, true, 1, 1) : null,
      caption: t("kpis.irrCaption"),
    },
    {
      title: t("kpis.paidIn"),
      icon: Gauge,
      value: m && m.paidIn > 0 ? money(m.paidIn) : null,
      caption:
        m && m.commitment !== null
          ? t("kpis.paidInOfCommitment", {
              commitment: money(m.commitment),
              unfunded: money(m.unfunded ?? 0),
            })
          : t("kpis.noCommitment"),
    },
    // The public market equivalent against the user's benchmark (ENG-379)
    ...(benchmark === "none"
      ? []
      : [
          {
            title: t("kpis.pme"),
            icon: Scale,
            value: pme ? multiple(pme.ksPme) : null,
            caption: pme
              ? pme.lnIrr !== null
                ? t("kpis.pmeCaption", {
                    benchmark: tChart(`benchmarks.${benchmark}`),
                    pmeIrr: percent(pme.lnIrr),
                  })
                : t("kpis.pmeCaptionNoIrr", {
                    benchmark: tChart(`benchmarks.${benchmark}`),
                  })
              : "",
            empty: m && m.paidIn > 0 ? t("kpis.noPme") : undefined,
          },
        ]),
  ];

  return (
    <div
      className={cn(
        "grid grid-cols-2 gap-4 md:grid-cols-3",
        cards.length > 5 ? "xl:grid-cols-6" : "xl:grid-cols-5",
      )}
    >
      {cards.map(({ title, icon: Icon, value, caption, empty }) => (
        <Card key={title} className="h-full">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <Icon className="h-4 w-4" />
              {title}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="h-8 w-24 bg-muted animate-pulse rounded" />
            ) : value !== null ? (
              <>
                <span className="text-2xl font-bold">{value}</span>
                <p className="text-xs text-muted-foreground mt-1">{caption}</p>
              </>
            ) : (
              <div className="text-muted-foreground text-sm">{empty ?? noPaidIn}</div>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

// ─── Investments ──────────────────────────────────────────────

function InvestmentsTable({
  accounts,
  currency,
  staleMonths,
  isLoading,
  onSelect,
}: {
  accounts: CapitalAccountView[];
  currency: InvestmentCurrency;
  staleMonths: number;
  isLoading: boolean;
  onSelect: (assetId: string) => void;
}) {
  const t = useTranslations("assets.subcategoryPage.capital");
  const multiple = useMultiple();
  const dash = "—";
  const money = (value: number) => formatCurrency(value, currency);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {t("investments")}
        </CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {isLoading ? (
          <div className="h-24 bg-muted animate-pulse rounded" />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.name")}</TableHead>
                <TableHead className="text-end">{t("columns.paidIn")}</TableHead>
                <TableHead className="text-end">{t("columns.distributed")}</TableHead>
                <TableHead className="text-end">{t("columns.nav")}</TableHead>
                <TableHead className="text-end">{t("kpis.tvpi")}</TableHead>
                <TableHead className="text-end">{t("kpis.dpi")}</TableHead>
                <TableHead className="text-end">{t("kpis.irr")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {accounts.map((a) => {
                const m = a.metrics;
                const priced = a.toDisplay !== null;
                return (
                  <TableRow
                    key={a.assetId}
                    className="cursor-pointer"
                    onClick={() => onSelect(a.assetId)}
                  >
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{a.name}</span>
                        {m.isStale && <StaleBadge navDate={m.navDate} months={staleMonths} />}
                        {m.paidInSource === "costBasis" && (
                          <Badge variant="secondary">{t("fromCostBasis")}</Badge>
                        )}
                        {a.owner && !a.owner.isMe && (
                          <span className="text-xs text-muted-foreground">
                            {a.owner.displayName ?? dash}
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {priced && m.paidIn > 0 ? money(m.paidIn) : dash}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {priced ? money(m.distributed) : dash}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {priced ? money(m.nav) : dash}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {multiple(m.tvpi) ?? dash}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {multiple(m.dpi) ?? dash}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {m.irr !== null ? formatPercent(m.irr * 100, true, 1, 1) : dash}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Flows of one investment ──────────────────────────────────

function FlowsCard({
  account,
  currency,
  onEdit,
}: {
  account: CapitalAccountView;
  /** The display currency */
  currency: InvestmentCurrency;
  onEdit: (flow: Flow) => void;
}) {
  const t = useTranslations("assets.subcategoryPage.capital");
  const tActions = useTranslations("common.actions");
  const format = useFormatter();
  const errorMessage = useErrorMessage();
  const remove = useRemoveCapitalFlow();
  const [deleting, setDeleting] = useState<Flow | null>(null);
  const editable = canEdit(account);

  const handleDelete = async () => {
    if (!deleting) return;
    try {
      await remove({ assetId: account.assetId, flowId: deleting.id });
      toast.success(t("flowDeleted"));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {t("flows")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {account.flows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("noFlows")}</p>
        ) : (
          <ul className="divide-y">
            {[...account.flows].reverse().map((flow) => {
              const isCall = flow.type === "call";
              const Icon = isCall ? ArrowUpRight : ArrowDownLeft;
              const flowCurrency = flow.currency ?? account.assetCurrency;
              const sign = isCall ? -1 : 1;
              // In the display currency, through the asset's currency
              const displayed =
                flow.amountInAssetCurrency !== null && account.toDisplay !== null
                  ? flow.amountInAssetCurrency * account.toDisplay
                  : null;
              return (
                <li key={flow.id} className="flex items-center gap-3 py-2">
                  <Icon
                    className={cn(
                      "h-4 w-4 shrink-0",
                      isCall ? "text-muted-foreground" : "text-profit",
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{t(`flowTypes.${flow.type}`)}</p>
                    <p className="text-xs text-muted-foreground">
                      {format.dateTime(dayDate(flow.date), "dateOnly")}
                    </p>
                  </div>
                  <div className="text-end">
                    <p className="text-sm tabular-nums">
                      {displayed !== null
                        ? formatCurrency(sign * displayed, currency, { showSign: true })
                        : t("noRate")}
                    </p>
                    {flowCurrency.toLowerCase() !== currency && (
                      <p className="text-xs text-muted-foreground tabular-nums">
                        {formatCurrency(sign * flow.amount, flowCurrency, { showSign: true })}
                      </p>
                    )}
                  </div>
                  {editable && (
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          aria-label={t("flowActions")}
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => onEdit(flow)}>
                          <Pencil className="me-2 h-4 w-4" />
                          {tActions("edit")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => setDeleting(flow)}
                          className="text-destructive"
                        >
                          <Trash2 className="me-2 h-4 w-4" />
                          {tActions("delete")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted-foreground">{t("flowsHint")}</p>
      </CardContent>

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteFlow.title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("deleteFlow.description")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tActions("cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>{tActions("delete")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
