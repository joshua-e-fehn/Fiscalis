/**
 * Enable Banking (PSD2) as a PayPal source (ENG-330, docs/paypal.md): the
 * gate, the request JWT, the session the user's consent creates, the
 * mappers from the account balances and transactions to the records of
 * paypal.ts, and what a failed call means for the connection.
 *
 * Enable Banking's free "restricted" mode only reads the app owner's own
 * linked accounts, so the source is limited to the user ids in
 * ENABLE_BANKING_ALLOWED_USER_IDS. The actions
 * (frontend/convex/actions/enableBanking.ts) start the authorization
 * (POST /auth), turn the callback's code into a session (POST /sessions),
 * read GET /accounts/{uid}/balances and /transactions and store what
 * these mappers return through the one upsert (convex/paypal.ts
 * writePaypalData). API reference: https://enablebanking.com/docs/api/reference/
 *
 * Framework-free and without node:crypto (the JWT is signed by the
 * caller): imported by Convex queries and actions, the app and vitest.
 */

import type { UserErrorCode } from "../i18n/userErrorCodes";
import { classifyProviderFailure } from "../security/providerFailure";
import {
  isValidPaypalBalance,
  isValidPaypalTransaction,
  paypalText,
  type PaypalBalanceImpact,
  type PaypalBalanceRecord,
  type PaypalTransactionRecord,
} from "./paypal";

export const ENABLE_BANKING_API_BASE = "https://api.enablebanking.com";

/** The ASPSP's name in Enable Banking's list (GET /aspsps). */
export const ENABLE_BANKING_PAYPAL_ASPSP = "PayPal";

/**
 * The countries Enable Banking lists PayPal for (GET /aspsps, checked
 * 2026-12-04): the EEA. No UK, no US.
 */
export const ENABLE_BANKING_PAYPAL_COUNTRIES = [
  "AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI",
  "FR", "GR", "HR", "HU", "IE", "IS", "IT", "LI", "LT", "LU",
  "LV", "MT", "NL", "NO", "PL", "PT", "RO", "SE", "SI", "SK",
] as const;
export type EnableBankingCountry = (typeof ENABLE_BANKING_PAYPAL_COUNTRIES)[number];

export const ENABLE_BANKING_DEFAULT_COUNTRY: EnableBankingCountry = "DE";

export function isEnableBankingCountry(value: string): value is EnableBankingCountry {
  return (ENABLE_BANKING_PAYPAL_COUNTRIES as readonly string[]).includes(value);
}

/** Where Enable Banking sends the user back (app/(root)/integrations/paypal/callback). */
export const ENABLE_BANKING_CALLBACK_PATH = "/integrations/paypal/callback";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long the consent asked for lasts: PayPal's maximum (180 days) less a
 * minute, since Enable Banking refuses a valid_until past its own clock's
 * now + 180 days.
 */
export const ENABLE_BANKING_CONSENT_MS = 180 * DAY_MS - 60 * 1000;

/** How long a started authorization may take before its state is refused. */
export const ENABLE_BANKING_AUTH_TTL_MS = 30 * 60 * 1000;

/** A request JWT's lifetime (Enable Banking accepts at most 24 hours). */
export const ENABLE_BANKING_JWT_TTL_S = 60 * 60;

/**
 * Days of transactions every sync reads. Without the user present, PSD2
 * gives access to the last 90 days; the upsert leaves rows it holds alone.
 */
export const ENABLE_BANKING_HISTORY_DAYS = 90;

/** Pages read per account at most (a guard against a looping continuation key). */
export const ENABLE_BANKING_MAX_PAGES = 100;

/** Days before the end of consent from which the user is notified to reconnect. */
export const ENABLE_BANKING_CONSENT_NOTIFY_DAYS = 7;

// ═══════════════════════════════════════════════════════════════
// Gate and configuration
// ═══════════════════════════════════════════════════════════════

export interface EnableBankingConfig {
  appId: string;
  /** The application's RSA private key as PEM */
  privateKey: string;
}

/** ENABLE_BANKING_ALLOWED_USER_IDS as a list: comma separated, blanks dropped. */
export function enableBankingAllowedUserIds(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

/**
 * ENABLE_BANKING_PRIVATE_KEY as PEM: the PEM itself (also with its line
 * breaks written as "\n", as some env editors store them) or the PEM
 * base64-encoded. Null when it is neither.
 */
export function enableBankingPrivateKey(value: string | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  const pem = (text: string) => {
    const normalized = text.replace(/\\n/g, "\n").trim();
    return /^-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+-----END [A-Z ]*PRIVATE KEY-----$/.test(
      normalized,
    )
      ? `${normalized}\n`
      : null;
  };
  if (raw.startsWith("-----BEGIN")) return pem(raw);
  try {
    return pem(atob(raw.replace(/\s+/g, "")));
  } catch {
    return null;
  }
}

/**
 * The application's id and key, or null when either is missing or the key
 * is unreadable. Whoever the user is: closing a session needs only these.
 */
export function enableBankingAppConfig(
  env: Record<string, string | undefined>,
): EnableBankingConfig | null {
  const appId = env.ENABLE_BANKING_APP_ID?.trim();
  const privateKey = enableBankingPrivateKey(env.ENABLE_BANKING_PRIVATE_KEY);
  return appId && privateKey ? { appId, privateKey } : null;
}

/**
 * The configuration for `userId`, or null when the source is closed to
 * them: their id is not in ENABLE_BANKING_ALLOWED_USER_IDS, or the app id
 * or a readable private key is missing.
 */
export function enableBankingConfig(
  env: Record<string, string | undefined>,
  userId: string | null | undefined,
): EnableBankingConfig | null {
  const allowed = enableBankingAllowedUserIds(env.ENABLE_BANKING_ALLOWED_USER_IDS);
  return userId && allowed.includes(userId) ? enableBankingAppConfig(env) : null;
}

// ═══════════════════════════════════════════════════════════════
// JWT
// ═══════════════════════════════════════════════════════════════

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const utf8 = (text: string) => new TextEncoder().encode(text);

/**
 * The request JWT: header { typ: "JWT", alg: "RS256", kid: <app id> },
 * body { iss: "enablebanking.com", aud: "api.enablebanking.com", iat, exp }.
 * `signRs256` returns the RS256 (RSA PKCS#1 v1.5, SHA-256) signature of its
 * input with the app's private key; the Node action passes node:crypto's.
 */
export function enableBankingJwt(
  appId: string,
  nowMs: number,
  signRs256: (signingInput: string) => Uint8Array,
  ttlSeconds = ENABLE_BANKING_JWT_TTL_S,
): string {
  const iat = Math.floor(nowMs / 1000);
  const header = base64Url(utf8(JSON.stringify({ typ: "JWT", alg: "RS256", kid: appId })));
  const body = base64Url(
    utf8(
      JSON.stringify({
        iss: "enablebanking.com",
        aud: "api.enablebanking.com",
        iat,
        exp: iat + Math.min(ttlSeconds, 24 * 60 * 60),
      }),
    ),
  );
  const signingInput = `${header}.${body}`;
  return `${signingInput}.${base64Url(signRs256(signingInput))}`;
}

// ═══════════════════════════════════════════════════════════════
// Authorization and session
// ═══════════════════════════════════════════════════════════════

/** An instant as Enable Banking's RFC 3339 date-time with offset. */
export function enableBankingDateTime(ms: number): string {
  return new Date(ms).toISOString().replace("Z", "+00:00");
}

/** The body of POST /auth for PayPal in `country`. */
export function enableBankingAuthRequest(input: {
  country: EnableBankingCountry;
  psuType: "personal" | "business";
  state: string;
  redirectUrl: string;
  nowMs: number;
  language?: string;
}) {
  return {
    access: { valid_until: enableBankingDateTime(input.nowMs + ENABLE_BANKING_CONSENT_MS) },
    aspsp: { name: ENABLE_BANKING_PAYPAL_ASPSP, country: input.country },
    state: input.state,
    redirect_url: input.redirectUrl,
    psu_type: input.psuType,
    ...(input.language && /^[a-z]{2}$/.test(input.language) ? { language: input.language } : {}),
  };
}

/** The redirect URL of POST /auth's answer, or null when it is not https. */
export function enableBankingAuthUrl(body: unknown): string | null {
  const url = isRecord(body) && typeof body.url === "string" ? body.url : "";
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** What an enablebanking connection stores, encrypted, in `session`. */
export interface EnableBankingSession {
  sessionId: string;
  /** The account uids the consent covers */
  accounts: string[];
}

/** The decrypted `session` JSON, or null when it is not one. */
export function parseEnableBankingSession(json: string): EnableBankingSession | null {
  try {
    const value: unknown = JSON.parse(json);
    if (!isRecord(value) || typeof value.sessionId !== "string" || !value.sessionId) return null;
    const accounts = Array.isArray(value.accounts)
      ? value.accounts.filter((a): a is string => typeof a === "string" && a.length > 0)
      : [];
    return { sessionId: value.sessionId, accounts };
  } catch {
    return null;
  }
}

/**
 * POST /sessions' answer as the session to store and the end of consent
 * (ms; `fallbackExpiresAt` when Enable Banking names none). Null without a
 * session id. Only the account uids are kept, never an IBAN, a name or an
 * address.
 */
export function mapEnableBankingSession(
  body: unknown,
  fallbackExpiresAt: number,
): { session: EnableBankingSession; consentExpiresAt: number } | null {
  if (!isRecord(body) || typeof body.session_id !== "string" || !body.session_id) return null;
  const accounts = (Array.isArray(body.accounts) ? body.accounts : [])
    .map((account) => (isRecord(account) && typeof account.uid === "string" ? account.uid : ""))
    .filter(Boolean);
  const validUntil =
    isRecord(body.access) && typeof body.access.valid_until === "string"
      ? Date.parse(body.access.valid_until)
      : Number.NaN;
  return {
    session: { sessionId: body.session_id, accounts: [...new Set(accounts)] },
    consentExpiresAt: Number.isFinite(validUntil) ? validUntil : fallbackExpiresAt,
  };
}

/** The first day every sync reads (date_from, UTC): 90 days with today. */
export function enableBankingDateFrom(nowMs: number): string {
  return new Date(nowMs - (ENABLE_BANKING_HISTORY_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
}

// ═══════════════════════════════════════════════════════════════
// Response shapes (the fields read; Enable Banking sends more)
// ═══════════════════════════════════════════════════════════════

export interface EnableBankingAmount {
  currency?: string;
  amount?: string;
}

export interface EnableBankingBalance {
  name?: string;
  balance_amount?: EnableBankingAmount;
  balance_type?: string;
  last_change_date_time?: string;
  reference_date?: string;
}

export interface EnableBankingBalancesResponse {
  balances?: EnableBankingBalance[];
}

export interface EnableBankingTransaction {
  entry_reference?: string | null;
  transaction_amount?: EnableBankingAmount;
  creditor?: { name?: string | null } | null;
  debtor?: { name?: string | null } | null;
  bank_transaction_code?: { description?: string | null } | null;
  credit_debit_indicator?: string;
  status?: string;
  booking_date?: string | null;
  value_date?: string | null;
  transaction_date?: string | null;
  remittance_information?: string[] | null;
  note?: string | null;
}

export interface EnableBankingTransactionsResponse {
  transactions?: EnableBankingTransaction[];
  continuation_key?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// ═══════════════════════════════════════════════════════════════
// Mappers
// ═══════════════════════════════════════════════════════════════

/** An amount ("1.23", maybe signed) as a number; NaN when unreadable. */
function amount(value: EnableBankingAmount | undefined): number {
  const text = value?.amount?.trim();
  return text && /^[+-]?\d+(\.\d+)?$/.test(text) ? Number(text) : Number.NaN;
}

/**
 * The balance types read as the account's balance, best first: booked
 * balances (closing, then interim), then the instant balance, then the
 * available ones. Any other type is used only when none of these is listed.
 */
export const ENABLE_BANKING_BALANCE_PREFERENCE = [
  "CLBD",
  "ITBD",
  "XPCD",
  "ITAV",
  "CLAV",
] as const;

/** The types read as the available part, best first. */
const AVAILABLE_PREFERENCE = ["ITAV", "CLAV", "FWAV"];

function rank(type: string | undefined, preference: readonly string[]): number {
  const index = preference.indexOf((type ?? "").toUpperCase());
  return index === -1 ? preference.length : index;
}

/**
 * The balances of every account of a session, one per currency. Each
 * account counts once per currency, with its preferred balance type
 * (ENABLE_BANKING_BALANCE_PREFERENCE); accounts in the same currency add
 * up, as one PayPal account's currencies may come as separate accounts.
 * `asOf` is the time of the request: Enable Banking reads the balance live,
 * and one form for every sync keeps the stored ones comparable.
 */
export function mapEnableBankingBalances(
  accounts: EnableBankingBalancesResponse[],
  requestedAt: string,
): PaypalBalanceRecord[] {
  // `available` adds each account's available part, or its balance when it
  // reports none, so the sum does not depend on the order of the accounts;
  // it is kept only when at least one account reported an available part
  const totals = new Map<string, { balance: number; available: number; anyAvailable: boolean }>();
  for (const account of accounts) {
    const byCurrency = new Map<string, EnableBankingBalance[]>();
    for (const entry of account.balances ?? []) {
      const currency = (entry.balance_amount?.currency ?? "").trim().toUpperCase();
      if (!Number.isFinite(amount(entry.balance_amount))) continue;
      byCurrency.set(currency, [...(byCurrency.get(currency) ?? []), entry]);
    }
    for (const [currency, entries] of byCurrency) {
      const best = (preference: readonly string[]) =>
        [...entries].sort(
          (a, b) => rank(a.balance_type, preference) - rank(b.balance_type, preference),
        )[0];
      const balance = amount(best(ENABLE_BANKING_BALANCE_PREFERENCE).balance_amount);
      const availableEntry = best(AVAILABLE_PREFERENCE);
      const available =
        rank(availableEntry.balance_type, AVAILABLE_PREFERENCE) < AVAILABLE_PREFERENCE.length
          ? amount(availableEntry.balance_amount)
          : undefined;
      const total = totals.get(currency);
      totals.set(currency, {
        balance: round2((total?.balance ?? 0) + balance),
        available: round2((total?.available ?? 0) + (available ?? balance)),
        anyAvailable: (total?.anyAvailable ?? false) || available !== undefined,
      });
    }
  }
  const records: PaypalBalanceRecord[] = [];
  for (const [currency, total] of totals) {
    const { balance } = total;
    const available = total.anyAvailable ? total.available : undefined;
    const record: PaypalBalanceRecord = {
      currency,
      balance,
      ...(available !== undefined ? { available } : {}),
      asOf: requestedAt,
    };
    if (isValidPaypalBalance(record)) records.push(record);
  }
  return records.sort((a, b) => a.currency.localeCompare(b.currency));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Statuses whose transaction moved no money (cancelled, rejected, scheduled). */
const NO_MOVE_STATUSES = new Set(["CNCL", "RJCT", "SCHD"]);

/**
 * A 53-bit hash (cyrb53) as hex: the id of a transaction Enable Banking
 * names no entry reference for. Not a security hash.
 */
function hashHex(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * One transaction as a record without its id (mapEnableBankingTransactions
 * assigns it); null when it lacks a day, a currency or an amount.
 *
 * - The amount is signed by credit_debit_indicator (DBIT is money out,
 *   CRDT money in); without either, the amount keeps its own sign.
 *   Enable Banking reports no fee: gross and net are the same.
 * - The day is the booking date, else the transaction or value date. No
 *   time is reported.
 * - The counterparty is the creditor of money out and the debtor of money
 *   in (the other one when that is missing). No account number or address
 *   is kept.
 * - The status is Enable Banking's code (BOOK, PDNG, …; transactionDisplay.ts
 *   reads PDNG as pending), the type the bank transaction code's description,
 *   the description the remittance information, else the note.
 */
function mapTransaction(
  tx: EnableBankingTransaction,
): Omit<PaypalTransactionRecord, "paypalTransactionId"> | null {
  const date = [tx.booking_date, tx.transaction_date, tx.value_date].find(
    (d): d is string => typeof d === "string" && DAY.test(d),
  );
  const currency = (tx.transaction_amount?.currency ?? "").trim().toUpperCase();
  const raw = amount(tx.transaction_amount);
  if (!date || !Number.isFinite(raw)) return null;
  const indicator = (tx.credit_debit_indicator ?? "").trim().toUpperCase();
  const net = round2(
    indicator === "DBIT" ? -Math.abs(raw) : indicator === "CRDT" ? Math.abs(raw) : raw,
  );
  const debit = net < 0 || indicator === "DBIT";
  const status = (tx.status ?? "").trim().toUpperCase() || undefined;
  const impact: PaypalBalanceImpact =
    net === 0 || (status && NO_MOVE_STATUSES.has(status)) ? "memo" : net > 0 ? "credit" : "debit";
  const creditor = paypalText(tx.creditor?.name ?? undefined);
  const debtor = paypalText(tx.debtor?.name ?? undefined);
  const remittance = (tx.remittance_information ?? []).filter((r) => typeof r === "string");

  const record: Omit<PaypalTransactionRecord, "paypalTransactionId"> = {
    date,
    gross: net,
    fee: 0,
    net,
    currency,
    counterpartyName: debit ? (creditor ?? debtor) : (debtor ?? creditor),
    type: paypalText(tx.bank_transaction_code?.description ?? undefined),
    status,
    balanceImpact: impact,
    description: paypalText(remittance.join(" ")) ?? paypalText(tx.note ?? undefined),
  };
  // Optional fields left out are absent, not undefined, so a stored row
  // compares equal to the same record again
  for (const key of Object.keys(record) as (keyof typeof record)[]) {
    if (record[key] === undefined) delete record[key];
  }
  return record;
}

export interface EnableBankingTransactionsMapped {
  /** One per transaction id, oldest first */
  transactions: PaypalTransactionRecord[];
  /** Transactions left out: unreadable, or pending without a reference */
  skipped: number;
}

/**
 * Every account's transactions as records, oldest first. The id is
 * Enable Banking's entry_reference (the ASPSP's own transaction id, stable
 * across sessions). A booked transaction without one gets "EB-" and a hash
 * of its day, amount, counterparty and text, numbered when the same
 * values come twice in one read; a pending one without one is left out,
 * since its booked version would be stored a second time under another id.
 * The same id twice keeps its last occurrence.
 */
export function mapEnableBankingTransactions(
  transactions: EnableBankingTransaction[],
): EnableBankingTransactionsMapped {
  const byId = new Map<string, PaypalTransactionRecord>();
  const seenHashes = new Map<string, number>();
  let skipped = 0;
  for (const tx of transactions) {
    const mapped = mapTransaction(tx);
    const reference = paypalText(tx.entry_reference ?? undefined, 64);
    if (!mapped || (!reference && mapped.status !== "BOOK")) {
      skipped++;
      continue;
    }
    let id = reference;
    if (!id) {
      const key = hashHex(
        [
          mapped.date,
          mapped.net,
          mapped.currency,
          mapped.counterpartyName ?? "",
          mapped.description ?? "",
        ].join("|"),
      );
      const count = (seenHashes.get(key) ?? 0) + 1;
      seenHashes.set(key, count);
      id = `EB-${key}${count > 1 ? `-${count}` : ""}`;
    }
    const record: PaypalTransactionRecord = { paypalTransactionId: id, ...mapped };
    if (!isValidPaypalTransaction(record)) {
      skipped++;
      continue;
    }
    byId.set(id, record);
  }
  const sorted = [...byId.values()].sort((a, b) => a.date.localeCompare(b.date));
  return { transactions: sorted, skipped };
}

// ═══════════════════════════════════════════════════════════════
// Errors
// ═══════════════════════════════════════════════════════════════

/**
 * An Enable Banking response that was not OK. Carries the status (read by
 * classifyProviderFailure) and Enable Banking's error code (`error`, e.g.
 * EXPIRED_SESSION), never the body text: the message is safe to log.
 */
export class EnableBankingHttpError extends Error {
  status: number;
  errorCode?: string;
  retryAfterMs?: number;
  constructor(status: number, errorCode: string | undefined, path: string, retryAfterMs?: number) {
    super(`Enable Banking API ${status}${errorCode ? ` ${errorCode}` : ""} for ${path}`);
    this.name = "EnableBankingHttpError";
    this.status = status;
    this.errorCode = errorCode;
    this.retryAfterMs = retryAfterMs;
  }
}

/** The `error` code of an Enable Banking error body (ErrorResponse). */
export function enableBankingErrorCode(body: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(body);
    const code = isRecord(parsed) && typeof parsed.error === "string" ? parsed.error : undefined;
    return code && /^[A-Z0-9_]{1,64}$/.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

/** Error codes meaning the session or consent is over: the user reconnects. */
const CONSENT_ERRORS = new Set([
  "EXPIRED_SESSION",
  "REVOKED_SESSION",
  "CLOSED_SESSION",
  "SESSION_DOES_NOT_EXIST",
  "ASPSP_PSU_ACTION_REQUIRED",
  "ASPSP_ACCOUNT_NOT_ACCESSIBLE",
]);

/** Error codes of a busy or slow bank: retried by the next sync. */
const TRANSIENT_ERRORS = new Set(["ASPSP_TIMEOUT", "ASPSP_RATE_LIMIT_EXCEEDED", "ASPSP_ERROR"]);

export type EnableBankingFailureStatus = "needs_reauth" | "transient_error" | "error";

/**
 * Status and user error code for an enablebanking connection whose call
 * threw `error`. A 401 or an ended session or consent needs the user to
 * reconnect (paypalConsentExpired); a busy bank or network failure is
 * retried by the next sync.
 */
export function enableBankingFailure(error: unknown): {
  status: EnableBankingFailureStatus;
  errorMessage: UserErrorCode;
} {
  const http = error instanceof EnableBankingHttpError ? error : undefined;
  if (http && (http.status === 401 || (http.errorCode && CONSENT_ERRORS.has(http.errorCode)))) {
    return { status: "needs_reauth", errorMessage: "paypalConsentExpired" };
  }
  if (
    (http?.errorCode && TRANSIENT_ERRORS.has(http.errorCode)) ||
    classifyProviderFailure(error) === "transient"
  ) {
    return { status: "transient_error", errorMessage: "enableBankingUnavailable" };
  }
  return { status: "error", errorMessage: "enableBankingSyncFailed" };
}
