"use client";

/**
 * PayPal on the banking page (ENG-328, docs/paypal.md): every PayPal
 * connection of the user, whatever its source, with its balance per
 * currency, the import of PayPal's activity download (CSV) and the
 * connection of a business account's REST app (ENG-329,
 * PaypalApiConnectButton) and, for allowlisted users, of an account through
 * Enable Banking (ENG-330, PaypalEnableBankingConnectButton), whose rows
 * show the end of consent and a Reconnect button. Synced rows sync on demand.
 *
 * The file is decoded and parsed in the browser
 * (services/banking/paypalCsv.ts, as the DKB import in depotImportCard
 * reads its file); the user sees what it holds before anything is stored,
 * and only the records are sent, in parts the store accepts
 * (chunkPaypalWrite), never the e-mail or shipping addresses of the file.
 */

import * as React from "react";
import { useRef, useState } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import {
  AlertCircle,
  FileUp,
  Loader2,
  RefreshCw,
  Trash2,
  Wallet,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/shadcn/alert-dialog";
import { PaypalApiConnectButton } from "@/components/atomic/atoms/PaypalApiConnectButton";
import { PaypalEnableBankingConnectButton } from "@/components/atomic/atoms/PaypalEnableBankingConnectButton";
import { Badge } from "@/components/ui/shadcn/badge";
import { Button } from "@/components/ui/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/shadcn/card";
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
  useCreatePaypalCsvConnection,
  useDeletePaypalConnection,
  useEnableBankingAvailable,
  useImportPaypalCsv,
  usePaypalConnections,
  useSyncPaypalConnection,
} from "@/hooks/convex/banking";
import { useErrorMessage, useStoredErrorMessage } from "@/i18n/errors";
import type { Id } from "@/convex/_generated/dataModel";
import { formatCurrency } from "@/lib/utils/currency";
import {
  PAYPAL_LABEL_MAX,
  chunkPaypalWrite,
  isPaypalSyncRunning,
  type PaypalAccountType,
} from "@/../services/banking/paypal";
import {
  decodePaypalCsv,
  parsePaypalCsv,
  type PaypalCsvResult,
} from "@/../services/banking/paypalCsv";
import { consentNotice } from "@/../services/banking/consentExpiry";

/** The longest export read in the browser (years of activity are a few MB). */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** The import target meaning "make a new CSV connection". */
const NEW_CONNECTION = "new";

type Connection = NonNullable<ReturnType<typeof usePaypalConnections>>[number];
type Status = { kind: "ok" | "error"; text: string };

export function PaypalCard() {
  const t = useTranslations("integrations.banking.paypal");
  const tStatus = useTranslations("integrations.status");
  const tErrors = useTranslations("common.errors");
  const tActions = useTranslations("common.actions");
  const format = useFormatter();
  const errorMessage = useErrorMessage();
  const storedError = useStoredErrorMessage();
  // A `syncing` left by a sync that died stops counting after a while
  const now = useNow({ updateInterval: 60_000 });
  const connections = usePaypalConnections();
  const createConnection = useCreatePaypalCsvConnection();
  const importCsv = useImportPaypalCsv();
  const syncConnection = useSyncPaypalConnection();
  const enableBanking = useEnableBankingAvailable() === true;
  const input = useRef<HTMLInputElement>(null);

  const [preview, setPreview] = useState<PaypalCsvResult | null>(null);
  const [target, setTarget] = useState(NEW_CONNECTION);
  const [label, setLabel] = useState("");
  const [accountType, setAccountType] = useState<PaypalAccountType>("personal");
  const [progress, setProgress] = useState<{ part: number; parts: number }>();
  const [status, setStatus] = useState<Status>();
  const [removing, setRemoving] = useState<Connection | null>(null);
  const [syncing, setSyncing] = useState<Set<string>>(new Set());

  const csvConnections = (connections ?? []).filter((c) => c.source === "csv");
  const name = (c: Connection) => c.label ?? t("fallbackLabel");
  const day = (date: string) =>
    format.dateTime(new Date(`${date}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  async function onFile(file: File) {
    setStatus(undefined);
    setPreview(null);
    if (file.size > MAX_FILE_BYTES) {
      setStatus({ kind: "error", text: t("tooLarge") });
      return;
    }
    const parsed = parsePaypalCsv(
      decodePaypalCsv(new Uint8Array(await file.arrayBuffer())),
    );
    if (!parsed || (parsed.transactions.length === 0 && parsed.balances.length === 0)) {
      setStatus({ kind: "error", text: tErrors("paypalCsvUnreadable") });
      return;
    }
    // Into the only CSV account there is; a new one otherwise
    setTarget(csvConnections.length === 1 ? csvConnections[0]._id : NEW_CONNECTION);
    setPreview(parsed);
  }

  async function onImport() {
    if (!preview) return;
    setStatus(undefined);
    const parts = chunkPaypalWrite({
      transactions: preview.transactions,
      balances: preview.balances,
    });
    setProgress({ part: 0, parts: parts.length });
    try {
      let connectionId: Id<"paypalConnections">;
      if (target === NEW_CONNECTION) {
        connectionId = await createConnection({ label, accountType });
        // A retry after a failed part goes into this connection, not a
        // second new one (the connections query lists it)
        setTarget(connectionId);
      } else {
        connectionId = target as Id<"paypalConnections">;
      }
      let added = 0;
      let updated = 0;
      // One mutation per part: a failed part keeps the ones before it, and
      // importing the file again into the same connection completes it (the
      // upsert is idempotent)
      for (const [index, part] of parts.entries()) {
        setProgress({ part: index + 1, parts: parts.length });
        const result = await importCsv({
          connectionId,
          transactions: part.transactions,
          balances: part.balances,
        });
        added += result.added;
        updated += result.updated;
      }
      setStatus({
        kind: "ok",
        text: t("imported", {
          transactions: preview.transactions.length,
          added,
          updated,
        }),
      });
      setPreview(null);
      setLabel("");
    } catch (error) {
      setStatus({ kind: "error", text: errorMessage(error) });
    } finally {
      setProgress(undefined);
    }
  }

  async function onSync(connection: Connection) {
    setStatus(undefined);
    setSyncing((ids) => new Set(ids).add(connection._id));
    try {
      // A failed sync is stored on the connection and shown in its row
      await syncConnection({ connectionId: connection._id });
    } catch (error) {
      setStatus({ kind: "error", text: errorMessage(error) });
    } finally {
      setSyncing((ids) => {
        const next = new Set(ids);
        next.delete(connection._id);
        return next;
      });
    }
  }

  const busy = progress !== undefined;
  const first = preview?.transactions[0];
  const last = preview?.transactions[preview.transactions.length - 1];

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {enableBanking && <PaypalEnableBankingConnectButton disabled={busy} />}
          <PaypalApiConnectButton
            disabled={busy}
            onConnected={() => setStatus({ kind: "ok", text: t("api.connected") })}
          />
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            <FileUp className="me-2 h-4 w-4" />
            {t("import")}
          </Button>
        </div>
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void onFile(file);
          }}
        />
      </CardHeader>

      <CardContent className="space-y-4">
        <details className="rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-medium">{t("help.title")}</summary>
          <ol className="mt-2 list-decimal space-y-1 ps-5 text-muted-foreground">
            <li>{t("help.open")}</li>
            <li>{t("help.report")}</li>
            <li>{t("help.download")}</li>
            <li>{t("help.upload")}</li>
          </ol>
        </details>

        {status && (
          <p
            role="status"
            className={
              status.kind === "error"
                ? "text-sm text-destructive"
                : "text-sm text-muted-foreground"
            }
          >
            {status.text}
          </p>
        )}

        {preview && (
          <div className="space-y-4 rounded-lg border p-4">
            <div className="space-y-1 text-sm">
              <p className="font-medium">{t("preview.title")}</p>
              <p>
                {first && last
                  ? t("preview.summary", {
                      transactions: preview.transactions.length,
                      from: day(first.date),
                      to: day(last.date),
                    })
                  : t("preview.noTransactions")}
              </p>
              {preview.skipped > 0 && (
                <p className="text-muted-foreground">
                  {t("preview.skipped", { skipped: preview.skipped })}
                </p>
              )}
              {preview.balances.length > 0 ? (
                <p className="text-muted-foreground">
                  {t("preview.balances", {
                    balances: preview.balances
                      .map((b) => formatCurrency(b.balance, b.currency))
                      .join(", "),
                  })}
                </p>
              ) : (
                <p className="text-muted-foreground">{t("preview.noBalances")}</p>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="paypal-target">{t("preview.target")}</Label>
                <Select value={target} onValueChange={setTarget} disabled={busy}>
                  <SelectTrigger id="paypal-target">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {csvConnections.map((c) => (
                      <SelectItem key={c._id} value={c._id}>
                        {name(c)}
                      </SelectItem>
                    ))}
                    <SelectItem value={NEW_CONNECTION}>
                      {t("preview.newAccount")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {target === NEW_CONNECTION && (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="paypal-label">{t("preview.label")}</Label>
                    <Input
                      id="paypal-label"
                      value={label}
                      maxLength={PAYPAL_LABEL_MAX}
                      placeholder={t("preview.labelPlaceholder")}
                      disabled={busy}
                      onChange={(e) => setLabel(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="paypal-account-type">
                      {t("preview.accountType")}
                    </Label>
                    <Select
                      value={accountType}
                      onValueChange={(value) =>
                        setAccountType(value as PaypalAccountType)
                      }
                      disabled={busy}
                    >
                      <SelectTrigger id="paypal-account-type">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="personal">
                          {t("accountTypes.personal")}
                        </SelectItem>
                        <SelectItem value="business">
                          {t("accountTypes.business")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => void onImport()} disabled={busy}>
                {busy && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
                {busy
                  ? progress.parts > 1
                    ? t("importingPart", progress)
                    : t("importing")
                  : t("preview.confirm")}
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => setPreview(null)}
              >
                {tActions("cancel")}
              </Button>
            </div>
          </div>
        )}

        {connections?.length === 0 && !preview && (
          <div className="flex flex-col items-center gap-2 py-4 text-center">
            <Wallet className="h-8 w-8 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">{t("empty")}</p>
          </div>
        )}

        {connections?.map((connection) => {
          const running = isPaypalSyncRunning(connection, now.getTime());
          // Enable Banking only, and only while the user may use it
          const openBanking = connection.source === "enablebanking" && enableBanking;
          const consent =
            connection.source === "enablebanking" ? consentNotice(connection, now.getTime()) : null;
          return (
            <ConnectionRow
              key={connection._id}
              connection={connection}
              name={name(connection)}
              onRemove={() => setRemoving(connection)}
              onSync={
                connection.source === "paypal_api" || openBanking
                  ? () => void onSync(connection)
                  : undefined
              }
              reconnect={
                openBanking && (connection.status === "needs_reauth" || consent) ? (
                  <PaypalEnableBankingConnectButton
                    connection={{
                      _id: connection._id,
                      name: name(connection),
                      accountType: connection.accountType,
                    }}
                  />
                ) : undefined
              }
              syncing={running || syncing.has(connection._id)}
              labels={{
                source: t(`sources.${connection.source}`),
                accountType: t(`accountTypes.${connection.accountType}`),
                lastSynced: running
                  ? t("syncing")
                  : connection.lastSyncedAt
                    ? t(connection.source === "csv" ? "lastImported" : "lastSynced", {
                        date: format.dateTime(connection.lastSyncedAt, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        }),
                      })
                    : t("neverImported"),
                problem:
                  connection.status === "needs_reauth"
                    ? (storedError(connection.errorMessage) ?? tStatus("reauthRequired"))
                    : connection.status === "error" ||
                        connection.status === "transient_error"
                      ? (storedError(connection.errorMessage) ?? tStatus("error"))
                      : undefined,
                consent:
                  consent?.kind === "expiring"
                    ? t("openBanking.consentEnds", {
                        days: consent.daysLeft,
                        date: format.dateTime(consent.at, { dateStyle: "medium" }),
                      })
                    : consent?.kind === "expired" && connection.status !== "needs_reauth"
                      ? t("openBanking.consentEnded")
                      : undefined,
                noBalance: t("noBalance"),
                remove: t("remove", { name: name(connection) }),
                sync: t("syncNow", { name: name(connection) }),
              }}
            />
          );
        })}
      </CardContent>

      <RemoveDialog connection={removing} name={removing ? name(removing) : ""} onClose={() => setRemoving(null)} />
    </Card>
  );
}

function ConnectionRow({
  connection,
  name,
  labels,
  onRemove,
  onSync,
  reconnect,
  syncing,
}: {
  connection: Connection;
  name: string;
  labels: {
    source: string;
    accountType: string;
    lastSynced: string;
    problem?: string;
    /** The end of an Enable Banking consent, when near */
    consent?: string;
    noBalance: string;
    remove: string;
    sync: string;
  };
  onRemove: () => void;
  /** Synced sources only */
  onSync?: () => void;
  /** Enable Banking: renews the consent */
  reconnect?: React.ReactNode;
  syncing: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border p-3">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{name}</span>
          <Badge variant="secondary">{labels.source}</Badge>
          <Badge variant="outline">{labels.accountType}</Badge>
        </div>
        {labels.problem ? (
          <p className="flex items-center gap-1.5 text-xs text-destructive">
            <AlertCircle className="h-3 w-3" />
            {labels.problem}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">{labels.lastSynced}</p>
        )}
        {labels.consent && (
          <p className="text-xs text-yellow-700 dark:text-yellow-400">{labels.consent}</p>
        )}
        {reconnect && <div className="pt-1">{reconnect}</div>}
      </div>
      <div className="flex items-start gap-2">
        <div className="text-end font-mono text-sm tabular-nums">
          {connection.balances.length === 0 ? (
            <span className="font-sans text-xs text-muted-foreground">
              {labels.noBalance}
            </span>
          ) : (
            connection.balances.map((b) => (
              <div key={b.currency}>
                {formatCurrency(b.currentBalance, b.currency)}
              </div>
            ))
          )}
        </div>
        {onSync && (
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label={labels.sync}
            title={labels.sync}
            disabled={syncing}
            onClick={onSync}
          >
            <RefreshCw className={syncing ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-destructive"
          aria-label={labels.remove}
          title={labels.remove}
          onClick={onRemove}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

/** Confirms removing a connection with its balances and transactions. */
function RemoveDialog({
  connection,
  name,
  onClose,
}: {
  connection: Connection | null;
  name: string;
  onClose: () => void;
}) {
  const t = useTranslations("integrations.banking.paypal");
  const tActions = useTranslations("common.actions");
  const errorMessage = useErrorMessage();
  const deleteConnection = useDeletePaypalConnection();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const close = () => {
    if (busy) return;
    setError(undefined);
    onClose();
  };

  async function remove() {
    if (!connection) return;
    setBusy(true);
    setError(undefined);
    try {
      await deleteConnection({ connectionId: connection._id });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog open={connection !== null} onOpenChange={(open) => !open && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("removeTitle", { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t("removeDescription")}</AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{tActions("cancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            onClick={(event) => {
              // Stay open until the delete is done (or shows its error)
              event.preventDefault();
              void remove();
            }}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {busy && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {busy ? t("removing") : tActions("delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
