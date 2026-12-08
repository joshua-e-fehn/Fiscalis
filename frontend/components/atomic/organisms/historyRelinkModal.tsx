"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { CheckCircle2, History, Landmark } from "lucide-react";
import { usePlaidItems } from "@/hooks/convex";
import { needsHistoryRelink } from "@/../services/banking/transactionSync";
import { PlaidLinkButton } from "@/components/atomic/atoms/plaidLinkButton";
import { Badge } from "@/components/ui/shadcn/badge";
import { Button } from "@/components/ui/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/shadcn/dialog";

const SESSION_DISMISS_KEY = "fiscalis:history-relink-modal-dismissed";

function readSessionDismissed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(SESSION_DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

interface UpgradedEntry {
  itemId: string;
  institutionName: string;
}

interface HistoryRelinkModalProps {
  /** Optional controlled open state (e.g. from a manual trigger button) */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * Automatic 24-month history backfill modal for legacy Plaid bank connections.
 *
 * Pops up once per browser session when the user has one or more Plaid items
 * linked before 730-day history was requested, listing every affected bank
 * with a direct 1-click Plaid replacement flow.
 */
export function HistoryRelinkModal({
  open: controlledOpen,
  onOpenChange,
}: HistoryRelinkModalProps = {}) {
  const t = useTranslations("integrations.banking.historyRelink");
  const items = usePlaidItems();
  const [dismissed, setDismissed] = useState<boolean>(readSessionDismissed);
  const [upgradedEntries, setUpgradedEntries] = useState<UpgradedEntry[]>([]);
  const [plaidLinkActive, setPlaidLinkActive] = useState(false);

  const affectedItems = useMemo(() => {
    if (!items) return [];
    return items.filter((item) =>
      needsHistoryRelink(item.transactionsDaysRequested),
    );
  }, [items]);

  const hasContent = affectedItems.length > 0 || upgradedEntries.length > 0;
  const isOpen = Boolean(controlledOpen) || (!dismissed && hasContent);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setDismissed(true);
      if (typeof window !== "undefined") {
        try {
          window.sessionStorage.setItem(SESSION_DISMISS_KEY, "1");
        } catch {
          // Ignore storage errors in restricted contexts
        }
      }
    }
    onOpenChange?.(next);
  };

  if (!isOpen && !hasContent) {
    return null;
  }

  const totalCount = affectedItems.length + upgradedEntries.length;
  const remainingCount = affectedItems.length;
  const allUpgraded = remainingCount === 0 && upgradedEntries.length > 0;

  return (
    <>
      {isOpen && !plaidLinkActive && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-40 bg-black/80"
          onClick={() => handleOpenChange(false)}
        />
      )}
      <Dialog open={isOpen} onOpenChange={handleOpenChange} modal={false}>
        <DialogContent
          className={
            plaidLinkActive
              ? "sm:max-w-lg opacity-0 pointer-events-none"
              : "sm:max-w-lg"
          }
          onInteractOutside={(e) => {
            if (plaidLinkActive) e.preventDefault();
          }}
          onPointerDownOutside={(e) => {
            if (plaidLinkActive) e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            if (plaidLinkActive) e.preventDefault();
          }}
        >
        <DialogHeader>
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400">
              <History className="h-5 w-5" />
            </div>
            <div>
              <DialogTitle>{t("modalTitle")}</DialogTitle>
              {totalCount > 0 && (
                <p className="text-xs text-muted-foreground mt-0.5">
                  {allUpgraded
                    ? t("allDoneProgress", { count: totalCount })
                    : t("remainingProgress", {
                        remaining: remainingCount,
                        total: totalCount,
                      })}
                </p>
              )}
            </div>
          </div>
          <DialogDescription className="pt-2">
            {t("modalDescription")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2.5 py-2 max-h-[50vh] overflow-y-auto">
          {affectedItems.map((item) => {
            const name = item.institutionName || t("defaultBankName");
            return (
              <div
                key={item.itemId}
                className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                    <Landmark className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{name}</p>
                    <p className="text-xs text-muted-foreground">
                      {item.transactionsEarliestDate
                        ? t("historySince", {
                            date: item.transactionsEarliestDate,
                          })
                        : t("limitedHistory")}
                    </p>
                  </div>
                </div>
                <PlaidLinkButton
                  replacingItemId={item.itemId}
                  buttonText={t("action")}
                  showIcon={false}
                  variant="default"
                  size="sm"
                  onLinkOpenChange={setPlaidLinkActive}
                  onConnected={() => {
                    setPlaidLinkActive(false);
                    setUpgradedEntries((prev) =>
                      prev.some((e) => e.itemId === item.itemId)
                        ? prev
                        : [...prev, { itemId: item.itemId, institutionName: name }],
                    );
                  }}
                />
              </div>
            );
          })}

          {upgradedEntries.map((entry) => (
            <div
              key={entry.itemId}
              className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50/40 p-3 dark:border-emerald-900/60 dark:bg-emerald-950/20"
            >
              <div className="flex items-center gap-3 min-w-0">
                <CheckCircle2 className="h-5 w-5 flex-shrink-0 text-emerald-600 dark:text-emerald-400" />
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">
                    {entry.institutionName}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t("upgradedSyncing")}
                  </p>
                </div>
              </div>
              <Badge
                variant="outline"
                className="border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
              >
                {t("upgradedBadge")}
              </Badge>
            </div>
          ))}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant={allUpgraded ? "default" : "outline"}
            onClick={() => handleOpenChange(false)}
          >
            {allUpgraded ? t("done") : t("later")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}
