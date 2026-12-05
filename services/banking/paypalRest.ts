/**
 * The PayPal REST reporting API as a PayPal source (ENG-329,
 * docs/paypal.md): the sync windows, the mappers from its responses to the
 * records of paypal.ts, and what a failed call means for the connection.
 *
 * The user enters their own app's client id and secret (a business
 * account with Transaction Search enabled). The action
 * (frontend/convex/actions/paypal.ts) fetches a client-credentials token,
 * GET /v1/reporting/balances and GET /v1/reporting/transactions in
 * windows of at most 31 days, and stores what these mappers return through
 * the one upsert (convex/paypal.ts writePaypalData).
 *
 * Framework-free: imported by Convex functions and vitest.
 */

import type { UserErrorCode } from "../i18n/userErrorCodes";
import { classifyProviderFailure } from "../security/providerFailure";
import {
  PAYPAL_TEXT_MAX,
  isValidPaypalBalance,
  isValidPaypalTransaction,
  type PaypalBalanceImpact,
  type PaypalBalanceRecord,
  type PaypalTransactionRecord,
} from "./paypal";

export const PAYPAL_API_BASE = {
  live: "https://api-m.paypal.com",
  sandbox: "https://api-m.sandbox.paypal.com",
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Longest date range one transactions request may cover (PayPal's limit). */
export const PAYPAL_MAX_WINDOW_MS = 31 * DAY_MS;

/**
 * How far back the first sync reads. PayPal keeps three years; a day less
 * keeps the oldest window inside that while the requests run.
 */
export const PAYPAL_HISTORY_MS = 3 * 365 * DAY_MS - DAY_MS;

/**
 * A later sync starts this long before the last one: PayPal lists a
 * transaction up to three hours late, and a pending one can settle days
 * after it appeared. The upsert leaves rows it already holds alone.
 */
export const PAYPAL_SYNC_OVERLAP_MS = 7 * DAY_MS;

/** Transactions per page (PayPal's maximum). */
export const PAYPAL_PAGE_SIZE = 500;

/** A window is not split below this when PayPal finds it too large. */
export const PAYPAL_MIN_WINDOW_MS = 60 * 60 * 1000;

// ═══════════════════════════════════════════════════════════════
// Credentials
// ═══════════════════════════════════════════════════════════════

/** What a paypal_api connection stores, encrypted, in `credentials`. */
export interface PaypalApiCredentials {
  clientId: string;
  clientSecret: string;
  sandbox?: boolean;
}

/** The decrypted `credentials` JSON, or null when it is not one. */
export function parsePaypalApiCredentials(json: string): PaypalApiCredentials | null {
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value !== "object" || value === null) return null;
    const { clientId, clientSecret, sandbox } = value as Record<string, unknown>;
    if (typeof clientId !== "string" || typeof clientSecret !== "string") return null;
    if (!clientId || !clientSecret) return null;
    return { clientId, clientSecret, sandbox: sandbox === true };
  } catch {
    return null;
  }
}

export function paypalApiBase(credentials: Pick<PaypalApiCredentials, "sandbox">): string {
  return credentials.sandbox ? PAYPAL_API_BASE.sandbox : PAYPAL_API_BASE.live;
}

// ═══════════════════════════════════════════════════════════════
// Sync windows
// ═══════════════════════════════════════════════════════════════

/** One transactions request's range, as PayPal takes it (ISO, no ms). */
export interface PaypalSyncWindow {
  start: string;
  end: string;
}

/** An instant as PayPal's date-time parameter: 2026-12-01T08:00:00Z. */
export function paypalDateTime(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Where a sync starts reading: three years back on the first sync, else
 * `syncedThrough` (the end of the last window stored) minus `overlapMs`,
 * never before the three years. A sync continued in a new action passes
 * no overlap: it goes on where the previous action stopped.
 */
export function paypalSyncStart(
  nowMs: number,
  syncedThrough?: number,
  overlapMs = PAYPAL_SYNC_OVERLAP_MS,
): number {
  const earliest = nowMs - PAYPAL_HISTORY_MS;
  if (syncedThrough === undefined) return earliest;
  return Math.min(nowMs, Math.max(earliest, syncedThrough - overlapMs));
}

/**
 * The range from `startMs` to `endMs` in consecutive windows of at most
 * `maxMs`, oldest first. Each window ends where the next starts; a
 * transaction on the boundary may come twice and is upserted once.
 */
export function paypalSyncWindows(
  startMs: number,
  endMs: number,
  maxMs = PAYPAL_MAX_WINDOW_MS,
): PaypalSyncWindow[] {
  const windows: PaypalSyncWindow[] = [];
  // Whole seconds, so the parameters are exact
  const start = Math.floor(startMs / 1000) * 1000;
  const end = Math.floor(endMs / 1000) * 1000;
  for (let from = start; from < end; from += maxMs) {
    windows.push({
      start: paypalDateTime(from),
      end: paypalDateTime(Math.min(from + maxMs, end)),
    });
  }
  return windows;
}

/**
 * A window in two halves, for when PayPal answers that it holds too many
 * transactions for one query. Null when it is already too short to split.
 */
export function splitPaypalWindow(
  window: PaypalSyncWindow,
): [PaypalSyncWindow, PaypalSyncWindow] | null {
  const start = Date.parse(window.start);
  const end = Date.parse(window.end);
  if (end - start < 2 * PAYPAL_MIN_WINDOW_MS) return null;
  const middle = paypalDateTime(start + Math.floor((end - start) / 2000) * 1000);
  return [
    { start: window.start, end: middle },
    { start: middle, end: window.end },
  ];
}

// ═══════════════════════════════════════════════════════════════
// Response shapes (the fields read; PayPal sends many more)
// ═══════════════════════════════════════════════════════════════

export interface PaypalMoney {
  currency_code?: string;
  value?: string;
}

export interface PaypalBalancesResponse {
  balances?: Array<{
    currency?: string;
    primary?: boolean;
    total_balance?: PaypalMoney;
    available_balance?: PaypalMoney;
    withheld_balance?: PaypalMoney;
  }>;
  as_of_time?: string;
  last_refresh_time?: string;
}

export interface PaypalTransactionDetail {
  transaction_info?: {
    transaction_id?: string;
    paypal_reference_id?: string;
    paypal_reference_id_type?: string;
    transaction_event_code?: string;
    transaction_initiation_date?: string;
    transaction_updated_date?: string;
    transaction_amount?: PaypalMoney;
    fee_amount?: PaypalMoney;
    transaction_status?: string;
    transaction_subject?: string;
    transaction_note?: string;
  };
  payer_info?: {
    payer_name?: {
      alternate_full_name?: string;
      given_name?: string;
      surname?: string;
    };
  };
  shipping_info?: { name?: string };
  cart_info?: { item_details?: Array<{ item_name?: string }> };
}

export interface PaypalTransactionsResponse {
  transaction_details?: PaypalTransactionDetail[];
  page?: number;
  total_pages?: number;
}

// ═══════════════════════════════════════════════════════════════
// Mappers
// ═══════════════════════════════════════════════════════════════

/** Cut to PAYPAL_TEXT_MAX; undefined when blank. */
function text(value: string | undefined, max = PAYPAL_TEXT_MAX): string | undefined {
  const trimmed = value?.trim().replace(/\s+/g, " ");
  return trimmed ? trimmed.slice(0, max) : undefined;
}

/** A PayPal money value ("-10.99") as a number; NaN when unreadable. */
function amount(money: PaypalMoney | undefined): number {
  const value = money?.value?.trim();
  return value && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
}

/** gross + fee, without float residue (PayPal amounts have 2 decimals at most). */
function addAmounts(a: number, b: number): number {
  return Math.round((a + b) * 100) / 100;
}

/** An ISO instant as stored in `asOf`; undefined when unreadable. */
function isoInstant(value: string | undefined): string | undefined {
  // PayPal writes offsets as +0000; Date.parse wants +00:00
  const normalized = value?.trim().replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const ms = normalized ? Date.parse(normalized) : Number.NaN;
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

/**
 * The account's balance per currency. `asOf` is PayPal's as_of_time (the
 * time the balance was true), else `fallbackAsOf` (the request time).
 * Each currency is taken once; an unreadable entry is left out.
 */
export function mapPaypalBalances(
  response: PaypalBalancesResponse,
  fallbackAsOf: string,
): PaypalBalanceRecord[] {
  const asOf =
    isoInstant(response.as_of_time) ??
    isoInstant(response.last_refresh_time) ??
    fallbackAsOf;
  const byCurrency = new Map<string, PaypalBalanceRecord>();
  for (const entry of response.balances ?? []) {
    const currency = (entry.currency ?? entry.total_balance?.currency_code ?? "")
      .trim()
      .toUpperCase();
    const available = amount(entry.available_balance);
    const record: PaypalBalanceRecord = {
      currency,
      balance: amount(entry.total_balance),
      ...(Number.isFinite(available) ? { available } : {}),
      asOf,
    };
    if (isValidPaypalBalance(record) && !byCurrency.has(currency)) {
      byCurrency.set(currency, record);
    }
  }
  return [...byCurrency.values()];
}

/**
 * PayPal's transaction event code groups (T00xx…T99xx), in PayPal's words
 * (developer.paypal.com, "Transaction event codes"). The API reports the
 * code only; the group is the type a CSV row would name.
 */
const EVENT_CODE_GROUPS: Record<string, string> = {
  T00: "PayPal account-to-PayPal account payment",
  T01: "Non-payment-related fee",
  T02: "Currency conversion",
  T03: "Bank deposit into PayPal account",
  T04: "Bank withdrawal from PayPal account",
  T05: "Debit card",
  T06: "Credit card withdrawal",
  T07: "Credit card deposit",
  T08: "Bonus",
  T09: "Incentive",
  T10: "Bill pay",
  T11: "Reversal",
  T12: "Adjustment",
  T13: "Authorization",
  T14: "Dividend",
  T15: "Hold for dispute or other investigation",
  T16: "Buyer credit deposit",
  T17: "Non-bank withdrawal",
  T18: "Buyer credit withdrawal",
  T19: "Account correction",
  T20: "Funds transfer from PayPal account to another",
  T21: "Reserves and releases",
  T22: "Transfer",
  T30: "Generic instrument and Open Wallet",
  T50: "Collections and disbursements",
  T97: "Payables and receivables",
  T98: "Display only transaction",
  T99: "Other",
};

/** Groups whose transactions do not move the balance. */
const MEMO_GROUPS = new Set(["T13", "T98"]);

/** The event code's group name; the code itself when the group is unknown. */
export function paypalEventType(code: string | undefined): string | undefined {
  const trimmed = code?.trim().toUpperCase();
  if (!trimmed) return undefined;
  return EVENT_CODE_GROUPS[trimmed.slice(0, 3)] ?? trimmed;
}

function balanceImpact(code: string | undefined, net: number): PaypalBalanceImpact {
  const group = code?.trim().toUpperCase().slice(0, 3);
  if ((group && MEMO_GROUPS.has(group)) || net === 0) return "memo";
  return net > 0 ? "credit" : "debit";
}

function counterparty(detail: PaypalTransactionDetail): string | undefined {
  const name = detail.payer_info?.payer_name;
  const given = [name?.given_name, name?.surname].filter(Boolean).join(" ");
  return text(name?.alternate_full_name) ?? text(given) ?? text(detail.shipping_info?.name);
}

/**
 * One transaction detail as a record; null when it lacks an id, a date,
 * a currency or an amount. The date and time are the UTC day and time of
 * PayPal's initiation instant, whatever offset PayPal writes (+0000 as a
 * rule); the API reports no account time zone. The status is PayPal's
 * code as reported (S, P, D, V; transactionDisplay.ts reads P as
 * pending), and no e-mail address or postal address is kept.
 */
export function mapPaypalTransaction(
  detail: PaypalTransactionDetail,
): PaypalTransactionRecord | null {
  const info = detail.transaction_info;
  const id = info?.transaction_id?.trim();
  // 2026-11-10T08:12:44.000Z: the instant in UTC, offset applied
  const when = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(
    isoInstant(info?.transaction_initiation_date) ?? "",
  );
  const currency = (info?.transaction_amount?.currency_code ?? "").trim().toUpperCase();
  const gross = amount(info?.transaction_amount);
  const fee = info?.fee_amount?.value ? amount(info.fee_amount) : 0;
  if (!id || !when || !Number.isFinite(gross) || !Number.isFinite(fee)) return null;
  const net = addAmounts(gross, fee);
  const code = info?.transaction_event_code;

  const record: PaypalTransactionRecord = {
    paypalTransactionId: id,
    date: when[1],
    time: when[2],
    gross,
    fee,
    net,
    currency,
    counterpartyName: counterparty(detail),
    type: paypalEventType(code),
    status: text(info?.transaction_status),
    balanceImpact: balanceImpact(code, net),
    referenceTransactionId:
      info?.paypal_reference_id_type === "TXN"
        ? text(info.paypal_reference_id, 64)
        : undefined,
    description:
      text(info?.transaction_subject) ??
      text(info?.transaction_note) ??
      text(detail.cart_info?.item_details?.[0]?.item_name),
  };
  // Optional fields PayPal left out are absent, not undefined, so a
  // stored row compares equal to the same record again
  for (const key of Object.keys(record) as (keyof PaypalTransactionRecord)[]) {
    if (record[key] === undefined) delete record[key];
  }
  return isValidPaypalTransaction(record) ? record : null;
}

export interface PaypalTransactionsMapped {
  /** One per transaction id, oldest first */
  transactions: PaypalTransactionRecord[];
  /** Details left out as unreadable */
  skipped: number;
}

/**
 * Transaction details as records: one per transaction id (the most
 * recently updated, so a payment that went from pending to completed
 * keeps its final state), oldest first.
 */
export function mapPaypalTransactions(
  details: PaypalTransactionDetail[],
): PaypalTransactionsMapped {
  const byId = new Map<string, { record: PaypalTransactionRecord; updated: string }>();
  let skipped = 0;
  for (const detail of details) {
    const record = mapPaypalTransaction(detail);
    if (!record) {
      skipped++;
      continue;
    }
    const updated =
      isoInstant(detail.transaction_info?.transaction_updated_date) ?? "";
    const seen = byId.get(record.paypalTransactionId);
    if (!seen || updated >= seen.updated) {
      byId.set(record.paypalTransactionId, { record, updated });
    }
  }
  const transactions = [...byId.values()]
    .map((entry) => entry.record)
    .sort((a, b) =>
      `${a.date}T${a.time ?? ""}`.localeCompare(`${b.date}T${b.time ?? ""}`),
    );
  return { transactions, skipped };
}

// ═══════════════════════════════════════════════════════════════
// Errors
// ═══════════════════════════════════════════════════════════════

/**
 * A PayPal API response that was not OK. Carries the status (read by
 * classifyProviderFailure) and PayPal's error name (NOT_AUTHORIZED,
 * invalid_client, RESULTSET_TOO_LARGE), never the body text: the message
 * is safe to log.
 */
export class PaypalHttpError extends Error {
  status: number;
  errorName?: string;
  retryAfterMs?: number;
  constructor(status: number, errorName: string | undefined, path: string, retryAfterMs?: number) {
    super(`PayPal API ${status}${errorName ? ` ${errorName}` : ""} for ${path}`);
    this.name = "PaypalHttpError";
    this.status = status;
    this.errorName = errorName;
    this.retryAfterMs = retryAfterMs;
  }
}

/** PayPal's error name in a response body (`name`, or OAuth's `error`). */
export function paypalErrorName(body: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const { name, error } = parsed as Record<string, unknown>;
    const value = typeof name === "string" ? name : typeof error === "string" ? error : undefined;
    return value && /^[A-Za-z0-9_.-]{1,64}$/.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Whether PayPal refused a window as holding too many transactions. */
export function isPaypalResultTooLarge(error: unknown): boolean {
  return error instanceof PaypalHttpError && error.errorName === "RESULTSET_TOO_LARGE";
}

export type PaypalFailureStatus = "needs_reauth" | "transient_error" | "error";

/**
 * Status and user error code for a paypal_api connection whose call threw
 * `error`. 401 is a rejected client id or secret. 403 (NOT_AUTHORIZED) is
 * an app without Transaction Search: the user has to enable it. A
 * transient failure keeps the connection for the next sync.
 */
export function paypalApiFailure(error: unknown): {
  status: PaypalFailureStatus;
  errorMessage: UserErrorCode;
} {
  const status = error instanceof PaypalHttpError ? error.status : undefined;
  if (status === 401) {
    return { status: "needs_reauth", errorMessage: "paypalApiCredentialsRejected" };
  }
  if (status === 403) {
    return { status: "needs_reauth", errorMessage: "paypalApiTransactionSearchDisabled" };
  }
  if (classifyProviderFailure(error) === "transient") {
    return { status: "transient_error", errorMessage: "paypalApiUnavailable" };
  }
  return { status: "error", errorMessage: "paypalApiSyncFailed" };
}
