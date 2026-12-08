"use client";

/**
 * TerOverrideDialog
 *
 * Enter the TER of one ETF or fund (ENG-375): for a fund Yahoo reports no
 * TER for, or to correct Yahoo's. The TER is kept per security, across
 * syncs and brokers (convex/terOverrides.ts), and used instead of Yahoo's
 * on the Costs tab. A stored TER can be removed here, so Yahoo's (or
 * "unknown") applies again.
 */

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, RotateCcw } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/shadcn/dialog";
import { Button } from "@/components/ui/shadcn/button";
import { Input } from "@/components/ui/shadcn/input";
import { Label } from "@/components/ui/shadcn/label";
import { useClearTerOverride, useSetTerOverride } from "@/hooks/convex/terOverrides";
import { useErrorMessage } from "@/i18n/errors";
import { formatPercent } from "@/lib/utils/currency";
import {
  parseTypedPercent,
  typedPercentText,
} from "@/../services/i18n/typedAmount";
import { validateTer } from "@/../services/portfolio/fundCosts";

export interface TerOverrideDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The unified position's `_id` */
  holdingId: string;
  name: string;
  /** Yahoo's TER, when it has one (a fraction) */
  yahooTer: number | null;
  /** The TER the user entered before (a fraction) */
  userTer: number | null;
}

export function TerOverrideDialog(props: TerOverrideDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {/* Remounted on every open, so the form starts from the position */}
      {props.open && <TerOverrideForm {...props} />}
    </Dialog>
  );
}

function TerOverrideForm({
  onOpenChange,
  holdingId,
  name,
  yahooTer,
  userTer,
}: TerOverrideDialogProps) {
  const t = useTranslations("assets.subcategoryPage.costs.terDialog");
  const tActions = useTranslations("common.actions");
  const tErrors = useTranslations("common.errors");
  const errorMessage = useErrorMessage();
  const locale = useLocale();
  const setTer = useSetTerOverride();
  const clearTer = useClearTerOverride();

  const start = userTer ?? yahooTer;
  const [text, setText] = useState(() =>
    start === null ? "" : typedPercentText(start, locale),
  );
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  const ter = parseTypedPercent(text, locale) ?? Number.NaN;
  const invalid = validateTer(ter);

  const run = async (action: () => Promise<unknown>, done: string) => {
    setError(null);
    setIsPending(true);
    try {
      await action();
      toast.success(done);
      onOpenChange(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setIsPending(false);
    }
  };

  const handleSave = () => {
    if (invalid) {
      setError(tErrors(invalid));
      return;
    }
    return run(() => setTer({ holdingId, ter }), t("saved", { name }));
  };

  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description", { name })}</DialogDescription>
      </DialogHeader>

      <div className="grid gap-2">
        <Label htmlFor="ter-override">{t("label")}</Label>
        <div className="relative">
          <Input
            id="ter-override"
            inputMode="decimal"
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-invalid={text.trim() !== "" && invalid !== null}
            className="pe-8"
            autoFocus
          />
          <span className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-muted-foreground">
            {"%"}
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          {yahooTer !== null
            ? t("yahooHint", { ter: formatPercent(yahooTer * 100, false, 2, 3) })
            : t("noYahooHint")}
        </p>
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
      </div>

      <DialogFooter className="gap-2 sm:justify-between">
        {userTer !== null ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => run(() => clearTer({ holdingId }), t("cleared", { name }))}
            disabled={isPending}
          >
            <RotateCcw className="me-2 h-4 w-4" />
            {t("reset")}
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isPending}
          >
            {tActions("cancel")}
          </Button>
          <Button type="button" onClick={handleSave} disabled={isPending}>
            {isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {tActions("save")}
          </Button>
        </div>
      </DialogFooter>
    </DialogContent>
  );
}
