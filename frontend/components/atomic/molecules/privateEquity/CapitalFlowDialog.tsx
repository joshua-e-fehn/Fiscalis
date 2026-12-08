"use client";

/**
 * CapitalFlowDialog
 *
 * Adds or edits one cash flow of a private-equity capital account
 * (convex/manualAssets.ts addCapitalFlow / updateCapitalFlow): a capital
 * call or a distribution, its date, amount and currency (the asset's by
 * default). Laid out like ManualAssetDialog and checked with the server's
 * rule (services/portfolio/privateEquity.ts validateCapitalFlow) before it
 * is sent.
 */

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/shadcn/select";
import type { Id } from "@/convex/_generated/dataModel";
import {
  useAddCapitalFlow,
  useUpdateCapitalFlow,
} from "@/hooks/convex/manualAssets";
import { useErrorMessage } from "@/i18n/errors";
import { todayLocalISO } from "@/lib/utils/date";
import { MANUAL_ASSET_CURRENCIES } from "@/../services/portfolio/manualAssets";
import {
  CAPITAL_FLOW_TYPES,
  validateCapitalFlow,
  type CapitalFlow,
  type CapitalFlowType,
} from "@/../services/portfolio/privateEquity";
import {
  parseTypedAmount,
  typedAmountText,
} from "@/../services/i18n/typedAmount";

export interface CapitalFlowDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assetId: Id<"manualAssets">;
  assetName: string;
  /** The asset's currency, the flow's default */
  assetCurrency: string;
  /** The recorded flow to edit; without one the dialog adds a flow */
  flow?: CapitalFlow & { id: string };
}

export function CapitalFlowDialog(props: CapitalFlowDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {/* Remounted on every open, so the form starts from the flow */}
      {props.open && <CapitalFlowForm {...props} />}
    </Dialog>
  );
}

function CapitalFlowForm({
  onOpenChange,
  assetId,
  assetName,
  assetCurrency,
  flow,
}: CapitalFlowDialogProps) {
  const t = useTranslations("assets.subcategoryPage.capital.flowDialog");
  const tCapital = useTranslations("assets.subcategoryPage.capital");
  const tActions = useTranslations("common.actions");
  const tErrors = useTranslations("common.errors");
  const errorMessage = useErrorMessage();
  const locale = useLocale();
  const add = useAddCapitalFlow();
  const update = useUpdateCapitalFlow();

  const [type, setType] = useState<CapitalFlowType>(flow?.type ?? "call");
  const [date, setDate] = useState(flow?.date ?? todayLocalISO());
  const [amount, setAmount] = useState(
    flow ? typedAmountText(flow.amount, locale) : "",
  );
  const [currency, setCurrency] = useState(flow?.currency ?? assetCurrency);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  const currencies = MANUAL_ASSET_CURRENCIES.includes(currency)
    ? MANUAL_ASSET_CURRENCIES
    : [currency, ...MANUAL_ASSET_CURRENCIES];

  const handleSave = async () => {
    setError(null);
    const input: CapitalFlow = {
      date,
      type,
      amount: parseTypedAmount(amount, locale) ?? Number.NaN,
      currency,
    };
    const invalid = validateCapitalFlow(input, Date.now());
    if (invalid) {
      setError(tErrors(invalid));
      return;
    }
    setIsPending(true);
    try {
      if (flow) {
        await update({ assetId, flowId: flow.id, flow: input });
      } else {
        await add({ assetId, flow: input });
      }
      toast.success(t("saved", { name: assetName }));
      onOpenChange(false);
    } catch (e) {
      setError(errorMessage(e, "saveFailed"));
    } finally {
      setIsPending(false);
    }
  };

  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>
          {flow ? t("editTitle", { name: assetName }) : t("addTitle", { name: assetName })}
        </DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>

      <div className="grid gap-4">
        <div className="grid gap-2">
          <Label htmlFor="capital-flow-type">{t("type")}</Label>
          <Select
            value={type}
            onValueChange={(value) => {
              const next = CAPITAL_FLOW_TYPES.find((v) => v === value);
              if (next) setType(next);
            }}
          >
            <SelectTrigger id="capital-flow-type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CAPITAL_FLOW_TYPES.map((value) => (
                <SelectItem key={value} value={value}>
                  {tCapital(`flowTypes.${value}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {t(type === "call" ? "callHint" : "distributionHint")}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-2">
            <Label htmlFor="capital-flow-date">{t("date")}</Label>
            <Input
              id="capital-flow-date"
              type="date"
              value={date}
              max={todayLocalISO()}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="capital-flow-currency">{t("currency")}</Label>
            <Select value={currency} onValueChange={setCurrency}>
              <SelectTrigger id="capital-flow-currency">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {currencies.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="grid gap-2">
          <Label htmlFor="capital-flow-amount">{t("amount")}</Label>
          <Input
            id="capital-flow-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </div>

        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
      </div>

      <DialogFooter className="gap-2">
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
      </DialogFooter>
    </DialogContent>
  );
}
