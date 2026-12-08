"use client";

/**
 * A subcategory's own page (ENG-346): its name and description, a back
 * link to the category, the action that adds to it (connect a broker, or
 * add a manual asset) and metals-style tabs (MetalsPage). The tabs and
 * what each shows come from its SubcategoryPageConfig; the active tab is
 * in the URL (?tab=), so a tab can be linked to and survives a reload.
 */

import { useState, type ComponentType } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  ArrowLeft,
  History,
  LayoutDashboard,
  Link2,
  Plus,
  Wallet,
} from "lucide-react";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/shadcn/tabs";
import {
  PageHeader,
  type PageHeaderAction,
} from "@/components/atomic/molecules/investments";
import { ManualAssetDialog } from "@/components/atomic/molecules/manualAssets";
import { subcategoryLabel, useCategoryLabels } from "@/lib/config/categoryUI";
import {
  getSubcategoryPage,
  type SubcategoryPageConfig,
  type SubcategoryTabId,
} from "@/lib/config/subcategoryPages";
import { useSubcategorySummary } from "@/hooks/convex/subcategorySummary";
import { isManualAssetCategory } from "@/../services/portfolio/manualAssets";
import {
  SubcategoryHoldingsTab,
  SubcategoryOverviewTab,
  type SubcategoryTabProps,
} from "./SubcategoryTabs";
import { SubcategoryActivityTab } from "./SubcategoryActivityTab";

const TABS: Record<
  SubcategoryTabId,
  {
    icon: ComponentType<{ className?: string }>;
    Body: ComponentType<SubcategoryTabProps>;
  }
> = {
  overview: { icon: LayoutDashboard, Body: SubcategoryOverviewTab },
  holdings: { icon: Wallet, Body: SubcategoryHoldingsTab },
  activity: { icon: History, Body: SubcategoryActivityTab },
};

const BROKERS_ROUTE = "/integrations/brokers";

/** The ?tab= of the URL when it names one of the page's tabs. */
function useActiveTab(tabs: readonly SubcategoryTabId[]) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const requested = params.get("tab");
  const active = tabs.find((tab) => tab === requested) ?? tabs[0];

  const select = (tab: string) => {
    const next = new URLSearchParams(params);
    if (tab === tabs[0]) next.delete("tab");
    else next.set("tab", tab);
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  };
  return [active, select] as const;
}

/**
 * The page of a subcategory with a SubcategoryPageConfig; the route
 * checks it has one (getSubcategoryPage) and 404s otherwise. Takes the
 * slugs and looks the config up here, so the server route passes plain
 * strings to this client component.
 */
export function SubcategoryPage({
  category,
  slug,
}: {
  category: string;
  slug: string;
}) {
  const config = getSubcategoryPage(category, slug);
  if (!config) throw new Error(`No subcategory page for ${category}/${slug}`);
  return <SubcategoryPageView config={config} />;
}

function SubcategoryPageView({ config }: { config: SubcategoryPageConfig }) {
  const { category, slug, tabs } = config;
  const t = useTranslations("assets.subcategoryPage");
  const tAction = useTranslations("assets.actions");
  const tManual = useTranslations("assets.manualAssets");
  const labels = useCategoryLabels();
  const data = useSubcategorySummary(category, slug);
  const [activeTab, selectTab] = useActiveTab(tabs);
  const [adding, setAdding] = useState(false);

  const label = subcategoryLabel(category, slug);
  const manual = config.entry === "manual" && isManualAssetCategory(category);

  const actions: PageHeaderAction[] = [
    {
      label: labels.categoryName(category),
      href: `/assets/${category}`,
      icon: ArrowLeft,
      variant: "outline",
    },
    manual
      ? { label: tManual("add"), onClick: () => setAdding(true), icon: Plus }
      : { label: tAction("connectBroker"), href: BROKERS_ROUTE, icon: Link2 },
  ];

  return (
    <div className="container mx-auto py-6 space-y-6">
      <PageHeader
        title={label ? labels.name(label) : slug}
        subtitle={label ? labels.description(label) : ""}
        actions={actions}
      />

      <Tabs value={activeTab} onValueChange={selectTab} className="space-y-6">
        <TabsList>
          {tabs.map((tab) => {
            const Icon = TABS[tab].icon;
            return (
              <TabsTrigger key={tab} value={tab} className="gap-2">
                <Icon className="h-4 w-4" />
                {t(`tabs.${tab}`)}
              </TabsTrigger>
            );
          })}
        </TabsList>

        {tabs.map((tab) => {
          const { Body } = TABS[tab];
          return (
            <TabsContent key={tab} value={tab} className="space-y-6">
              <Body config={config} data={data} />
            </TabsContent>
          );
        })}
      </Tabs>

      {manual && (
        <ManualAssetDialog
          open={adding}
          onOpenChange={setAdding}
          category={category}
          subcategory={slug}
        />
      )}
    </div>
  );
}
