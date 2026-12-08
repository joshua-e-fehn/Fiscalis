"use client";

/**
 * The Holdings tab of a subcategory page (ENG-382): one row per security
 * (services/portfolio/holdingGroups.ts), the same ISIN held at several
 * brokers or accounts merged, with a weight bar and an expandable
 * per-account breakdown. Filters by broker and account; a click on a row
 * opens its drawer (HoldingDetailSlideOver). Positions, values and P/L
 * are the page's own (useSubcategorySummary), in the display currency.
 */

import { Fragment, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import {
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  Filter,
  PanelRightOpen,
  Search,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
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
import { Button } from "@/components/ui/shadcn/button";
import { Input } from "@/components/ui/shadcn/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/shadcn/select";
import { Skeleton } from "@/components/ui/shadcn/skeleton";
import {
  PositionRowMenu,
  ProviderBadge,
  formatQuantity,
  useMoveTargets,
  useProviderLabel,
  type UnifiedPositionData,
} from "@/components/atomic/molecules/investments/PositionParts";
import { ValuationBadge } from "@/components/atomic/molecules/valuation";
import { cn } from "@/lib/utils";
import { allocationColor } from "@/lib/config/categoryUI";
import { formatCurrency, formatPercent } from "@/lib/utils/currency";
import { useEquitiesActivity } from "@/hooks/convex/activity";
import { usePositionMetadata } from "@/hooks/convex/securityMetadata";
import type { InvestmentCurrency } from "@/lib/types/investments";
import type { ActivitySubcategory } from "@/../services/portfolio/activity";
import {
  ALL,
  accountOptions,
  groupHoldings,
  holdingAccount,
  searchHoldingGroups,
  sortHoldingGroups,
  type AccountOption,
  type HoldingGroup,
  type HoldingInput,
  type HoldingSortField,
} from "@/../services/portfolio/holdingGroups";
import type { SubcategoryTabProps } from "./SubcategoryTabs";
import { HoldingDetailSlideOver } from "./HoldingDetailSlideOver";

/** What grouping reads of a unified position. */
function holdingInput(p: UnifiedPositionData): HoldingInput {
  return {
    id: p._id,
    provider: p.provider,
    source: p.source,
    symbol: p.symbol,
    name: p.name,
    isin: p.metadata?.isin,
    quantity: p.quantity,
    value: p.valueInBaseCurrency,
    costBasis: p.costBasis,
    profitLoss: p.unrealizedPL,
    costFxEstimated: p.costFxEstimated,
    broker: p.metadata?.brokerName ?? p.metadata?.institutionName,
    account: p.metadata?.accountName ?? p.metadata?.depot,
    owner: p.owner?.memberId,
  };
}

type Owner = NonNullable<UnifiedPositionData["owner"]>;

/** A team member's name, as the positions table writes it. */
function useOwnerName() {
  const tTeams = useTranslations("teams");
  return (owner: Owner) =>
    owner.isMe ? tTeams("team.you") : (owner.displayName ?? tTeams("team.unnamed"));
}

type Group = HoldingGroup<UnifiedPositionData>;

export function SubcategoryHoldingsTable({
  config,
  data,
}: SubcategoryTabProps) {
  const t = useTranslations("assets.subcategoryPage.holdings");
  const tPositions = useTranslations("dashboard.positions");
  const tPage = useTranslations("assets.subcategoryPage");
  const providerLabel = useProviderLabel();
  const ownerName = useOwnerName();
  const { currency, isLoading } = data;
  const positions = data.positions as UnifiedPositionData[];
  const transactions = config.activity === "transactions";

  const [search, setSearch] = useState("");
  const [broker, setBroker] = useState(ALL);
  const [account, setAccount] = useState(ALL);
  const [sortField, setSortField] = useState<HoldingSortField>("value");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [openKey, setOpenKey] = useState<string | null>(null);

  const { byHoldingId } = usePositionMetadata();
  const activity = useEquitiesActivity(
    config.slug as ActivitySubcategory,
    transactions && openKey !== null,
  );

  const options = useMemo(
    () =>
      accountOptions(
        positions.map((p) => holdingAccount(holdingInput(p))),
        broker,
      ),
    [positions, broker],
  );

  // The team members the account options name (a team workspace only)
  const owners = useMemo(() => {
    const byId = new Map<string, Owner>();
    for (const p of positions) {
      if (p.owner?.memberId) byId.set(p.owner.memberId, p.owner);
    }
    return byId;
  }, [positions]);

  const groups = useMemo(() => {
    const grouped = groupHoldings(positions, holdingInput, {
      filter: { broker, account },
    });
    return sortHoldingGroups(
      searchHoldingGroups(grouped, search),
      sortField,
      sortDirection,
    );
  }, [positions, broker, account, search, sortField, sortDirection]);

  const totalRows = useMemo(
    () => groupHoldings(positions, holdingInput).length,
    [positions],
  );

  // The open row, as currently filtered; closes when it filters out
  const open = groups.find((g) => g.key === openKey) ?? null;

  const toggleSort = (field: HoldingSortField) => {
    if (sortField === field) {
      setSortDirection((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDirection("desc");
    }
  };

  const toggleExpanded = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const selectBroker = (value: string) => {
    setBroker(value);
    setAccount(ALL);
  };

  const optionLabel = (option: AccountOption) =>
    option.broker ?? providerLabel(option.provider);

  const accountLabel = (option: AccountOption) => {
    const name = option.account ?? t("noAccount");
    const label =
      broker === ALL
        ? t("accountAt", { account: name, broker: optionLabel(option) })
        : name;
    const owner = option.owner ? owners.get(option.owner) : undefined;
    return owner ? t("accountOf", { account: label, owner: ownerName(owner) }) : label;
  };

  const emptyHint =
    config.entry === "manual" ? tPage("emptyManual") : tPage("emptyBroker");

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">{tPositions("title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </CardContent>
      </Card>
    );
  }

  if (positions.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">{tPositions("title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
            <Filter className="h-12 w-12 mb-2 opacity-50" />
            <p>{tPositions("empty")}</p>
            <p className="text-sm">{emptyHint}</p>
          </div>
        </CardContent>
      </Card>
    );
  }

  const shownValue = groups.reduce((sum, g) => sum + g.value, 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">{tPositions("title")}</CardTitle>
        <CardDescription>
          {t("shownOfTotal", { shown: groups.length, total: totalRows })}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap gap-2 mb-4">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder={t("searchPlaceholder")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="ps-9"
            />
          </div>
          <Select value={broker} onValueChange={selectBroker}>
            <SelectTrigger className="w-[160px]" aria-label={t("broker")}>
              <SelectValue placeholder={t("broker")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t("allBrokers")}</SelectItem>
              {options.brokers.map((option) => (
                <SelectItem key={option.key} value={option.key}>
                  {optionLabel(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={account} onValueChange={setAccount}>
            <SelectTrigger className="w-[180px]" aria-label={t("account")}>
              <SelectValue placeholder={t("account")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t("allAccounts")}</SelectItem>
              {options.accounts.map((option) => (
                <SelectItem key={option.key} value={option.key}>
                  {accountLabel(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="rounded-md border overflow-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[40px]">
                  <span className="sr-only">{t("expand")}</span>
                </TableHead>
                <TableHead>
                  <SortButton onClick={() => toggleSort("name")}>
                    {tPositions("columns.position")}
                  </SortButton>
                </TableHead>
                <TableHead className="text-end">
                  {tPositions("columns.quantity")}
                </TableHead>
                <TableHead className="text-end">
                  <SortButton end onClick={() => toggleSort("value")}>
                    {tPositions("columns.value")}
                  </SortButton>
                </TableHead>
                <TableHead className="min-w-[120px]">{t("weight")}</TableHead>
                <TableHead className="text-end">
                  <SortButton end onClick={() => toggleSort("profitLoss")}>
                    {tPositions("columns.profitLoss")}
                  </SortButton>
                </TableHead>
                <TableHead className="w-[40px]">
                  <span className="sr-only">{t("details")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={7}
                    className="py-8 text-center text-muted-foreground"
                  >
                    {t("noMatch")}
                  </TableCell>
                </TableRow>
              )}
              {groups.map((group, index) => (
                <GroupRows
                  key={group.key}
                  group={group}
                  index={index}
                  currency={currency}
                  expanded={expanded.has(group.key)}
                  onToggle={() => toggleExpanded(group.key)}
                  onOpen={() => setOpenKey(group.key)}
                />
              ))}
            </TableBody>
          </Table>
        </div>

        {groups.length > 0 && (
          <div className="flex justify-between items-center mt-4 pt-4 border-t text-sm">
            <span className="text-muted-foreground">
              {t("shown", { count: groups.length })}
            </span>
            <span className="font-medium">
              {tPositions("total", {
                amount: formatCurrency(shownValue, currency),
              })}
            </span>
          </div>
        )}
      </CardContent>

      <HoldingDetailSlideOver
        group={open}
        onClose={() => setOpenKey(null)}
        currency={currency}
        metadata={byHoldingId}
        activity={transactions ? activity.rows : null}
        activityLoading={activity.isLoading}
      />
    </Card>
  );
}

function SortButton({
  end = false,
  onClick,
  children,
}: {
  end?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn("h-8 font-medium", end ? "-me-3 float-end" : "-ms-3")}
      onClick={onClick}
    >
      {children}
      <ArrowUpDown className="ms-2 h-4 w-4" />
    </Button>
  );
}

/** A security's row, and its positions under it when expanded. */
function GroupRows({
  group,
  index,
  currency,
  expanded,
  onToggle,
  onOpen,
}: {
  group: Group;
  index: number;
  currency: InvestmentCurrency;
  expanded: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const t = useTranslations("assets.subcategoryPage.holdings");
  const tPositions = useTranslations("dashboard.positions");
  const providerLabel = useProviderLabel();
  const ownerName = useOwnerName();
  const moveTargets = useMoveTargets();
  const single = group.members.length === 1;
  const only = group.members[0];
  // A bank account known only by its balance has no symbol or quantity
  const accountLevel = single && only.item.accountLevel;

  return (
    <Fragment>
      <TableRow
        className="cursor-pointer"
        onClick={onOpen}
        data-state={expanded ? "selected" : undefined}
      >
        <TableCell onClick={(e) => e.stopPropagation()}>
          {single ? (
            <ProviderBadge position={only.item} />
          ) : (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={onToggle}
              aria-expanded={expanded}
              aria-label={expanded ? t("collapse") : t("expand")}
            >
              {expanded ? (
                <ChevronDown className="h-4 w-4" />
              ) : (
                <ChevronRight className="h-4 w-4 rtl:rotate-180" />
              )}
            </Button>
          )}
        </TableCell>
        <TableCell>
          <div className="flex flex-col items-start">
            <button
              type="button"
              className="font-medium text-start hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
              onClick={(e) => {
                e.stopPropagation();
                onOpen();
              }}
            >
              {group.name}
            </button>
            <span className="text-xs text-muted-foreground">
              {accountLevel ? tPositions("accountLevel") : group.symbol}
              {single ? (
                <>
                  {" • "}
                  {only.account.broker ?? providerLabel(only.account.provider)}
                  {only.account.account && <> • {only.account.account}</>}
                  {only.item.owner && <> • {ownerName(only.item.owner)}</>}
                </>
              ) : (
                <> • {t("accounts", { count: group.members.length })}</>
              )}
            </span>
          </div>
        </TableCell>
        <TableCell className="text-end font-mono text-sm">
          {accountLevel ? "—" : formatQuantity(group.quantity)}
        </TableCell>
        <TableCell className="text-end font-medium">
          {formatCurrency(group.value, currency)}
          {single && only.item.valuation && (
            <ValuationBadge kind={only.item.valuation.kind} className="ms-1" />
          )}
        </TableCell>
        <TableCell>
          <WeightBar weight={group.weight} index={index} />
        </TableCell>
        <TableCell className="text-end">
          <ProfitLoss
            value={group.profitLoss}
            percent={group.profitLossPercent}
            currency={currency}
            partial={group.costCoverage === "partial"}
            estimated={group.costFxEstimated}
          />
        </TableCell>
        <TableCell className="p-1" onClick={(e) => e.stopPropagation()}>
          {single ? (
            <PositionRowMenu
              position={only.item}
              moveTargets={moveTargets(only.item)}
            />
          ) : (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={onOpen}
              aria-label={t("details")}
            >
              <PanelRightOpen className="h-4 w-4 rtl:-scale-x-100" />
            </Button>
          )}
        </TableCell>
      </TableRow>
      {expanded &&
        !single &&
        group.members.map((member) => (
          <TableRow key={member.item._id} className="bg-muted/30">
            <TableCell className="ps-6">
              <ProviderBadge position={member.item} />
            </TableCell>
            <TableCell>
              <div className="flex flex-col">
                <span className="text-sm">
                  {member.account.broker ??
                    providerLabel(member.account.provider)}
                </span>
                <span className="text-xs text-muted-foreground">
                  {member.account.account ?? t("noAccount")}
                  {member.item.owner && <> • {ownerName(member.item.owner)}</>}
                </span>
              </div>
            </TableCell>
            <TableCell className="text-end font-mono text-sm">
              {member.item.accountLevel
                ? "—"
                : formatQuantity(member.item.quantity)}
            </TableCell>
            <TableCell className="text-end text-sm">
              {formatCurrency(member.item.valueInBaseCurrency, currency)}
              {member.item.valuation && (
                <ValuationBadge
                  kind={member.item.valuation.kind}
                  className="ms-1"
                />
              )}
            </TableCell>
            <TableCell className="text-xs text-muted-foreground">
              {group.value > 0 &&
                t("ofHolding", {
                  share: formatPercent(
                    (member.item.valueInBaseCurrency / group.value) * 100,
                    false,
                    0,
                    1,
                  ),
                })}
            </TableCell>
            <TableCell className="text-end text-sm">
              <ProfitLoss
                value={member.item.unrealizedPL ?? null}
                percent={member.item.unrealizedPLPercent ?? null}
                currency={currency}
                estimated={member.item.costFxEstimated}
              />
            </TableCell>
            <TableCell className="p-1">
              <PositionRowMenu
                position={member.item}
                moveTargets={moveTargets(member.item)}
              />
            </TableCell>
          </TableRow>
        ))}
    </Fragment>
  );
}

/** The row's share of the page, as a bar and a percentage. */
function WeightBar({ weight, index }: { weight: number; index: number }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full"
          style={{
            width: `${Math.min(100, weight * 100)}%`,
            backgroundColor: allocationColor(index),
          }}
        />
      </div>
      <span className="w-12 text-end text-xs text-muted-foreground">
        {formatPercent(weight * 100, false, 1, 1)}
      </span>
    </div>
  );
}

function ProfitLoss({
  value,
  percent,
  currency,
  partial = false,
  estimated = false,
}: {
  value: number | null;
  percent: number | null;
  currency: InvestmentCurrency;
  partial?: boolean;
  /** Some cost is at today's exchange rate (costFxEstimated) */
  estimated?: boolean;
}) {
  const t = useTranslations("assets.subcategoryPage.holdings");
  const tPositions = useTranslations("dashboard.positions");
  if (value === null || value === 0) {
    return <span className="text-muted-foreground">—</span>;
  }
  const positive = value > 0;
  return (
    <div
      className={cn(
        "flex items-center justify-end gap-1",
        positive ? "text-green-500" : "text-red-500",
      )}
    >
      {positive ? (
        <TrendingUp className="h-3 w-3" />
      ) : (
        <TrendingDown className="h-3 w-3" />
      )}
      <span className="font-medium">
        {formatCurrency(value, currency, { showSign: true })}
      </span>
      {percent !== null && (
        <span className="text-xs">({formatPercent(percent, true)})</span>
      )}
      {estimated && (
        <span
          className="text-xs text-muted-foreground"
          title={tPositions("costFxEstimatedHint")}
        >
          {tPositions("costFxEstimated")}
        </span>
      )}
      {partial && (
        <span
          className="text-xs text-muted-foreground"
          title={t("partialProfitLossHint")}
        >
          {t("partialProfitLoss")}
        </span>
      )}
    </div>
  );
}
