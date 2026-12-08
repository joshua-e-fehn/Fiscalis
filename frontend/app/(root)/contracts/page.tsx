"use client";

import * as React from "react";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Briefcase,
  Building,
  CalendarClock,
  CalendarDays,
  Check,
  Code2,
  Dumbbell,
  FileText,
  GitMerge,
  Heart,
  Home,
  Info,
  Landmark,
  Link2,
  List,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  Scissors,
  Shield,
  Sparkles,
  TrainFront,
  Trash2,
  TrendingUp,
  Tv,
  Wifi,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import {
  Bar,
  BarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Id } from "@/convex/_generated/dataModel";
import { PageHeader } from "@/components/atomic/molecules/investments";
import { Badge } from "@/components/ui/shadcn/badge";
import { Button } from "@/components/ui/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/shadcn/card";
import { Checkbox } from "@/components/ui/shadcn/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/shadcn/dialog";
import { Input } from "@/components/ui/shadcn/input";
import { Label } from "@/components/ui/shadcn/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/shadcn/select";
import { Skeleton } from "@/components/ui/shadcn/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/shadcn/tabs";
import { Textarea } from "@/components/ui/shadcn/textarea";
import {
  useConfirmContract,
  useContractDetail,
  useContracts,
  useContractsSummary,
  useContractSuggestions,
  useCreateManualContract,
  useDeleteManualContract,
  useDismissContract,
  useLinkContractLoan,
  useMarkContractCancelled,
  useMergeContracts,
  useRequestContractRedetect,
  useRestoreContract,
  useSplitContractTransactions,
  useUnlinkContractLoan,
  useUpdateContractOverrides,
} from "@/hooks/convex/contracts";
import { useDisplayCurrency } from "@/hooks/convex/displayCurrency";
import { usePlaidItems } from "@/hooks/convex/banking";
import { HistoryRelinkModal } from "@/components/atomic/organisms/historyRelinkModal";
import { needsHistoryRelink } from "@/../services/banking/transactionSync";
import { formatCurrency } from "@/lib/utils/currency";
import { computeCancellationDeadline } from "@/../services/contracts/events";
import {
  CONTRACT_CADENCES,
  CONTRACT_CATEGORIES,
  type ContractCadence,
  type ContractCategory,
  type ContractDirection,
  type ContractLifecycleState,
} from "@/../services/contracts/types";

const KNOWN_REASON_KEYS = new Set([
  "stable_cadence",
  "exact_amount",
  "price_changed",
  "fx_drift",
  "variable_amount",
  "known_merchant",
  "sepa_mandate",
  "only_2_charges",
  "possible_annual",
  "single_charge",
  "p2p_rent_candidate",
  "off_cycle_noise",
  "manual",
  "learned_user_boost",
  "learned_user_penalty",
  "learned_community_boost",
  "learned_community_penalty",
]);

type ReasonKey =
  | "stable_cadence"
  | "exact_amount"
  | "price_changed"
  | "fx_drift"
  | "variable_amount"
  | "known_merchant"
  | "sepa_mandate"
  | "only_2_charges"
  | "possible_annual"
  | "single_charge"
  | "p2p_rent_candidate"
  | "off_cycle_noise"
  | "manual";

const CATEGORY_ICON: Record<
  ContractCategory,
  { icon: LucideIcon; className: string }
> = {
  subscriptions: {
    icon: Tv,
    className: "bg-violet-500/10 text-violet-600 dark:text-violet-400",
  },
  utilities: {
    icon: Zap,
    className: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
  },
  insurance: {
    icon: Shield,
    className: "bg-sky-500/10 text-sky-600 dark:text-sky-400",
  },
  housing: {
    icon: Home,
    className: "bg-orange-500/10 text-orange-600 dark:text-orange-400",
  },
  telecom: {
    icon: Wifi,
    className: "bg-cyan-500/10 text-cyan-600 dark:text-cyan-400",
  },
  software: {
    icon: Code2,
    className: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400",
  },
  memberships: {
    icon: Dumbbell,
    className: "bg-rose-500/10 text-rose-600 dark:text-rose-400",
  },
  loans: {
    icon: Landmark,
    className: "bg-slate-500/10 text-slate-600 dark:text-slate-300",
  },
  transport: {
    icon: TrainFront,
    className: "bg-teal-500/10 text-teal-600 dark:text-teal-400",
  },
  public_fees: {
    icon: Building,
    className: "bg-stone-500/10 text-stone-600 dark:text-stone-300",
  },
  charity: {
    icon: Heart,
    className: "bg-pink-500/10 text-pink-600 dark:text-pink-400",
  },
  salary: {
    icon: Briefcase,
    className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  retainer: {
    icon: Receipt,
    className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  rental_income: {
    icon: Home,
    className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  other: {
    icon: FileText,
    className: "bg-muted text-muted-foreground",
  },
};

const NO_LOAN_VALUE = "__none__";

export default function ContractsPage() {
  const t = useTranslations("contracts");
  const contracts = useContracts();
  const summary = useContractsSummary();
  const suggestions = useContractSuggestions();
  const { currency: displayCurrency, fromEur, isLoading: isRateLoading } =
    useDisplayCurrency();

  const confirmContract = useConfirmContract();
  const dismissContract = useDismissContract();
  const restoreContract = useRestoreContract();
  const updateOverrides = useUpdateContractOverrides();
  const markCancelled = useMarkContractCancelled();
  const createManual = useCreateManualContract();
  const deleteManual = useDeleteManualContract();
  const requestRedetect = useRequestContractRedetect();
  const mergeContracts = useMergeContracts();
  const splitTransactions = useSplitContractTransactions();
  const linkLoan = useLinkContractLoan();
  const unlinkLoan = useUnlinkContractLoan();

  const [viewMode, setViewMode] = useState<"list" | "upcoming">("list");
  const [directionTab, setDirectionTab] = useState<"all" | "expense" | "income">(
    "all",
  );
  const [statusFilter, setStatusFilter] = useState<
    "active" | "ended" | "dismissed"
  >("active");
  const [isScanning, setIsScanning] = useState(false);
  const autoScanTriggered = React.useRef(false);
  const [selectedId, setSelectedId] = useState<Id<"contracts"> | null>(null);
  const [manualOpen, setManualOpen] = useState(false);

  const selectedDetail = useContractDetail(selectedId);

  // Detail dialog state
  const [editName, setEditName] = useState("");
  const [editCategory, setEditCategory] = useState<ContractCategory>("other");
  const [editCadence, setEditCadence] = useState<ContractCadence>("monthly");
  const [editAmount, setEditAmount] = useState("");
  const [editNoticeDays, setEditNoticeDays] = useState("");
  const [editEndDate, setEditEndDate] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [mergeTargetId, setMergeTargetId] = useState<string>("");
  const [selectedTxnIds, setSelectedTxnIds] = useState<
    Id<"contractTransactions">[]
  >([]);

  const [relinkModalOpen, setRelinkModalOpen] = useState(false);
  const plaidItems = usePlaidItems();
  const affectedHistoryCount = useMemo(
    () =>
      (plaidItems ?? []).filter((item) =>
        needsHistoryRelink(item.transactionsDaysRequested),
      ).length,
    [plaidItems],
  );
  const tHistory = useTranslations("integrations.banking.historyRelink");

  // Manual create state
  const [newDirection, setNewDirection] = useState<ContractDirection>("expense");
  const [newName, setNewName] = useState("");
  const [newCategory, setNewCategory] =
    useState<ContractCategory>("subscriptions");
  const [newCadence, setNewCadence] = useState<ContractCadence>("monthly");
  const [newAmount, setNewAmount] = useState("");
  const [newCurrency, setNewCurrency] = useState("EUR");
  const [newNextDate, setNewNextDate] = useState("");
  const [newNoticeDays, setNewNoticeDays] = useState("");
  const [newEndDate, setNewEndDate] = useState("");
  const [newNotes, setNewNotes] = useState("");
  const [creatingManual, setCreatingManual] = useState(false);

  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);

  // Automatically run initial detection once for existing users who already
  // have historic Plaid/PayPal transactions before visiting /contracts.
  React.useEffect(() => {
    if (
      summary &&
      summary.hasBankOrPaypal &&
      summary.lastRunAt === null &&
      !autoScanTriggered.current
    ) {
      autoScanTriggered.current = true;
      setIsScanning(true);
      void requestRedetect({}).finally(() => {
        setTimeout(() => setIsScanning(false), 800);
      });
    }
  }, [summary, requestRedetect]);

  const isLoading =
    contracts === undefined || summary === undefined || isRateLoading;

  const detailContract = selectedDetail?.contract;
  React.useEffect(() => {
    if (!detailContract) return;
    setEditName(detailContract.resolvedDisplayName);
    setEditCategory(detailContract.resolvedCategory);
    setEditCadence(detailContract.resolvedCadence);
    setEditAmount(String(detailContract.resolvedExpectedAmount));
    setEditNoticeDays(
      detailContract.overrides?.noticePeriodDays !== undefined
        ? String(detailContract.overrides.noticePeriodDays)
        : "",
    );
    setEditEndDate(detailContract.overrides?.contractEndDate ?? "");
    setEditNotes(detailContract.overrides?.notes ?? "");
    setMergeTargetId("");
    setSelectedTxnIds([]);
  }, [detailContract]);

  const formatReasons = (reasons: string[]) =>
    reasons
      .map((r) =>
        KNOWN_REASON_KEYS.has(r) ? t(`reasons.${r as ReasonKey}`) : r,
      )
      .join(" · ");

  const renderLifecycleBadge = (state: ContractLifecycleState) => {
    const label = t(`lifecycle.${state}`);
    switch (state) {
      case "active":
        return <Badge variant="secondary">{label}</Badge>;
      case "overdue":
        return (
          <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30">
            {label}
          </Badge>
        );
      case "stale":
        return (
          <Badge className="bg-yellow-500/15 text-yellow-700 dark:text-yellow-300 border-yellow-500/30">
            {label}
          </Badge>
        );
      default:
        return <Badge variant="outline">{label}</Badge>;
    }
  };

  const renderCategoryIcon = (category: ContractCategory) => {
    const cfg = CATEGORY_ICON[category] ?? CATEGORY_ICON.other;
    const Icon = cfg.icon;
    return (
      <div
        className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg ${cfg.className}`}
      >
        <Icon className="h-4 w-4" />
      </div>
    );
  };

  const { reviewItems, filteredContracts, upcomingEvents } = useMemo(() => {
    if (!contracts) {
      return { reviewItems: [], filteredContracts: [], upcomingEvents: [] };
    }

    const review = contracts.filter(
      (c) => c.userStatus === "unreviewed" && c.confidenceTier === "review",
    );

    const main = contracts.filter((c) => {
      if (directionTab !== "all" && c.direction !== directionTab) return false;
      if (statusFilter === "dismissed") return c.userStatus === "dismissed";
      if (c.userStatus === "dismissed") return false;
      if (c.userStatus === "unreviewed" && c.confidenceTier === "review") {
        return false;
      }
      if (statusFilter === "ended") {
        return (
          c.resolvedLifecycleState === "ended" ||
          c.resolvedLifecycleState === "paused"
        );
      }
      return (
        c.resolvedLifecycleState === "active" ||
        c.resolvedLifecycleState === "overdue" ||
        c.resolvedLifecycleState === "stale" ||
        c.resolvedLifecycleState === "candidate"
      );
    });

    const events: Array<{
      id: string;
      contractId: Id<"contracts">;
      date: string;
      kind: "charge" | "deadline";
      name: string;
      category: ContractCategory;
      direction: ContractDirection;
      amount?: number;
      currency?: string;
      daysLeft?: number;
    }> = [];

    for (const c of contracts) {
      if (c.userStatus === "dismissed" || c.resolvedLifecycleState === "ended") {
        continue;
      }
      if (c.userStatus === "unreviewed" && c.confidenceTier === "review") {
        continue;
      }
      if (c.resolvedNextExpectedDate) {
        events.push({
          id: `charge:${c._id}`,
          contractId: c._id,
          date: c.resolvedNextExpectedDate,
          kind: "charge",
          name: c.resolvedDisplayName,
          category: c.resolvedCategory,
          direction: c.direction,
          amount: c.resolvedExpectedAmount,
          currency: c.currency,
        });
      }
      const dl = computeCancellationDeadline(
        c.overrides?.contractEndDate,
        c.overrides?.noticePeriodDays,
        todayIso,
      );
      if (dl && dl.daysUntilDeadline >= 0) {
        events.push({
          id: `deadline:${c._id}`,
          contractId: c._id,
          date: dl.deadlineIso,
          kind: "deadline",
          name: c.resolvedDisplayName,
          category: c.resolvedCategory,
          direction: c.direction,
          daysLeft: dl.daysUntilDeadline,
        });
      }
    }
    events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

    return { reviewItems: review, filteredContracts: main, upcomingEvents: events };
  }, [contracts, directionTab, statusFilter, todayIso]);

  const totalSuggestions =
    (suggestions?.mergeSuggestions.length ?? 0) +
    (suggestions?.loanLinkSuggestions.length ?? 0);

  const mergeableCandidates = useMemo(() => {
    if (!contracts || !detailContract) return [];
    return contracts.filter(
      (c) =>
        c._id !== detailContract._id &&
        c.userStatus !== "dismissed" &&
        c.direction === detailContract.direction &&
        c.currency.toUpperCase() === detailContract.currency.toUpperCase(),
    );
  }, [contracts, detailContract]);

  const handleRescan = async () => {
    setIsScanning(true);
    try {
      await requestRedetect({});
    } finally {
      setTimeout(() => setIsScanning(false), 800);
    }
  };

  const handleSaveEdit = async () => {
    if (!selectedId) return;
    const parsedAmt = Number(editAmount);
    const parsedNotice = editNoticeDays.trim()
      ? Number(editNoticeDays)
      : undefined;
    setSavingEdit(true);
    try {
      await updateOverrides({
        contractId: selectedId,
        overrides: {
          displayName: editName.trim() || undefined,
          category: editCategory,
          cadence: editCadence,
          expectedAmount:
            Number.isFinite(parsedAmt) && parsedAmt > 0 ? parsedAmt : undefined,
          noticePeriodDays:
            parsedNotice !== undefined &&
            Number.isFinite(parsedNotice) &&
            parsedNotice >= 0
              ? parsedNotice
              : undefined,
          contractEndDate: editEndDate.trim() || undefined,
          notes: editNotes.trim() || undefined,
        },
      });
      setSelectedId(null);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedAmt = Number(newAmount);
    if (!newName.trim() || !Number.isFinite(parsedAmt) || parsedAmt <= 0) return;
    const parsedNotice = newNoticeDays.trim() ? Number(newNoticeDays) : undefined;
    setCreatingManual(true);
    try {
      await createManual({
        direction: newDirection,
        displayName: newName.trim(),
        category: newCategory,
        cadence: newCadence,
        expectedAmount: parsedAmt,
        currency: newCurrency.trim().toUpperCase() || "EUR",
        nextExpectedDate: newNextDate.trim() || undefined,
        noticePeriodDays:
          parsedNotice !== undefined &&
          Number.isFinite(parsedNotice) &&
          parsedNotice >= 0
            ? parsedNotice
            : undefined,
        contractEndDate: newEndDate.trim() || undefined,
        notes: newNotes.trim() || undefined,
      });
      setNewName("");
      setNewAmount("");
      setNewNextDate("");
      setNewNoticeDays("");
      setNewEndDate("");
      setNewNotes("");
      setManualOpen(false);
    } finally {
      setCreatingManual(false);
    }
  };

  const toggleTxnSelection = (id: Id<"contractTransactions">) => {
    setSelectedTxnIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const chartData = useMemo(() => {
    if (!selectedDetail) return [];
    return [...selectedDetail.transactions]
      .reverse()
      .map((txn) => ({
        date: txn.date.slice(0, 7),
        fullDate: txn.date,
        amount: txn.amount,
      }));
  }, [selectedDetail]);

  return (
    <div className="container mx-auto py-6 space-y-6">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actionsLoading={isLoading}
        actions={[
          {
            label: t("actions.rescan"),
            onClick: handleRescan,
            variant: "outline" as const,
            icon: RefreshCw,
            isLoading: isScanning,
            loadingLabel: t("actions.scanning"),
          },
          {
            label: t("actions.addContract"),
            onClick: () => setManualOpen(true),
            variant: "default" as const,
            icon: Plus,
          },
        ]}
      />

      {/* KPI Strip */}
      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <Card key={i}>
              <CardHeader className="pb-2">
                <Skeleton className="h-4 w-28" />
              </CardHeader>
              <CardContent>
                <Skeleton className="h-8 w-32 mb-2" />
                <Skeleton className="h-3 w-24" />
              </CardContent>
            </Card>
          ))}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                {t("kpis.monthlyOutgoing")}
              </CardTitle>
              <div className="flex h-8 w-8 items-center justify-center rounded-md bg-rose-500/10 text-rose-600 dark:text-rose-400">
                <ArrowUpRight className="h-4 w-4" />
              </div>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold tracking-tight">
                {formatCurrency(
                  fromEur(summary?.monthlyOutgoingEur ?? 0),
                  displayCurrency,
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                {t("kpis.monthlyOutgoingSub", {
                  count: summary?.activeExpenseCount ?? 0,
                  annual: formatCurrency(
                    fromEur((summary?.monthlyOutgoingEur ?? 0) * 12),
                    displayCurrency,
                  ),
                })}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                {t("kpis.monthlyIncome")}
              </CardTitle>
              <div className="flex h-8 w-8 items-center justify-center rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                <ArrowDownLeft className="h-4 w-4" />
              </div>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold tracking-tight text-emerald-600 dark:text-emerald-400">
                {formatCurrency(
                  fromEur(summary?.monthlyIncomeEur ?? 0),
                  displayCurrency,
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                {t("kpis.monthlyIncomeSub", {
                  count: summary?.activeIncomeCount ?? 0,
                })}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                {t("kpis.netCashflow")}
              </CardTitle>
              <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary/10 text-primary">
                <TrendingUp className="h-4 w-4" />
              </div>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold tracking-tight">
                {formatCurrency(
                  fromEur(summary?.netMonthlyEur ?? 0),
                  displayCurrency,
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                {t("kpis.netCashflowSub")}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                {t("kpis.upcomingAndReview")}
              </CardTitle>
              <div className="flex h-8 w-8 items-center justify-center rounded-md bg-amber-500/10 text-amber-600 dark:text-amber-400">
                <CalendarClock className="h-4 w-4" />
              </div>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold tracking-tight">
                {t("kpis.dueIn30d", {
                  count: summary?.upcoming30DaysCount ?? 0,
                })}
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                {t("kpis.awaitingReview", {
                  count: summary?.reviewCount ?? 0,
                })}
              </p>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Coverage / Health Notices */}
      {!isLoading && summary && !summary.hasBankOrPaypal && (
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center justify-center py-12 text-center gap-3">
            <FileText className="h-10 w-10 text-muted-foreground" />
            <h3 className="text-lg font-semibold">
              {t("empty.noSourceTitle")}
            </h3>
            <p className="text-sm text-muted-foreground max-w-md">
              {t("empty.noSourceDescription")}
            </p>
            <div className="flex gap-2 mt-2">
              <Button asChild>
                <Link href="/integrations/banking">
                  {t("actions.connectBanking")}
                </Link>
              </Button>
              <Button variant="outline" onClick={() => setManualOpen(true)}>
                {t("actions.addManually")}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {!isLoading &&
        summary &&
        summary.hasBankOrPaypal &&
        (affectedHistoryCount > 0 ||
          (summary.historyDays > 0 && summary.historyDays < 90)) && (
          <div className="flex flex-col gap-3 rounded-lg border border-blue-200 bg-blue-50/50 p-3 text-sm sm:flex-row sm:items-center sm:justify-between dark:border-blue-900 dark:bg-blue-950/20">
            <div className="flex items-start gap-2.5">
              <Info className="h-4 w-4 text-blue-600 dark:text-blue-400 mt-0.5 flex-shrink-0" />
              <p className="text-muted-foreground">
                {affectedHistoryCount > 0
                  ? tHistory("bannerNotice", { count: affectedHistoryCount })
                  : t("notices.shortHistory", { days: summary.historyDays })}
              </p>
            </div>
            {affectedHistoryCount > 0 && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setRelinkModalOpen(true)}
              >
                {tHistory("openModalAction")}
              </Button>
            )}
          </div>
        )}

      <HistoryRelinkModal
        open={relinkModalOpen}
        onOpenChange={setRelinkModalOpen}
      />

      {!isLoading && summary && summary.itemsNeedingReauth > 0 && (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-yellow-200 bg-yellow-50/50 p-3 text-sm dark:border-yellow-900 dark:bg-yellow-950/20">
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 text-yellow-600 dark:text-yellow-400 mt-0.5 flex-shrink-0" />
            <p className="text-muted-foreground">
              {t("notices.reauthNeeded", { count: summary.itemsNeedingReauth })}
            </p>
          </div>
          <Button asChild size="sm" variant="outline">
            <Link href="/integrations/banking">
              {t("actions.reconnectNow")}
            </Link>
          </Button>
        </div>
      )}

      {/* Smart 1-Click Suggestions (Merge & Loan Linking) */}
      {!isLoading && totalSuggestions > 0 && suggestions && (
        <Card className="border-blue-200/80 dark:border-blue-900/60">
          <CardHeader className="pb-3">
            <div className="flex items-center gap-2">
              <GitMerge className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <CardTitle className="text-base">
                {t("suggestions.title", { count: totalSuggestions })}
              </CardTitle>
            </div>
            <CardDescription>{t("suggestions.description")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {suggestions.mergeSuggestions.map((m) => (
              <div
                key={`${m.primaryId}:${m.secondaryId}`}
                className="flex flex-col gap-2 rounded-lg border bg-card p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-center gap-2.5 text-sm">
                  <GitMerge className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                  <span>
                    {t("suggestions.mergeLabel", {
                      primary: m.primaryName,
                      secondary: m.secondaryName,
                    })}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    mergeContracts({
                      primaryId: m.primaryId as Id<"contracts">,
                      secondaryId: m.secondaryId as Id<"contracts">,
                    })
                  }
                >
                  <GitMerge className="h-3.5 w-3.5 me-1.5" />
                  {t("suggestions.mergeAction")}
                </Button>
              </div>
            ))}
            {suggestions.loanLinkSuggestions.map((l) => (
              <div
                key={`${l.contractId}:${l.loanId}`}
                className="flex flex-col gap-2 rounded-lg border bg-card p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-center gap-2.5 text-sm">
                  <Link2 className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                  <span>
                    {t("suggestions.loanLabel", {
                      contract: l.contractName,
                      loan: l.loanName,
                    })}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    linkLoan({
                      contractId: l.contractId as Id<"contracts">,
                      loanId: l.loanId as Id<"loans">,
                    })
                  }
                >
                  <Link2 className="h-3.5 w-3.5 me-1.5" />
                  {t("suggestions.loanAction")}
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Needs Review Inbox */}
      {!isLoading && reviewItems.length > 0 && (
        <Card className="border-amber-200 dark:border-amber-900/60">
          <CardHeader className="pb-3">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              <CardTitle className="text-base">
                {t("review.title", { count: reviewItems.length })}
              </CardTitle>
            </div>
            <CardDescription>{t("review.description")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {reviewItems.map((item) => (
              <div
                key={item._id}
                className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div
                  className="flex items-start gap-3 cursor-pointer flex-1 min-w-0"
                  onClick={() => setSelectedId(item._id)}
                >
                  {renderCategoryIcon(item.resolvedCategory)}
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium truncate">
                        {item.resolvedDisplayName}
                      </span>
                      <Badge variant="outline">
                        {t(`category.${item.resolvedCategory}`)}
                      </Badge>
                      <Badge variant="secondary">
                        {t(`cadence.${item.resolvedCadence}`)}
                      </Badge>
                      {item.direction === "income" && (
                        <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30">
                          {t("badges.income")}
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {`${t("row.charges", { count: item.occurrenceCount })} · ${formatReasons(item.confidenceReasons)}`}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-end">
                    <div className="font-semibold">
                      {formatCurrency(
                        item.resolvedExpectedAmount,
                        item.currency,
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {t("review.perCycle")}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="default"
                      onClick={() => confirmContract({ contractId: item._id })}
                    >
                      <Check className="h-4 w-4 me-1" />
                      {t("actions.confirm")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => dismissContract({ contractId: item._id })}
                    >
                      <X className="h-4 w-4 me-1" />
                      {t("actions.dismiss")}
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Main Card: List vs Upcoming Calendar */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border p-0.5 bg-muted/40">
                <Button
                  size="sm"
                  variant={viewMode === "list" ? "secondary" : "ghost"}
                  onClick={() => setViewMode("list")}
                >
                  <List className="h-4 w-4 me-1.5" />
                  {t("view.list")}
                </Button>
                <Button
                  size="sm"
                  variant={viewMode === "upcoming" ? "secondary" : "ghost"}
                  onClick={() => setViewMode("upcoming")}
                >
                  <CalendarDays className="h-4 w-4 me-1.5" />
                  {t("view.upcoming")}
                </Button>
              </div>

              {viewMode === "list" && (
                <Tabs
                  value={directionTab}
                  onValueChange={(v) =>
                    setDirectionTab(v as "all" | "expense" | "income")
                  }
                >
                  <TabsList>
                    <TabsTrigger value="expense">
                      {t("tabs.expense")}
                    </TabsTrigger>
                    <TabsTrigger value="income">{t("tabs.income")}</TabsTrigger>
                    <TabsTrigger value="all">{t("tabs.all")}</TabsTrigger>
                  </TabsList>
                </Tabs>
              )}
            </div>

            {viewMode === "list" && (
              <div className="flex items-center gap-1.5">
                {(["active", "ended", "dismissed"] as const).map((st) => (
                  <Button
                    key={st}
                    size="sm"
                    variant={statusFilter === st ? "secondary" : "ghost"}
                    onClick={() => setStatusFilter(st)}
                  >
                    {t(`tabs.${st}`)}
                  </Button>
                ))}
              </div>
            )}
          </div>
        </CardHeader>

        <CardContent>
          {isLoading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-16 w-full rounded-lg" />
              ))}
            </div>
          ) : viewMode === "upcoming" ? (
            upcomingEvents.length === 0 ? (
              <div className="py-10 text-center text-sm text-muted-foreground">
                {t("upcoming.empty")}
              </div>
            ) : (
              <div className="divide-y">
                {upcomingEvents.map((ev) => (
                  <div
                    key={ev.id}
                    onClick={() => setSelectedId(ev.contractId)}
                    className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between cursor-pointer hover:bg-muted/40 rounded-md px-2 -mx-2 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="font-mono text-xs px-2 py-1 rounded bg-muted text-muted-foreground flex-shrink-0">
                        {ev.date}
                      </span>
                      {renderCategoryIcon(ev.category)}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium truncate">
                            {ev.name}
                          </span>
                          {ev.kind === "deadline" ? (
                            <Badge className="bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30">
                              {t("upcoming.deadlineKind")}
                            </Badge>
                          ) : (
                            <Badge variant="outline">
                              {t("upcoming.chargeKind")}
                            </Badge>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="text-end font-semibold">
                      {ev.kind === "deadline" && ev.daysLeft !== undefined ? (
                        <span className="text-sm text-rose-600 dark:text-rose-400">
                          {t("upcoming.deadlineCountdown", {
                            days: ev.daysLeft,
                          })}
                        </span>
                      ) : ev.amount !== undefined && ev.currency ? (
                        <span>
                          {`${ev.direction === "income" ? "+" : ""}${formatCurrency(ev.amount, ev.currency)}`}
                        </span>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : filteredContracts.length === 0 ? (
            <div className="py-10 text-center text-sm text-muted-foreground">
              {t("empty.noContractsInView")}
            </div>
          ) : (
            <div className="divide-y">
              {filteredContracts.map((c) => {
                const metaParts: string[] = [t(`cadence.${c.resolvedCadence}`)];
                if (c.resolvedNextExpectedDate) {
                  metaParts.push(
                    t("row.nextExpected", { date: c.resolvedNextExpectedDate }),
                  );
                }
                if (c.overrides?.contractEndDate) {
                  metaParts.push(
                    t("row.endsOn", { date: c.overrides.contractEndDate }),
                  );
                }
                metaParts.push(
                  c.occurrenceCount > 0
                    ? t("row.charges", { count: c.occurrenceCount })
                    : t("row.manual"),
                );

                const monthlyFormatted =
                  c.monthlyEquivalentEur !== undefined
                    ? formatCurrency(
                        fromEur(c.monthlyEquivalentEur),
                        displayCurrency,
                      )
                    : formatCurrency(c.resolvedMonthlyEquivalent, c.currency);

                const deadline = computeCancellationDeadline(
                  c.overrides?.contractEndDate,
                  c.overrides?.noticePeriodDays,
                  todayIso,
                );

                return (
                  <div
                    key={c._id}
                    onClick={() => setSelectedId(c._id)}
                    className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-center sm:justify-between cursor-pointer hover:bg-muted/40 rounded-md px-2 -mx-2 transition-colors"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      {renderCategoryIcon(c.resolvedCategory)}
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium truncate">
                            {c.resolvedDisplayName}
                          </span>
                          <Badge variant="outline">
                            {t(`category.${c.resolvedCategory}`)}
                          </Badge>
                          {renderLifecycleBadge(c.resolvedLifecycleState)}
                          {c.direction === "income" && (
                            <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30">
                              {t("badges.income")}
                            </Badge>
                          )}
                          {c.linkedLoanId && (
                            <Link
                              href={`/liabilities/loans/${c.linkedLoanId}`}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <Badge className="bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30 hover:bg-indigo-500/25">
                                <Link2 className="h-3 w-3 me-1" />
                                {t("badges.linkedLoan")}
                              </Badge>
                            </Link>
                          )}
                          {c.amountModel === "stepped" && c.previousAmount && (
                            <Badge className="bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30">
                              {t("badges.priceChanged", {
                                previous: formatCurrency(
                                  c.previousAmount,
                                  c.currency,
                                ),
                              })}
                            </Badge>
                          )}
                          {deadline &&
                          deadline.daysUntilDeadline >= 0 &&
                          deadline.daysUntilDeadline <= 30 ? (
                            <Badge className="bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30">
                              {t("badges.deadlineSoon", {
                                date: deadline.deadlineIso,
                              })}
                            </Badge>
                          ) : (
                            c.overrides?.noticePeriodDays !== undefined && (
                              <Badge variant="outline">
                                {t("badges.noticeDays", {
                                  days: c.overrides.noticePeriodDays,
                                })}
                              </Badge>
                            )
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {metaParts.join(" · ")}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-4">
                      <div className="text-end">
                        <div className="font-semibold">
                          {`${c.direction === "income" ? "+" : ""}${formatCurrency(c.resolvedExpectedAmount, c.currency)}`}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {t("row.perMonth", { amount: monthlyFormatted })}
                        </div>
                      </div>
                      {statusFilter === "dismissed" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={(e) => {
                            e.stopPropagation();
                            restoreContract({ contractId: c._id });
                          }}
                        >
                          <RotateCcw className="h-3.5 w-3.5 me-1" />
                          {t("actions.restore")}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Contract Detail, Edit, Loan Link, Merge & Split Dialog */}
      <Dialog
        open={selectedId !== null}
        onOpenChange={(open) => !open && setSelectedId(null)}
      >
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          {!detailContract ? (
            <div className="py-8">
              <Skeleton className="h-6 w-48 mb-4" />
              <Skeleton className="h-32 w-full" />
            </div>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2.5">
                  {renderCategoryIcon(detailContract.resolvedCategory)}
                  <span>{detailContract.resolvedDisplayName}</span>
                  {renderLifecycleBadge(detailContract.resolvedLifecycleState)}
                </DialogTitle>
                <DialogDescription>
                  {formatReasons(detailContract.confidenceReasons)}
                </DialogDescription>
              </DialogHeader>

              {chartData.length > 0 && (
                <div className="h-44 w-full mt-2">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chartData}>
                      <XAxis dataKey="date" fontSize={12} />
                      <YAxis fontSize={12} width={52} />
                      <Tooltip
                        formatter={(val) =>
                          formatCurrency(Number(val), detailContract.currency)
                        }
                      />
                      <Bar
                        dataKey="amount"
                        fill="hsl(var(--primary))"
                        radius={[4, 4, 0, 0]}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2 pt-2">
                <div className="space-y-1">
                  <Label htmlFor="edit-name">{t("detail.displayName")}</Label>
                  <Input
                    id="edit-name"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="edit-amount">
                    {t("detail.expectedAmount", {
                      currency: detailContract.currency,
                    })}
                  </Label>
                  <Input
                    id="edit-amount"
                    type="number"
                    step="0.01"
                    value={editAmount}
                    onChange={(e) => setEditAmount(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label>{t("detail.category")}</Label>
                  <Select
                    value={editCategory}
                    onValueChange={(v) => setEditCategory(v as ContractCategory)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CONTRACT_CATEGORIES.map((cat) => (
                        <SelectItem key={cat} value={cat}>
                          {t(`category.${cat}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>{t("detail.cadence")}</Label>
                  <Select
                    value={editCadence}
                    onValueChange={(v) => setEditCadence(v as ContractCadence)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CONTRACT_CADENCES.map((cad) => (
                        <SelectItem key={cad} value={cad}>
                          {t(`cadence.${cad}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="edit-notice">
                    {t("detail.noticePeriod")}
                  </Label>
                  <Input
                    id="edit-notice"
                    type="number"
                    min="0"
                    placeholder={t("detail.noticePlaceholder")}
                    value={editNoticeDays}
                    onChange={(e) => setEditNoticeDays(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="edit-end-date">
                    {t("detail.contractEndDate")}
                  </Label>
                  <Input
                    id="edit-end-date"
                    type="date"
                    value={editEndDate}
                    onChange={(e) => setEditEndDate(e.target.value)}
                  />
                </div>

                {/* Loan Link Picker */}
                {detailContract.direction === "expense" &&
                  suggestions &&
                  suggestions.activeLoans.length > 0 && (
                    <div className="space-y-1 sm:col-span-2">
                      <Label>{t("detail.loanLinkLabel")}</Label>
                      <Select
                        value={detailContract.linkedLoanId ?? NO_LOAN_VALUE}
                        onValueChange={async (val) => {
                          if (val === NO_LOAN_VALUE) {
                            await unlinkLoan({ contractId: detailContract._id });
                          } else {
                            await linkLoan({
                              contractId: detailContract._id,
                              loanId: val as Id<"loans">,
                            });
                          }
                        }}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_LOAN_VALUE}>
                            {t("detail.noLoan")}
                          </SelectItem>
                          {suggestions.activeLoans.map((loan) => (
                            <SelectItem key={loan._id} value={loan._id}>
                              {`${loan.name}${loan.lender ? ` (${loan.lender})` : ""}`}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                {/* Merge with another contract */}
                {mergeableCandidates.length > 0 && (
                  <div className="space-y-1 sm:col-span-2">
                    <Label>{t("detail.mergeWithLabel")}</Label>
                    <div className="flex gap-2">
                      <Select
                        value={mergeTargetId}
                        onValueChange={setMergeTargetId}
                      >
                        <SelectTrigger className="flex-1">
                          <SelectValue
                            placeholder={t("detail.mergeSelectPlaceholder")}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {mergeableCandidates.map((cand) => (
                            <SelectItem key={cand._id} value={cand._id}>
                              {`${cand.resolvedDisplayName} (${formatCurrency(cand.resolvedExpectedAmount, cand.currency)})`}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!mergeTargetId}
                        onClick={async () => {
                          if (!mergeTargetId) return;
                          await mergeContracts({
                            primaryId: detailContract._id,
                            secondaryId: mergeTargetId as Id<"contracts">,
                          });
                          setMergeTargetId("");
                        }}
                      >
                        <GitMerge className="h-4 w-4 me-1.5" />
                        {t("detail.mergeButton")}
                      </Button>
                    </div>
                  </div>
                )}

                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="edit-notes">{t("detail.notes")}</Label>
                  <Textarea
                    id="edit-notes"
                    rows={2}
                    placeholder={t("detail.notesPlaceholder")}
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                  />
                </div>
              </div>

              {/* Matched Transactions with Split selection */}
              {selectedDetail && selectedDetail.transactions.length > 0 && (
                <div className="space-y-2 pt-2">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-medium">
                      {t("detail.matchedTransactions", {
                        count: selectedDetail.transactions.length,
                      })}
                    </h4>
                    {selectedTxnIds.length > 0 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                          await splitTransactions({
                            sourceContractId: detailContract._id,
                            txnIds: selectedTxnIds,
                          });
                          setSelectedTxnIds([]);
                        }}
                      >
                        <Scissors className="h-3.5 w-3.5 me-1.5" />
                        {t("detail.splitSelected", {
                          count: selectedTxnIds.length,
                        })}
                      </Button>
                    )}
                  </div>
                  <div className="max-h-40 overflow-y-auto rounded-md border divide-y text-sm">
                    {selectedDetail.transactions.map((txn) => (
                      <div
                        key={txn._id}
                        className="flex items-center justify-between px-3 py-1.5"
                      >
                        <div className="flex items-center gap-2.5">
                          <Checkbox
                            checked={selectedTxnIds.includes(txn._id)}
                            onCheckedChange={() => toggleTxnSelection(txn._id)}
                          />
                          <span className="font-mono text-xs text-muted-foreground">
                            {txn.date}
                          </span>
                          {txn.role !== "charge" && (
                            <Badge variant="outline" className="text-xs">
                              {txn.role}
                            </Badge>
                          )}
                        </div>
                        <span className="font-medium">
                          {formatCurrency(txn.amount, detailContract.currency)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <DialogFooter className="flex-wrap gap-2 sm:justify-between">
                <div className="flex flex-wrap gap-2">
                  {detailContract.source === "manual" ? (
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={async () => {
                        await deleteManual({ contractId: detailContract._id });
                        setSelectedId(null);
                      }}
                    >
                      <Trash2 className="h-4 w-4 me-1" />
                      {t("actions.delete")}
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        await dismissContract({
                          contractId: detailContract._id,
                        });
                        setSelectedId(null);
                      }}
                    >
                      {t("actions.notAContract")}
                    </Button>
                  )}
                  {detailContract.resolvedLifecycleState === "ended" ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        await restoreContract({
                          contractId: detailContract._id,
                        });
                        setSelectedId(null);
                      }}
                    >
                      {t("actions.restoreActive")}
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        await markCancelled({ contractId: detailContract._id });
                        setSelectedId(null);
                      }}
                    >
                      {t("actions.markCancelled")}
                    </Button>
                  )}
                </div>
                <Button onClick={handleSaveEdit} disabled={savingEdit}>
                  {savingEdit ? t("actions.saving") : t("actions.saveChanges")}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Add Manual Contract Dialog */}
      <Dialog open={manualOpen} onOpenChange={setManualOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("manualDialog.title")}</DialogTitle>
            <DialogDescription>
              {t("manualDialog.description")}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateManual} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label>{t("manualDialog.direction")}</Label>
                <Select
                  value={newDirection}
                  onValueChange={(v) => setNewDirection(v as ContractDirection)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="expense">
                      {t("manualDialog.expense")}
                    </SelectItem>
                    <SelectItem value="income">
                      {t("manualDialog.income")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>{t("manualDialog.category")}</Label>
                <Select
                  value={newCategory}
                  onValueChange={(v) => setNewCategory(v as ContractCategory)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CONTRACT_CATEGORIES.map((cat) => (
                      <SelectItem key={cat} value={cat}>
                        {t(`category.${cat}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="new-name">{t("manualDialog.name")}</Label>
                <Input
                  id="new-name"
                  required
                  placeholder={t("manualDialog.namePlaceholder")}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="new-amount">{t("manualDialog.amount")}</Label>
                <Input
                  id="new-amount"
                  type="number"
                  step="0.01"
                  required
                  placeholder="14.99"
                  value={newAmount}
                  onChange={(e) => setNewAmount(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="new-currency">
                  {t("manualDialog.currency")}
                </Label>
                <Input
                  id="new-currency"
                  value={newCurrency}
                  onChange={(e) => setNewCurrency(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>{t("manualDialog.cadence")}</Label>
                <Select
                  value={newCadence}
                  onValueChange={(v) => setNewCadence(v as ContractCadence)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CONTRACT_CADENCES.map((cad) => (
                      <SelectItem key={cad} value={cad}>
                        {t(`cadence.${cad}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="new-next">
                  {t("manualDialog.nextExpectedDate")}
                </Label>
                <Input
                  id="new-next"
                  type="date"
                  value={newNextDate}
                  onChange={(e) => setNewNextDate(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="new-notice">
                  {t("manualDialog.noticePeriod")}
                </Label>
                <Input
                  id="new-notice"
                  type="number"
                  min="0"
                  placeholder="30"
                  value={newNoticeDays}
                  onChange={(e) => setNewNoticeDays(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="new-end">
                  {t("manualDialog.contractEndDate")}
                </Label>
                <Input
                  id="new-end"
                  type="date"
                  value={newEndDate}
                  onChange={(e) => setNewEndDate(e.target.value)}
                />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="new-notes">{t("manualDialog.notes")}</Label>
                <Textarea
                  id="new-notes"
                  rows={2}
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                />
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setManualOpen(false)}
              >
                {t("actions.cancel")}
              </Button>
              <Button type="submit" disabled={creatingManual}>
                {creatingManual
                  ? t("actions.adding")
                  : t("actions.addContract")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
