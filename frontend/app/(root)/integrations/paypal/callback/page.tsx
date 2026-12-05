"use client";

/**
 * Where Enable Banking sends the user back after PayPal's sign-in
 * (ENG-330, docs/paypal.md). The query carries `code` and `state`, or
 * `error` when the user or PayPal refused. The code and state go to
 * convex/actions/enableBanking.ts completeAuth once the Convex client is
 * signed in; the page then returns to the banking page, where the new
 * connection syncs.
 */

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useConvexAuth } from "convex/react";
import { useTranslations } from "next-intl";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { PageHeader } from "@/components/atomic/molecules/investments";
import { Alert, AlertDescription } from "@/components/ui/shadcn/alert";
import { Button } from "@/components/ui/shadcn/button";
import { useCompleteEnableBankingAuth } from "@/hooks/convex/banking";
import { useErrorMessage } from "@/i18n/errors";

const BANKING_PATH = "/integrations/banking";

type Outcome = { kind: "working" } | { kind: "done" } | { kind: "error"; text: string };

function Callback() {
  const t = useTranslations("integrations.banking.paypal.openBanking.callback");
  const tErrors = useTranslations("common.errors");
  const toErrorMessage = useErrorMessage();
  const params = useSearchParams();
  const router = useRouter();
  const { isAuthenticated } = useConvexAuth();
  const completeAuth = useCompleteEnableBankingAuth();
  const started = useRef(false);

  const code = params.get("code");
  const state = params.get("state");
  const refused = params.get("error");
  const [outcome, setOutcome] = useState<Outcome>(() =>
    refused
      ? {
          kind: "error",
          text: refused === "access_denied" ? t("cancelled") : tErrors("enableBankingAuthFailed"),
        }
      : !code || !state
        ? { kind: "error", text: t("missing") }
        : { kind: "working" },
  );

  useEffect(() => {
    // Once, after the Convex client has the user's token
    if (!isAuthenticated || !code || !state || refused || started.current) return;
    started.current = true;
    completeAuth({ code, state })
      .then(() => {
        setOutcome({ kind: "done" });
        router.replace(BANKING_PATH);
      })
      .catch((error: unknown) => setOutcome({ kind: "error", text: toErrorMessage(error) }));
  }, [isAuthenticated, code, state, refused, completeAuth, router, toErrorMessage]);

  return (
    <div className="max-w-xl space-y-4">
      {outcome.kind === "working" && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t("working")}
        </p>
      )}
      {outcome.kind === "done" && (
        <Alert>
          <CheckCircle2 className="h-4 w-4" />
          <AlertDescription>{t("done")}</AlertDescription>
        </Alert>
      )}
      {outcome.kind === "error" && (
        <>
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{outcome.text}</AlertDescription>
          </Alert>
          <Button asChild variant="outline">
            <Link href={BANKING_PATH}>{t("back")}</Link>
          </Button>
        </>
      )}
    </div>
  );
}

export default function PaypalCallbackPage() {
  const t = useTranslations("integrations.banking.paypal.openBanking.callback");
  return (
    <div className="flex flex-col gap-6 pb-10">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      {/* Reads ?code=&state= after the redirect from Enable Banking */}
      <Suspense>
        <Callback />
      </Suspense>
    </div>
  );
}
