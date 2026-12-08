"use client";

/**
 * A row of insight cards (services/portfolio/insights.ts): one short
 * alert per insight, warnings in amber, information in the muted tone.
 * Generic: it translates each insight's message key under
 * assets.subcategoryPage.insights, with its money arguments (`amounts`)
 * formatted in `currency`, and knows nothing of the rules or the page. Renders nothing without insights, so a page with nothing to say
 * shows no row.
 */

import { AlertTriangle, Info } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { Card, CardContent } from "@/components/ui/shadcn/card";
import { formatCurrency } from "@/lib/utils/currency";
import type { InvestmentCurrency } from "@/lib/types/investments";
import type { Insight } from "@/../services/portfolio/insights";

const SEVERITY_STYLE: Record<
  Insight["severity"],
  { icon: typeof Info; card: string; iconClass: string }
> = {
  warning: {
    icon: AlertTriangle,
    card: "border-amber-500/40 bg-amber-500/5",
    iconClass: "text-amber-600 dark:text-amber-400",
  },
  info: {
    icon: Info,
    card: "",
    iconClass: "text-muted-foreground",
  },
};

/** The message arguments: the values, and each amount as money. */
function messageValues(insight: Insight, currency: InvestmentCurrency) {
  const amounts = Object.fromEntries(
    Object.entries(insight.amounts ?? {}).map(([name, amount]) => [
      name,
      formatCurrency(amount, currency, { fractionDigits: 0 }),
    ]),
  );
  return { ...insight.values, ...amounts };
}

export function InsightsRow({
  insights,
  currency,
}: {
  insights: readonly Insight[];
  /** The currency the positions' values (and so the amounts) are in */
  currency: InvestmentCurrency;
}) {
  const t = useTranslations("assets.subcategoryPage.insights");
  if (insights.length === 0) return null;

  return (
    <section
      aria-label={t("label")}
      className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3"
    >
      {insights.map((insight) => {
        const style = SEVERITY_STYLE[insight.severity];
        const Icon = style.icon;
        return (
          <Card
            key={`${insight.id}-${insight.messageKey}`}
            role={insight.severity === "warning" ? "alert" : "status"}
            className={cn("h-full", style.card)}
          >
            <CardContent className="flex items-start gap-3 p-4">
              <Icon
                className={cn("mt-0.5 h-4 w-4 shrink-0", style.iconClass)}
                aria-hidden
              />
              <p className="text-sm">
                {t(insight.messageKey, messageValues(insight, currency))}
              </p>
            </CardContent>
          </Card>
        );
      })}
    </section>
  );
}
