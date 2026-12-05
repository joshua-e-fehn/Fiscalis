"use client";

/**
 * PaypalApiConnectButton (ENG-329, docs/paypal.md)
 *
 * Opens a dialog that collects the client id and secret of the user's own
 * PayPal REST app (a business account with Transaction Search enabled)
 * and connects it through convex/actions/paypal.ts connectApi, which
 * checks them with PayPal before storing them encrypted. Modelled on
 * BitpandaConnectButton: a credential form, no OAuth popup.
 */

import { useState } from "react";
import { useTranslations } from "next-intl";
import { AlertCircle, ExternalLink, Loader2, Plug } from "lucide-react";
import { Button } from "@/components/ui/shadcn/button";
import { Checkbox } from "@/components/ui/shadcn/checkbox";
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
import { useConnectPaypalApi } from "@/hooks/convex/banking";
import { useErrorMessage } from "@/i18n/errors";
import {
  PAYPAL_LABEL_MAX,
  type PaypalAccountType,
} from "@/../services/banking/paypal";

const PAYPAL_DEVELOPER_URL = "https://developer.paypal.com/dashboard/";

export function PaypalApiConnectButton({
  disabled = false,
  onConnected,
}: {
  disabled?: boolean;
  /** After PayPal accepted the app and the first sync was started */
  onConnected?: () => void;
}) {
  const t = useTranslations("integrations.banking.paypal.api");
  const tPaypal = useTranslations("integrations.banking.paypal");
  const tErrors = useTranslations("common.errors");
  const tActions = useTranslations("common.actions");
  const toErrorMessage = useErrorMessage();
  const connectApi = useConnectPaypalApi();

  const [open, setOpen] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [label, setLabel] = useState("");
  const [accountType, setAccountType] = useState<PaypalAccountType>("business");
  const [sandbox, setSandbox] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (!clientId.trim() || !clientSecret.trim()) {
      setError(tErrors("paypalApiCredentialsRequired"));
      return;
    }
    setBusy(true);
    try {
      await connectApi({
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim(),
        label: label.trim() || undefined,
        accountType,
        sandbox,
      });
      setClientId("");
      setClientSecret("");
      setLabel("");
      setSandbox(false);
      setOpen(false);
      onConnected?.();
    } catch (err) {
      // Codes thrown by convex/actions/paypal.ts connectApi
      setError(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <DialogTrigger asChild>
        <Button variant="outline" disabled={disabled}>
          <Plug className="me-2 h-4 w-4" />
          {t("connect")}
        </Button>
      </DialogTrigger>

      <DialogContent>
        <form onSubmit={(event) => void onSubmit(event)}>
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <ol className="list-decimal space-y-1 ps-5 text-sm text-muted-foreground">
              <li>{t("steps.login")}</li>
              <li>{t("steps.app")}</li>
              <li>{t("steps.search")}</li>
              <li>{t("steps.copy")}</li>
            </ol>
            <a
              href={PAYPAL_DEVELOPER_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              {t("openDashboard")}
              <ExternalLink className="h-3 w-3" />
            </a>

            <div className="space-y-2">
              <Label htmlFor="paypal-client-id">{t("clientId")}</Label>
              <Input
                id="paypal-client-id"
                autoComplete="off"
                spellCheck={false}
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="paypal-client-secret">{t("clientSecret")}</Label>
              <Input
                id="paypal-client-secret"
                type="password"
                autoComplete="off"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                disabled={busy}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="paypal-api-label">{t("label")}</Label>
                <Input
                  id="paypal-api-label"
                  value={label}
                  maxLength={PAYPAL_LABEL_MAX}
                  placeholder={t("labelPlaceholder")}
                  onChange={(e) => setLabel(e.target.value)}
                  disabled={busy}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="paypal-api-account-type">
                  {tPaypal("preview.accountType")}
                </Label>
                <Select
                  value={accountType}
                  onValueChange={(value) => setAccountType(value as PaypalAccountType)}
                  disabled={busy}
                >
                  <SelectTrigger id="paypal-api-account-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="business">{tPaypal("accountTypes.business")}</SelectItem>
                    <SelectItem value="personal">{tPaypal("accountTypes.personal")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Checkbox
                id="paypal-api-sandbox"
                checked={sandbox}
                onCheckedChange={(checked) => setSandbox(checked === true)}
                disabled={busy}
              />
              <Label htmlFor="paypal-api-sandbox" className="font-normal">
                {t("sandbox")}
              </Label>
            </div>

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
              {busy ? t("connecting") : t("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
