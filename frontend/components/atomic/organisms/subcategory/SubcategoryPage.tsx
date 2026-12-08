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
  CalendarClock,
  Coins,
  History,
  Landmark,
  LayoutDashboard,
  Link2,
  PieChart,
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
  type SubcategoryTypeTab,
} from "@/lib/config/subcategoryPages";
import { useSubcategorySummary } from "@/hooks/convex/subcategorySummary";
import { useWorkspace } from "@/providers/workspaceProvider";
import { isManualAssetCategory } from "@/../services/portfolio/manualAssets";
import {
  SubcategoryCapitalTab,
  SubcategoryHoldingsTab,
  SubcategoryOverviewTab,
  type SubcategoryTabProps,
} from "./SubcategoryTabs";
import { SubcategoryCostsTab } from "./SubcategoryCostsTab";
import { SubcategoryActivityTab } from "./SubcategoryActivityTab";
import {
  SubcategoryConcentrationTab,
  SubcategoryExpiryTab,
} from "./SubcategoryTypeTabs";

interface TabView {
  icon: ComponentType<{ className?: string }>;
  Body: ComponentType<SubcategoryTabProps>;
}

const TABS: Record<Exclude<SubcategoryTabId, "analysis">, TabView> = {
  overview: { icon: LayoutDashboard, Body: SubcategoryOverviewTab },
  holdings: { icon: Wallet, Body: SubcategoryHoldingsTab },
  activity: { icon: History, Body: SubcategoryActivityTab },
};

/**
 * What the "analysis" tab is, by the page's typeTab (ENG-350); its label
 * is assets.subcategoryPage.<typeTab>.tab.
 */
const TYPE_TABS: Record<SubcategoryTypeTab, TabView> = {
  concentration: { icon: PieChart, Body: SubcategoryConcentrationTab },
  expiry: { icon: CalendarClock, Body: SubcategoryExpiryTab },
  costs: { icon: Coins, Body: SubcategoryCostsTab },
  capital: { icon: Landmark, Body: SubcategoryCapitalTab },
};

/** A tab as shown: the "analysis" tab resolved to its typeTab's view. */
interface ResolvedTab extends TabView {
  id: SubcategoryTabId;
  /** Under assets.subcategoryPage */
  labelKey: `tabs.${keyof typeof TABS}` | `${SubcategoryTypeTab}.tab`;
}

/**
 * The tabs a page shows, in its config's order; an "analysis" tab only
 * when the config names its typeTab.
 */
function pageTabs(config: SubcategoryPageConfig): ResolvedTab[] {
  return config.tabs.flatMap((id): ResolvedTab[] => {
    if (id !== "analysis") return [{ id, labelKey: `tabs.${id}`, ...TABS[id] }];
    const { typeTab } = config;
    return typeTab
      ? [{ id, labelKey: `${typeTab}.tab`, ...TYPE_TABS[typeTab] }]
      : [];
  });
}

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
  const { category, slug } = config;
  const tabs = pageTabs(config);
  const t = useTranslations("assets.subcategoryPage");
  const tAction = useTranslations("assets.actions");
  const tManual = useTranslations("assets.manualAssets");
  const labels = useCategoryLabels();
  const data = useSubcategorySummary(category, slug);
  const [activeTab, selectTab] = useActiveTab(tabs.map((tab) => tab.id));
  const [adding, setAdding] = useState(false);
  // A team workspace is a read-only aggregate: nothing to add or connect
  const { team } = useWorkspace();

  const label = subcategoryLabel(category, slug);
  const manual = config.entry === "manual" && isManualAssetCategory(category);

  const actions: PageHeaderAction[] = [
    {
      label: labels.categoryName(category),
      href: `/assets/${category}`,
      icon: ArrowLeft,
      iconClassName: "rtl:-scale-x-100",
      variant: "outline",
    },
    ...(team
      ? []
      : [
          manual
            ? { label: tManual("add"), onClick: () => setAdding(true), icon: Plus }
            : { label: tAction("connectBroker"), href: BROKERS_ROUTE, icon: Link2 },
        ]),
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
          {tabs.map(({ id, icon: Icon, labelKey }) => (
            <TabsTrigger key={id} value={id} className="gap-2">
              <Icon className="h-4 w-4" />
              {t(labelKey)}
            </TabsTrigger>
          ))}
        </TabsList>

        {tabs.map(({ id, Body }) => (
          <TabsContent key={id} value={id} className="space-y-6">
            <Body config={config} data={data} />
          </TabsContent>
        ))}
      </Tabs>

      {manual && !team && (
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
