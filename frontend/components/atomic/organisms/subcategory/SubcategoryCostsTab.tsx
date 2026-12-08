"use client";

/**
 * The Costs tab of a fund subcategory page (ENG-351): what the funds cost
 * per year at their TER, what that compounds to over 10/20/30 years
 * against a low-cost reference, and each position's TER, Acc/Dist and
 * fee. TERs come from Yahoo (convex/securityMetadata.ts) unless the user
 * entered their own (ENG-375, convex/terOverrides.ts), which wins; each
 * row says which. The maths is services/portfolio/fundCosts.ts. Amounts
 * are the positions' display currency values (useSubcategorySummary), so
 * every figure is in it.
 *
 * A fund without a known TER is marked "unknown" with an "Enter TER"
 * action and left out of the fees, never counted as free; the cards say
 * how much value is covered.
 * With `lookThrough` in the page config (ETFs), the look-through and
 * overlap section follows (EtfLookThroughSection, ENG-373).
 */

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Coins, PenLine, Percent, ShieldQuestion, TrendingDown } from "lucide-react";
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
import { Badge } from "@/components/ui/shadcn/badge";
import { Button } from "@/components/ui/shadcn/button";
import { Input } from "@/components/ui/shadcn/input";
import { Label } from "@/components/ui/shadcn/label";
import { Skeleton } from "@/components/ui/shadcn/skeleton";
import { formatCurrency, formatPercent, formatRate } from "@/lib/utils/currency";
import { usePositionMetadata } from "@/hooks/convex/securityMetadata";
import {
  DEFAULT_GROSS_RETURN,
  REFERENCE_TER,
  feeProjection,
  fundCostSummary,
  resolveTer,
  type TerSource,
} from "@/../services/portfolio/fundCosts";
import { TerOverrideDialog } from "@/components/atomic/molecules/fundCosts/TerOverrideDialog";
import type { SubcategoryPosition } from "@/hooks/convex/subcategorySummary";
import type { SubcategoryTabProps } from "./SubcategoryTabs";
import { EtfLookThroughSection } from "./EtfLookThroughSection";

/** The gross return a user can enter, in percent. */
const MIN_RETURN_PERCENT = -10;
const MAX_RETURN_PERCENT = 20;

/** A TER in percent with up to three decimals: "0.2%", "0.075%". */
const formatTer = (ter: number) => formatPercent(ter * 100, false, 2, 3);

/**
 * Whether the viewer can enter a TER for the position: their own, not
 * another team member's (a team row names its owner, convex/teamViews.ts).
 */
function isOwnPosition(position: SubcategoryPosition): boolean {
  const owner = "owner" in position ? (position.owner as { isMe: boolean } | null) : null;
  return owner?.isMe ?? true;
}

/** The position whose TER is being entered. */
interface TerTarget {
  holdingId: string;
  name: string;
  yahooTer: number | null;
  userTer: number | null;
}

function CostCard({
  title,
  icon: Icon,
  value,
  caption,
  isLoading,
}: {
  title: string;
  icon: typeof Coins;
  value: string;
  caption?: string;
  isLoading: boolean;
}) {
  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          <Icon className="h-4 w-4" />
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-9 w-32" />
        ) : (
          <>
            <span className="text-3xl font-bold">{value}</span>
            {caption && (
              <p className="text-xs text-muted-foreground mt-1">{caption}</p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function SubcategoryCostsTab({ config, data }: SubcategoryTabProps) {
  const t = useTranslations("assets.subcategoryPage.costs");
  const { byHoldingId, isLoading: metadataLoading } = usePositionMetadata();
  const { positions, currency } = data;
  const isLoading = data.isLoading || metadataLoading;
  const [returnInput, setReturnInput] = useState(
    String(+(DEFAULT_GROSS_RETURN * 100).toFixed(2)),
  );
  const parsedReturn = Number(returnInput);
  const returnValid =
    returnInput.trim() !== "" &&
    Number.isFinite(parsedReturn) &&
    parsedReturn >= MIN_RETURN_PERCENT &&
    parsedReturn <= MAX_RETURN_PERCENT;

  const [terTarget, setTerTarget] = useState<TerTarget | null>(null);

  const rows = useMemo(
    () =>
      positions
        .filter((p) => p.valueInBaseCurrency > 0)
        .map((p) => {
          const metadata = byHoldingId.get(p._id);
          return {
            position: p,
            metadata,
            resolved: resolveTer(metadata?.ter, metadata?.userTer),
          };
        }),
    [positions, byHoldingId],
  );
  const summary = useMemo(
    () =>
      fundCostSummary(
        rows.map(({ position, resolved }) => ({
          key: position._id,
          value: position.valueInBaseCurrency,
          ter: resolved.ter,
        })),
      ),
    [rows],
  );
  const projection = useMemo(
    () =>
      summary.weightedTer !== null && returnValid
        ? feeProjection({
            value: summary.coveredValue,
            ter: summary.weightedTer,
            grossReturn: parsedReturn / 100,
          })
        : [],
    [summary, parsedReturn, returnValid],
  );
  // The table in the summary's order: largest fee first, unknown TERs last
  const ordered = useMemo(() => {
    const byKey = new Map(rows.map((r) => [r.position._id, r]));
    return summary.positions.flatMap((cost) => {
      const row = byKey.get(cost.key);
      return row ? [{ ...row, cost }] : [];
    });
  }, [rows, summary]);

  const fees = (amount: number) => formatCurrency(amount, currency);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <CostCard
          title={t("yearlyFees")}
          icon={Coins}
          value={fees(summary.yearlyFees)}
          caption={t("yearlyFeesCaption")}
          isLoading={isLoading}
        />
        <CostCard
          title={t("weightedTer")}
          icon={Percent}
          value={summary.weightedTer !== null ? formatTer(summary.weightedTer) : t("unknown")}
          caption={t("referenceCaption", { ter: formatTer(REFERENCE_TER) })}
          isLoading={isLoading}
        />
        <CostCard
          title={t("coverage")}
          icon={ShieldQuestion}
          value={
            summary.coverage !== null
              ? formatPercent(summary.coverage * 100, false, 0, 0)
              : t("unknown")
          }
          caption={
            summary.unknown.count > 0
              ? t("unknownCaption", {
                  count: summary.unknown.count,
                  value: fees(summary.unknown.value),
                })
              : t("allKnown")
          }
          isLoading={isLoading}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <TrendingDown className="h-5 w-5" />
            {t("projection.title")}
          </CardTitle>
          <CardDescription>
            {t("projection.description", {
              value: fees(summary.coveredValue),
              reference: formatTer(REFERENCE_TER),
            })}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="max-w-xs space-y-1">
            <Label htmlFor="fund-costs-return">{t("projection.grossReturn")}</Label>
            <div className="relative">
              <Input
                id="fund-costs-return"
                type="number"
                min={MIN_RETURN_PERCENT}
                max={MAX_RETURN_PERCENT}
                step={0.5}
                value={returnInput}
                onChange={(e) => setReturnInput(e.target.value)}
                aria-invalid={!returnValid}
                className="pe-8"
              />
              <span className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-muted-foreground">
                %
              </span>
            </div>
            {!returnValid && (
              <p className="text-xs text-destructive">
                {t("projection.returnRange", {
                  min: formatRate(MIN_RETURN_PERCENT / 100),
                  max: formatRate(MAX_RETURN_PERCENT / 100),
                })}
              </p>
            )}
          </div>

          {isLoading ? (
            <Skeleton className="h-32 w-full" />
          ) : projection.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("projection.empty")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("projection.years")}</TableHead>
                  <TableHead className="text-end">{t("projection.atCurrent")}</TableHead>
                  <TableHead className="text-end">{t("projection.costDrag")}</TableHead>
                  <TableHead className="text-end">{t("projection.atReference")}</TableHead>
                  <TableHead className="text-end">{t("projection.savings")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {projection.map((p) => (
                  <TableRow key={p.years}>
                    <TableCell>{t("projection.yearsValue", { years: p.years })}</TableCell>
                    <TableCell className="text-end font-mono text-sm">
                      {fees(p.atCurrentTer)}
                    </TableCell>
                    <TableCell className="text-end font-mono text-sm text-red-600 dark:text-red-400">
                      {fees(-p.costDrag)}
                    </TableCell>
                    <TableCell className="text-end font-mono text-sm">
                      {fees(p.atReferenceTer)}
                    </TableCell>
                    <TableCell className="text-end font-mono text-sm">
                      {formatCurrency(p.savingsVsReference, currency, { showSign: true })}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p className="text-xs text-muted-foreground">{t("projection.assumptions")}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("table.title")}</CardTitle>
          <CardDescription>{t("table.description")}</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <Skeleton className="h-40 w-full" />
          ) : ordered.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("table.empty")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("table.position")}</TableHead>
                  <TableHead className="text-end">{t("table.value")}</TableHead>
                  <TableHead className="text-end">{t("table.ter")}</TableHead>
                  <TableHead>{t("table.distribution")}</TableHead>
                  <TableHead className="text-end">{t("table.yearlyFee")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ordered.map(({ position, metadata, resolved, cost }) => (
                  <TableRow key={position._id}>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="font-medium">{position.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {metadata?.family ?? position.symbol}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="text-end font-mono text-sm">
                      {fees(position.valueInBaseCurrency)}
                    </TableCell>
                    <TableCell className="text-end">
                      <TerCell
                        ter={cost.ter}
                        source={resolved.source}
                        editable={isOwnPosition(position)}
                        onEdit={() =>
                          setTerTarget({
                            holdingId: position._id,
                            name: position.name,
                            yahooTer: metadata?.ter ?? null,
                            userTer: metadata?.userTer ?? null,
                          })
                        }
                      />
                    </TableCell>
                    <TableCell>
                      {metadata?.distribution ? (
                        <Badge variant="secondary" className="text-xs">
                          {t(`distribution.${metadata.distribution}`)}
                        </Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">{t("unknown")}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-end font-mono text-sm">
                      {cost.yearlyFee !== null ? (
                        fees(cost.yearlyFee)
                      ) : (
                        <span className="text-muted-foreground">{t("unknown")}</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p className="mt-3 text-xs text-muted-foreground">{t("source")}</p>
        </CardContent>
      </Card>

      {config.lookThrough && (
        <EtfLookThroughSection
          positions={positions}
          metadata={byHoldingId}
          currency={currency}
          isLoading={isLoading}
        />
      )}

      {terTarget && (
        <TerOverrideDialog
          open
          onOpenChange={(open) => !open && setTerTarget(null)}
          {...terTarget}
        />
      )}
    </div>
  );
}

/**
 * A position's TER and where it is from, with the action that enters or
 * changes it: "Unknown" + "Enter TER" without one, the TER with a "Yours"
 * or "Yahoo" badge otherwise.
 */
function TerCell({
  ter,
  source,
  editable,
  onEdit,
}: {
  ter: number | null;
  source: TerSource | null;
  editable: boolean;
  onEdit: () => void;
}) {
  const t = useTranslations("assets.subcategoryPage.costs");
  if (ter === null || source === null) {
    return (
      <div className="flex items-center justify-end gap-2">
        <Badge variant="outline" className="border-dashed text-xs text-muted-foreground">
          {t("unknown")}
        </Badge>
        {editable && (
          <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={onEdit}>
            {t("enterTer")}
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="flex items-center justify-end gap-2">
      <Badge variant={source === "user" ? "default" : "secondary"} className="text-xs" title={t(`terSourceHint.${source}`)}>
        {t(`terSource.${source}`)}
      </Badge>
      <span className="font-mono text-sm">{formatTer(ter)}</span>
      {editable && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6"
          onClick={onEdit}
          aria-label={t("editTer")}
          title={t("editTer")}
        >
          <PenLine className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  );
}
