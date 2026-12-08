"use client";

/**
 * The drawer of one security on a subcategory page's Holdings tab
 * (ENG-382), in the metals vault's shell (DetailSlideOver): its value and
 * P/L across accounts, each position (account, provider, quantity, value,
 * last sync, where its cost comes from), what Yahoo says about it (TER,
 * distribution, sector) and its recent activity, the Activity tab's rows
 * (SubcategoryActivityTab TransactionRow) narrowed to the security.
 */

import { useMemo } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { UserRound } from "lucide-react";
import { Badge } from "@/components/ui/shadcn/badge";
import { Skeleton } from "@/components/ui/shadcn/skeleton";
import {
  ChangeIndicator,
  PriceDisplay,
  StaggerItem,
} from "@/components/atomic/atoms/metals";
import {
  DetailRow,
  DetailSection,
  DetailSlideOver,
} from "@/components/atomic/molecules/detailSlideOver";
import {
  PositionRowMenu,
  ProviderBadge,
  formatQuantity,
  useMoveTargets,
  useProviderLabel,
  type UnifiedPositionData,
} from "@/components/atomic/molecules/investments/PositionParts";
import { ValuationBadge } from "@/components/atomic/molecules/valuation";
import type { DisplayActivityRow } from "@/hooks/convex/activity";
import type { PositionMetadata } from "@/hooks/convex/securityMetadata";
import type { InvestmentCurrency } from "@/lib/types/investments";
import { formatCurrency, formatPercent } from "@/lib/utils/currency";
import { isolateLtr } from "@/../services/i18n/bidi";
import { inMajorUnits } from "@/../services/finance/currency";
import {
  groupActivity,
  type HoldingGroup,
  type HoldingMember,
} from "@/../services/portfolio/holdingGroups";
import { TransactionRow } from "./SubcategoryActivityTab";

/** How many of the security's latest transactions the drawer lists */
const RECENT_ACTIVITY = 10;

/** A TER in percent with up to three decimals: "0.2%", "0.075%". */
const formatTer = (ter: number) => formatPercent(ter * 100, false, 2, 3);

export function HoldingDetailSlideOver({
  group,
  onClose,
  currency,
  metadata,
  activity,
  activityLoading,
}: {
  group: HoldingGroup<UnifiedPositionData> | null;
  onClose: () => void;
  currency: InvestmentCurrency;
  /** Yahoo metadata by unified position `_id` (usePositionMetadata) */
  metadata: ReadonlyMap<string, PositionMetadata>;
  /**
   * The subcategory's transactions, newest first (useEquitiesActivity);
   * null on a page whose activity is not transactions (manual valuations)
   */
  activity: readonly DisplayActivityRow[] | null;
  activityLoading: boolean;
}) {
  const t = useTranslations("assets.subcategoryPage.holdings");

  const recent = useMemo(
    () =>
      group && activity
        ? groupActivity(activity, group).slice(0, RECENT_ACTIVITY)
        : [],
    [activity, group],
  );

  if (!group) return null;

  const info = group.members
    .map((m) => metadata.get(m.item._id))
    .find((row) => row !== undefined);
  const identifiers = [group.symbol, group.isin].filter(
    (id, i, all): id is string => !!id && all.indexOf(id) === i,
  );

  return (
    <DetailSlideOver
      isOpen
      onClose={onClose}
      title={group.name}
      subtitle={
        identifiers.length > 0 ? isolateLtr(identifiers.join(" · ")) : undefined
      }
      badge={
        <Badge variant="secondary">
          {formatPercent(group.weight * 100, false, 1, 1)}
        </Badge>
      }
    >
      <StaggerItem>
        <div className="mt-6 p-4 rounded-lg bg-muted/50">
          <div className="text-sm text-muted-foreground mb-1">
            {t("drawer.value")}
          </div>
          <PriceDisplay
            value={group.value}
            currency={currency}
            size="xl"
            className="font-bold"
          />
          {group.profitLoss !== null && (
            <div className="mt-2">
              <ChangeIndicator
                value={group.profitLoss}
                percentage={group.profitLossPercent ?? undefined}
                currency={currency}
                size="md"
              />
              <span className="text-sm text-muted-foreground ms-2">
                {group.costCoverage === "partial"
                  ? t("drawer.profitLossPartial")
                  : t("drawer.profitLoss")}
              </span>
            </div>
          )}
          <div className="mt-2 text-sm text-muted-foreground">
            {t("drawer.summary", {
              quantity: formatQuantity(group.quantity),
              count: group.members.length,
            })}
          </div>
        </div>
      </StaggerItem>

      <DetailSection title={t("drawer.positions")} separated={false}>
        <div className="space-y-3 pt-6">
          {group.members.map((member) => (
            <MemberCard
              key={member.item._id}
              member={member}
              currency={currency}
            />
          ))}
        </div>
      </DetailSection>

      {info && <MetadataSection info={info} />}

      {activity && (
        <DetailSection title={t("drawer.activity")}>
          {activityLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : recent.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("drawer.noActivity")}
            </p>
          ) : (
            <div className="-mx-4 divide-y">
              {recent.map((row) => (
                <TransactionRow
                  key={row.id}
                  row={row}
                  currency={currency}
                  compact
                />
              ))}
            </div>
          )}
          {!activityLoading && recent.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {t("drawer.activityHint", { count: RECENT_ACTIVITY })}
            </p>
          )}
        </DetailSection>
      )}
    </DetailSlideOver>
  );
}

/** One position: where it is held, how much, and how its cost is known. */
function MemberCard({
  member,
  currency,
}: {
  member: HoldingMember<UnifiedPositionData>;
  currency: InvestmentCurrency;
}) {
  const t = useTranslations("assets.subcategoryPage.holdings");
  const tTeams = useTranslations("teams");
  const providerLabel = useProviderLabel();
  const moveTargets = useMoveTargets();
  const format = useFormatter();
  const { item: position, account, costSource } = member;
  // As stored: "GBp" pence are in pounds, never foreign to a GBP display
  const foreign =
    inMajorUnits(0, position.currency).currency !== currency.toUpperCase();
  const synced = position.lastSyncAt;

  return (
    <div className="rounded-lg border p-3 space-y-3">
      <div className="flex items-start gap-3">
        <ProviderBadge position={position} />
        <div className="flex-1 min-w-0">
          <div className="font-medium truncate">
            {account.broker ?? providerLabel(position.provider)}
          </div>
          <div className="text-xs text-muted-foreground truncate">
            {account.account ?? t("noAccount")}
          </div>
          {position.owner && (
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              <UserRound
                className="h-3 w-3"
                aria-label={tTeams("workspace.owner")}
              />
              {position.owner.isMe
                ? tTeams("team.you")
                : (position.owner.displayName ?? tTeams("team.unnamed"))}
            </div>
          )}
        </div>
        <div className="text-end">
          <div className="font-medium">
            {formatCurrency(position.valueInBaseCurrency, currency)}
            {position.valuation && (
              <ValuationBadge kind={position.valuation.kind} className="ms-1" />
            )}
          </div>
          {foreign && (
            <div className="text-xs text-muted-foreground">
              {formatCurrency(position.marketValue, position.currency)}
            </div>
          )}
        </div>
        <PositionRowMenu
          position={position}
          moveTargets={moveTargets(position)}
        />
      </div>
      <div className="grid grid-cols-2 gap-3 text-sm">
        <DetailRow label={t("drawer.quantity")}>
          <span className="font-medium">
            {position.accountLevel ? "—" : formatQuantity(position.quantity)}
          </span>
        </DetailRow>
        <DetailRow label={t("drawer.cost")}>
          <span className="font-medium">
            {position.costBasis !== undefined
              ? formatCurrency(position.costBasis, currency)
              : "—"}
          </span>
        </DetailRow>
        <DetailRow label={t("drawer.costSource")}>
          <span className="font-medium">{t(`costSource.${costSource}`)}</span>
        </DetailRow>
        <DetailRow label={t("drawer.lastSync")}>
          <span className="font-medium">
            {synced ? format.dateTime(new Date(synced), "full") : "—"}
          </span>
        </DetailRow>
      </div>
    </div>
  );
}

/** What Yahoo says about the security, the fields it knows. */
function MetadataSection({ info }: { info: PositionMetadata }) {
  const t = useTranslations("assets.subcategoryPage.holdings");
  const tCosts = useTranslations("assets.subcategoryPage.costs");
  const rows: { label: string; value: string }[] = [];
  if (info.ter !== undefined)
    rows.push({ label: t("drawer.ter"), value: formatTer(info.ter) });
  if (info.distribution) {
    rows.push({
      label: t("drawer.distribution"),
      value: tCosts(`distribution.${info.distribution}`),
    });
  }
  if (info.family) rows.push({ label: t("drawer.family"), value: info.family });
  if (info.sector) rows.push({ label: t("drawer.sector"), value: info.sector });
  if (info.industry)
    rows.push({ label: t("drawer.industry"), value: info.industry });
  if (info.country)
    rows.push({ label: t("drawer.country"), value: info.country });
  if (rows.length === 0) return null;

  return (
    <DetailSection title={t("drawer.details")}>
      <div className="grid grid-cols-2 gap-4">
        {rows.map((row) => (
          <DetailRow key={row.label} label={row.label}>
            <span className="font-medium">{row.value}</span>
          </DetailRow>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {t("drawer.metadataSource")}
      </p>
    </DetailSection>
  );
}
