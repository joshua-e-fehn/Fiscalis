"use client";

/**
 * PaypalEnableBankingConnectButton (ENG-330, docs/paypal.md)
 *
 * Connects a PayPal account through Enable Banking (PSD2), or with
 * `connection` renews an existing connection's consent. The dialog asks
 * for the account's country (the EEA countries Enable Banking lists PayPal
 * for, named in the user's language), and for a new connection its type
 * and name; convex/actions/enableBanking.ts startAuth returns the URL the
 * browser goes to. PayPal sends the user back to
 * /integrations/paypal/callback. Gated: the card renders it only when
 * paypal.enableBankingAvailable says so.
 */

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { AlertCircle, Landmark, Loader2, RefreshCw } from "lucide-react";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/shadcn/dialog";
import { useStartEnableBankingAuth } from "@/hooks/convex/banking";
import { useErrorMessage } from "@/i18n/errors";
import type { Id } from "@/convex/_generated/dataModel";
import {
  PAYPAL_LABEL_MAX,
  type PaypalAccountType,
} from "@/../services/banking/paypal";
import {
  ENABLE_BANKING_DEFAULT_COUNTRY,
  ENABLE_BANKING_PAYPAL_COUNTRIES,
} from "@/../services/banking/paypalEnableBanking";

export function PaypalEnableBankingConnectButton({
  disabled = false,
  connection,
}: {
  disabled?: boolean;
  /** Renew this connection's consent instead of adding one */
  connection?: { _id: Id<"paypalConnections">; name: string; accountType: PaypalAccountType };
}) {
  const t = useTranslations("integrations.banking.paypal.openBanking");
  const tPaypal = useTranslations("integrations.banking.paypal");
  const tActions = useTranslations("common.actions");
  const locale = useLocale();
  const toErrorMessage = useErrorMessage();
  const startAuth = useStartEnableBankingAuth();

  const [open, setOpen] = useState(false);
  const [country, setCountry] = useState<string>(ENABLE_BANKING_DEFAULT_COUNTRY);
  const [accountType, setAccountType] = useState<PaypalAccountType>(
    connection?.accountType ?? "personal",
  );
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The countries by name in the user's language
  const countries = useMemo(() => {
    const names = new Intl.DisplayNames([locale], { type: "region" });
    return ENABLE_BANKING_PAYPAL_COUNTRIES.map((code) => ({
      code,
      name: names.of(code) ?? code,
    })).sort((a, b) => a.name.localeCompare(b.name, locale));
  }, [locale]);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const { url } = await startAuth({
        country,
        accountType,
        label: connection ? undefined : label.trim() || undefined,
        connectionId: connection?._id,
        language: locale.slice(0, 2),
      });
      // Leaves the app; PayPal sends the user back to the callback page
      window.location.assign(url);
    } catch (err) {
      setError(toErrorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <DialogTrigger asChild>
        {connection ? (
          <Button
            variant="outline"
            size="sm"
            disabled={disabled}
            aria-label={t("reconnectNamed", { name: connection.name })}
          >
            <RefreshCw className="me-2 h-3.5 w-3.5" />
            {t("reconnect")}
          </Button>
        ) : (
          <Button variant="outline" disabled={disabled}>
            <Landmark className="me-2 h-4 w-4" />
            {t("connect")}
          </Button>
        )}
      </DialogTrigger>

      <DialogContent>
        <form onSubmit={(event) => void onSubmit(event)}>
          <DialogHeader>
            <DialogTitle>
              {connection ? t("reconnectTitle", { name: connection.name }) : t("title")}
            </DialogTitle>
            <DialogDescription>
              {connection ? t("reconnectDescription") : t("description")}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="paypal-eb-country">{t("country")}</Label>
              <Select value={country} onValueChange={setCountry} disabled={busy}>
                <SelectTrigger id="paypal-eb-country">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {countries.map((c) => (
                    <SelectItem key={c.code} value={c.code}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {!connection && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="paypal-eb-label">{t("label")}</Label>
                  <Input
                    id="paypal-eb-label"
                    value={label}
                    maxLength={PAYPAL_LABEL_MAX}
                    placeholder={t("labelPlaceholder")}
                    onChange={(e) => setLabel(e.target.value)}
                    disabled={busy}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="paypal-eb-account-type">
                    {tPaypal("preview.accountType")}
                  </Label>
                  <Select
                    value={accountType}
                    onValueChange={(value) => setAccountType(value as PaypalAccountType)}
                    disabled={busy}
                  >
                    <SelectTrigger id="paypal-eb-account-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="personal">{tPaypal("accountTypes.personal")}</SelectItem>
                      <SelectItem value="business">{tPaypal("accountTypes.business")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}

            {error && (
              <div role="alert" className="flex items-start gap-2 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <p>{error}</p>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              {tActions("cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
              {busy ? t("redirecting") : t("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
