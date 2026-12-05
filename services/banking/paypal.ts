/**
 * The one PayPal record shape every source writes (docs/paypal.md).
 *
 * A PayPal connection is fed by a CSV activity export (paypalCsv.ts), the
 * PayPal REST reporting API or Enable Banking. Each source has its own
 * pure mapper in services/banking/paypal*.ts that produces these records,
 * and every one of them is stored through the same Convex upsert
 * (frontend/convex/paypal.ts writePaypalData), so the sources cannot
 * drift apart.
 *
 * Framework-free: imported by Convex functions, the app and vitest.
 */

/** Where a PayPal connection's data comes from. */
export const PAYPAL_SOURCES = ["csv", "paypal_api", "enablebanking"] as const;
export type PaypalSource = (typeof PAYPAL_SOURCES)[number];

export const PAYPAL_ACCOUNT_TYPES = ["personal", "business"] as const;
export type PaypalAccountType = (typeof PAYPAL_ACCOUNT_TYPES)[number];

/** How a transaction moved the balance (PayPal's "Balance Impact"). */
export const PAYPAL_BALANCE_IMPACTS = ["credit", "debit", "memo"] as const;
export type PaypalBalanceImpact = (typeof PAYPAL_BALANCE_IMPACTS)[number];

/**
 * Transactions accepted per import or sync call. The upsert looks each
 * one up by its own index range, and Convex allows 4,096 index ranges per
 * function, so a call must stay well below that (the same cap as the DKB
 * depot import, convex/depotTrades.ts MAX_TRADES_PER_IMPORT). A longer
 * file or sync window is sent in parts (chunkPaypalWrite).
 */
export const MAX_PAYPAL_TRANSACTIONS_PER_WRITE = 2000;

/** Balances accepted per call (one per currency; PayPal holds ~25). */
export const MAX_PAYPAL_BALANCES_PER_WRITE = 100;

/** Longest stored text field; longer text is cut by the mappers. */
export const PAYPAL_TEXT_MAX = 300;

/**
 * Text as stored: whitespace runs as one space, cut to `max`
 * (PAYPAL_TEXT_MAX); undefined when blank. Every mapper uses it.
 */
export function paypalText(value: string | undefined, max = PAYPAL_TEXT_MAX): string | undefined {
  const trimmed = value?.trim().replace(/\s+/g, " ");
  return trimmed ? trimmed.slice(0, max) : undefined;
}

/** Longest connection label. */
export const PAYPAL_LABEL_MAX = 80;

/** One PayPal transaction, as every source maps it. */
export interface PaypalTransactionRecord {
  /** PayPal's transaction id; unique per connection (the upsert key) */
  paypalTransactionId: string;
  /**
   * Day of the transaction, YYYY-MM-DD: in the account's time zone from a
   * CSV export, in UTC from the REST API (which reports no time zone)
   */
  date: string;
  /** Time of day, HH:MM:SS, when known; same time zone as `date` */
  time?: string;
  /** Amount before fees, signed: negative = money out */
  gross: number;
  /** PayPal's fee, signed as PayPal reports it (negative = charged) */
  fee: number;
  /** gross + fee: what moved the balance */
  net: number;
  /** ISO 4217, upper case */
  currency: string;
  /** Merchant or person on the other side */
  counterpartyName?: string;
  /** PayPal's transaction type, as reported (e.g. "Express Checkout Payment") */
  type?: string;
  /** PayPal's status, as reported (e.g. "Completed", "Abgeschlossen") */
  status?: string;
  balanceImpact?: PaypalBalanceImpact;
  /** The transaction this one refers to (a refund's payment, a conversion's pair) */
  referenceTransactionId?: string;
  /** Item title, subject or note */
  description?: string;
}

/** One currency balance of a PayPal account. */
export interface PaypalBalanceRecord {
  /** ISO 4217, upper case */
  currency: string;
  /** Total balance in the currency, signed (negative = owed to PayPal) */
  balance: number;
  /** Available part, when the source reports it */
  available?: number;
  /**
   * When the balance was true: YYYY-MM-DD, or YYYY-MM-DDTHH:MM:SS (local
   * time, a CSV row) or an ISO 8601 instant (an API). A stored balance is
   * only replaced by one at least as recent.
   */
  asOf: string;
}

const CURRENCY = /^[A-Z]{3}$/;
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;
const AS_OF = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

const shortText = (value: string | undefined, max = PAYPAL_TEXT_MAX) =>
  value === undefined || (value.length > 0 && value.length <= max);

/** Whether a record is one the store accepts (the mutation checks every row). */
export function isValidPaypalTransaction(t: PaypalTransactionRecord): boolean {
  return (
    typeof t.paypalTransactionId === "string" &&
    shortText(t.paypalTransactionId, 64) &&
    DAY.test(t.date) &&
    (t.time === undefined || TIME.test(t.time)) &&
    Number.isFinite(t.gross) &&
    Number.isFinite(t.fee) &&
    Number.isFinite(t.net) &&
    CURRENCY.test(t.currency) &&
    shortText(t.counterpartyName) &&
    shortText(t.type) &&
    shortText(t.status) &&
    (t.balanceImpact === undefined ||
      PAYPAL_BALANCE_IMPACTS.includes(t.balanceImpact)) &&
    shortText(t.referenceTransactionId, 64) &&
    shortText(t.description)
  );
}

export function isValidPaypalBalance(b: PaypalBalanceRecord): boolean {
  return (
    CURRENCY.test(b.currency) &&
    Number.isFinite(b.balance) &&
    (b.available === undefined || Number.isFinite(b.available)) &&
    AS_OF.test(b.asOf)
  );
}

/** The record fields, in a fixed order (what a stored row is compared on). */
const TRANSACTION_FIELDS = [
  "paypalTransactionId",
  "date",
  "time",
  "gross",
  "fee",
  "net",
  "currency",
  "counterpartyName",
  "type",
  "status",
  "balanceImpact",
  "referenceTransactionId",
  "description",
] as const satisfies readonly (keyof PaypalTransactionRecord)[];

/**
 * The record as a patch of a stored row: every field present, an absent
 * optional one as undefined, so the patch clears what the source dropped.
 */
export function paypalTransactionPatch(
  t: PaypalTransactionRecord,
): PaypalTransactionRecord {
  const patch: Record<string, unknown> = {};
  for (const field of TRANSACTION_FIELDS) patch[field] = t[field];
  return patch as unknown as PaypalTransactionRecord;
}

/** Whether a stored row already holds exactly this record. */
export function samePaypalTransaction(
  stored: Partial<PaypalTransactionRecord>,
  incoming: PaypalTransactionRecord,
): boolean {
  return TRANSACTION_FIELDS.every((f) => stored[f] === incoming[f]);
}

/**
 * Whether an incoming balance replaces the stored one: it is at least as
 * recent (an older export must not roll the balance back) and differs.
 */
export function paypalBalanceChanged(
  stored: { currentBalance: number; availableBalance?: number; asOf: string },
  incoming: PaypalBalanceRecord,
): boolean {
  if (incoming.asOf < stored.asOf) return false;
  return (
    incoming.asOf !== stored.asOf ||
    incoming.balance !== stored.currentBalance ||
    incoming.available !== stored.availableBalance
  );
}

/** A label as stored: trimmed, cut to PAYPAL_LABEL_MAX, none when blank. */
export function paypalLabel(label: string | undefined): string | undefined {
  const trimmed = label?.trim().slice(0, PAYPAL_LABEL_MAX);
  return trimmed ? trimmed : undefined;
}

/**
 * How long a synced connection may sit in `syncing` without a write
 * before its sync counts as dead. Convex stops an action after 10
 * minutes, and a sync writes after every window it stores, so a sync
 * that is still alive has written well within this.
 */
export const PAYPAL_SYNC_STALE_MS = 15 * 60 * 1000;

/**
 * Whether a connection's sync is running now: `syncing` and written to
 * (`updatedAt`) within PAYPAL_SYNC_STALE_MS. A `syncing` status older than
 * that was left by a sync that died; the connection may sync again.
 */
export function isPaypalSyncRunning(
  connection: { status: string; updatedAt: number },
  nowMs: number,
): boolean {
  return connection.status === "syncing" && nowMs - connection.updatedAt < PAYPAL_SYNC_STALE_MS;
}

/** What one call to the store carries, whatever the source. */
export interface PaypalWriteData {
  transactions: PaypalTransactionRecord[];
  balances: PaypalBalanceRecord[];
  /**
   * The balances are the account's complete list (an API read), so a
   * stored currency missing from it is deleted. A CSV covers a period
   * only and keeps the currencies it does not mention.
   */
  replaceBalances?: boolean;
}

/**
 * Records split into calls the store accepts, at most `size`
 * (MAX_PAYPAL_TRANSACTIONS_PER_WRITE) transactions each. The balances and
 * replaceBalances go with the last call only, so a complete balance list
 * never deletes anything before the history is stored and the snapshot
 * follows the whole write. Always at least one call, so balances without
 * transactions are still sent.
 */
export function chunkPaypalWrite(
  data: PaypalWriteData,
  size = MAX_PAYPAL_TRANSACTIONS_PER_WRITE,
): PaypalWriteData[] {
  if (data.transactions.length <= size) return [data];
  const chunks: PaypalWriteData[] = [];
  for (let i = 0; i < data.transactions.length; i += size) {
    chunks.push({ transactions: data.transactions.slice(i, i + size), balances: [] });
  }
  const last = chunks.length - 1;
  chunks[last] = { ...data, transactions: chunks[last].transactions };
  return chunks;
}
