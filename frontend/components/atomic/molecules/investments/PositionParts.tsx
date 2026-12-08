"use client";

/**
 * Pieces of a positions-table row, shared by the unified positions table
 * (UnifiedPositionsTable) and the subcategory pages' grouped holdings
 * (SubcategoryHoldingsTable): the position as the table reads it, its
 * provider badge, its quantity and its row menu.
 */

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Briefcase, HandCoins, Landmark, PenLine, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/shadcn/badge";
import { cn } from "@/lib/utils";
import { isolateLtr } from "@/../services/i18n/bidi";
import type { FinancialProvider } from "@/lib/types/portfolio";
import {
  moveTargetSubcategories,
  type ClassificationTarget,
} from "@/lib/types/classification";
import {
  CategoryOverrideMenu,
  type MoveTarget,
} from "@/components/atomic/molecules/classification";
import {
  isInvestmentCategory,
  subcategoryLabel,
  useCategoryLabels,
} from "@/lib/config/categoryUI";
import { ManualAssetRowMenu } from "@/components/atomic/molecules/manualAssets";
import { valuationHoldingRef } from "@/hooks/convex/valuationOverrides";
import type { PositionValuation } from "@/convex/portfolio";
import type { Id } from "@/convex/_generated/dataModel";
import type { HoldingSource } from "@/../services/portfolio/aggregate";

// Position type returned from useUnifiedPositions
export interface UnifiedPositionData {
  id: string;
  _id: string;
  provider: FinancialProvider;
  source: HoldingSource;
  category: string;
  subcategory?: string;
  symbol: string;
  name: string;
  quantity: number;
  currentPrice?: number;
  /** Native amount (signed) */
  marketValue: number;
  currency: string;
  /** Value in the display currency (signed: a liability is negative) */
  valueInBaseCurrency: number;
  /** Cost basis in the display currency */
  costBasis?: number;
  unrealizedPL?: number;
  unrealizedPLPercent?: number;
  /** Cost (and P/L) at today's exchange rate: the trade dates are unknown */
  costFxEstimated?: boolean;
  lastSyncAt: number;
  /** When a provider last priced it (ms), absent for the user's own records */
  pricedAt?: number;
  metadata?: {
    accountId?: string;
    institutionName?: string;
    accountType?: string;
    subtype?: string;
    mask?: string;
    brokerName?: string;
    isin?: string;
    assetType?: string;
    accountName?: string;
    chain?: string;
    protocol?: string;
    providerName?: string;
    providerType?: string;
    contractAddress?: string;
    tokenId?: string;
    imageUrl?: string;
    /** A bank depot's number (source bankDepot) */
    depot?: string;
  };
  /** Set when the category can be changed (bank, broker, Bitpanda) */
  classification?: { target: ClassificationTarget; isManual: boolean };
  /** How a broker or Bitpanda price is known, and the user's override */
  valuation?: PositionValuation;
  /** Whose position it is, in a team workspace (convex/teamViews.ts) */
  owner?: { memberId?: string; displayName: string | null; isMe: boolean } | null;
  /** A bank account known only by its balance (a Plaid investment account) */
  accountLevel?: boolean;
}

const providerIcons: Record<FinancialProvider, React.ElementType> = {
  plaid: Landmark,
  snaptrade: Briefcase,
  bitpanda: HandCoins,
  manual: PenLine,
  paypal: Wallet,
};

const providerColors: Record<FinancialProvider, string> = {
  plaid: "bg-green-500/10 text-green-600 border-green-500/20",
  snaptrade: "bg-indigo-500/10 text-indigo-600 border-indigo-500/20",
  bitpanda: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20",
  manual: "bg-purple-500/10 text-purple-600 border-purple-500/20",
  paypal: "bg-sky-500/10 text-sky-600 border-sky-500/20",
};

/** The providers, in filter order */
export const PROVIDERS = Object.keys(providerIcons) as FinancialProvider[];

/** Whether a stored provider is still known (legacy data may not be) */
export function isProvider(value: string): value is FinancialProvider {
  return Object.hasOwn(providerIcons, value);
}

const providerRoutes: Record<FinancialProvider, string> = {
  plaid: "/integrations/banking",
  snaptrade: "/integrations/brokers",
  bitpanda: "/integrations/brokers",
  manual: "/assets/commodities/metals",
  paypal: "/integrations/banking",
};

/** A provider's name; an unknown stored provider as stored. */
export function useProviderLabel() {
  const t = useTranslations("dashboard.positions");
  return (provider: string) =>
    isProvider(provider) ? t(`providers.${provider}`) : provider;
}

/**
 * The provider's icon, linking to where the position is managed: its
 * integration, a loan's page, a manual asset's subcategory.
 */
export function ProviderBadge({
  position,
}: {
  position: Pick<
    UnifiedPositionData,
    "provider" | "source" | "id" | "category" | "subcategory"
  >;
}) {
  const providerLabel = useProviderLabel();
  // Defensive lookups: an unrecognized provider must never crash
  // the row (e.g. legacy data from a removed provider).
  const Icon = providerIcons[position.provider] ?? PenLine;
  // Manual entries: vault metals, loans and manual assets
  const providerRoute =
    position.source === "loan"
      ? `/liabilities/loans/${position.id}`
      : position.source === "manualAsset"
        ? `/assets/${position.category}/${position.subcategory}`
        : (providerRoutes[position.provider] ?? "/dashboard");
  return (
    <Link href={providerRoute}>
      <Badge
        variant="outline"
        className={cn(
          "flex items-center justify-center w-8 h-8 p-0",
          providerColors[position.provider] ?? "",
        )}
        title={providerLabel(position.provider)}
      >
        <Icon className="h-4 w-4" />
      </Badge>
    </Link>
  );
}

// Format quantity with appropriate precision, left to right in RTL too
export function formatQuantity(value: number | undefined | null): string {
  // If quantity is undefined, null, or 0, show dash
  if (value === undefined || value === null || value === 0) return "—";
  return isolateLtr(quantityText(value));
}

function quantityText(value: number): string {
  if (value >= 1000000) {
    return (value / 1000000).toFixed(2) + "M";
  }
  if (value >= 1000) {
    return (value / 1000).toFixed(2) + "K";
  }
  if (value < 0.000001) {
    return value.toExponential(2);
  }
  if (value < 1) {
    return value.toFixed(6);
  }
  // For whole numbers, show without decimals
  if (Number.isInteger(value)) {
    return value.toString();
  }
  return value.toFixed(2);
}

/** The row menu's price items, for a holding that can take an override. */
function valuationMenuItem(position: UnifiedPositionData) {
  const holding = valuationHoldingRef(position.source, position._id);
  if (!holding || !position.valuation?.canOverride) return undefined;
  return {
    holding,
    quantity: position.quantity,
    providerPrice: position.currentPrice,
    providerCurrency: position.currency,
    override: position.valuation.override,
  };
}

/** A stored subcategory slug's name; an unknown slug as stored. */
export function useSubcategoryName() {
  const labels = useCategoryLabels();
  return (category: string, slug: string) => {
    const label = isInvestmentCategory(category)
      ? subcategoryLabel(category, slug)
      : null;
    return label ? labels.name(label) : slug;
  };
}

/**
 * The sibling subcategories a row can be moved to in one step (ENG-381):
 * none for a row whose category cannot change (classification is absent
 * on another member's row).
 */
export function useMoveTargets() {
  const subcategoryName = useSubcategoryName();
  return (position: UnifiedPositionData): MoveTarget[] => {
    if (!position.classification) return [];
    const { category } = position;
    if (!isInvestmentCategory(category)) return [];
    return moveTargetSubcategories(
      position.classification.target,
      category,
      position.subcategory,
    ).map((subcategory) => ({
      category,
      subcategory,
      label: subcategoryName(category, subcategory),
    }));
  };
}

/**
 * Change category (or move to a sibling subcategory, on a subcategory
 * page); edit or delete a manual asset.
 */
export function PositionRowMenu({
  position,
  moveTargets,
}: {
  position: UnifiedPositionData;
  /** Offers "Move to" each (useMoveTargets); none when absent */
  moveTargets?: readonly MoveTarget[];
}) {
  return (
    <>
      {position.source === "manualAsset" && (
        <ManualAssetRowMenu
          assetId={position._id as Id<"manualAssets">}
          name={position.name}
        />
      )}
      {position.classification && (
        <CategoryOverrideMenu
          item={{
            target: position.classification.target,
            id: position._id,
          }}
          name={position.name}
          category={position.category}
          subcategory={position.subcategory}
          isManual={position.classification.isManual}
          valuation={valuationMenuItem(position)}
          moveTargets={moveTargets}
        />
      )}
    </>
  );
}
