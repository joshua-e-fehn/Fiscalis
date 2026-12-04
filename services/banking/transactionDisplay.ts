/**
 * How a bank transaction reads on the Transactions page (ENG-190), and
 * the row both bank and PayPal transactions are listed as (ENG-328).
 *
 * Plaid signs amounts from the account's side: positive is money leaving
 * the account (a debit), negative is money arriving (a credit). The page
 * shows the user's view instead: credits positive, debits negative.
 */

export type TransactionDirection = "debit" | "credit";

/** A row's direction from its signed amount (TransactionRow.amount). */
export function rowDirection(amount: number): TransactionDirection {
  return amount < 0 ? "debit" : "credit";
}

/** The amount as the user reads it: money in positive, money out negative. */
export function signedTransactionAmount(plaidAmount: number): number {
  return plaidAmount === 0 ? 0 : -plaidAmount;
}

/**
 * The currency to show a transaction in: its own, else its account's,
 * else ISO 4217 "XXX" (no currency).
 */
export function transactionCurrency(
  transactionCurrency: string | undefined,
  accountCurrency: string | undefined,
): string {
  return transactionCurrency ?? accountCurrency ?? "XXX";
}

/** A date filter is valid when each bound is YYYY-MM-DD and from <= to. */
export function normalizeDateRange(
  from: string,
  to: string,
): { startDate?: string; endDate?: string } {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  let startDate = iso.test(from) ? from : undefined;
  let endDate = iso.test(to) ? to : undefined;
  if (startDate && endDate && startDate > endDate) {
    [startDate, endDate] = [endDate, startDate];
  }
  return { startDate, endDate };
}

// ═══════════════════════════════════════════════════════════════
// One row per transaction, bank or PayPal (docs/paypal.md)
// ═══════════════════════════════════════════════════════════════

/**
 * A transaction as the Transactions page lists it, whichever table it
 * comes from: Plaid bank transactions and PayPal transactions are merged
 * by date into one list (convex/banking.ts listTransactions).
 */
export interface TransactionRow {
  /** The stored document's id */
  id: string;
  source: "bank" | "paypal";
  /** YYYY-MM-DD */
  date: string;
  /** Merchant or counterparty; absent when the source names none */
  title?: string;
  /** The bank's own description, or PayPal's item title or type */
  detail?: string;
  /** Money in positive, money out negative */
  amount: number;
  /** ISO 4217; a bank row without one uses its account's */
  currency?: string;
  pending: boolean;
  /** Plaid account id (bank rows) */
  accountId?: string;
  /** PayPal connection id (PayPal rows) */
  connectionId?: string;
  /** PayPal's fee when it charged one (negative = charged) */
  fee?: number;
  /**
   * A bank row that is the bank leg of a PayPal transaction (ENG-331,
   * services/banking/paypalMatch.ts): money moved between the user's own
   * accounts, which the PayPal row already shows. It is named by the
   * PayPal counterparty and is never spending: a spending or category
   * total must skip it.
   */
  paypalTransfer?: boolean;
}

/** The PayPal fields a row is named by. */
interface PaypalNaming {
  counterpartyName?: string;
  description?: string;
  type?: string;
}

/** A PayPal transaction's name: its counterparty, else its text or type. */
function paypalTitle(t: PaypalNaming): string | undefined {
  return t.counterpartyName ?? t.description ?? t.type;
}

/**
 * A Plaid transaction as a row: the merchant first, the bank's text below.
 * With `paypal`, the PayPal transaction it is the bank leg of: a transfer
 * named by PayPal's counterparty, the bank's own name below.
 */
export function bankTransactionRow(
  t: {
    _id: string;
    date: string;
    name: string;
    merchantName?: string;
    amount: number;
    currency?: string;
    pending: boolean;
    accountId: string;
  },
  paypal?: PaypalNaming,
): TransactionRow {
  const bankTitle = t.merchantName ?? t.name;
  const row: TransactionRow = {
    id: t._id,
    source: "bank",
    date: t.date,
    title: bankTitle,
    detail: t.merchantName && t.merchantName !== t.name ? t.name : undefined,
    amount: signedTransactionAmount(t.amount),
    currency: t.currency,
    pending: t.pending,
    accountId: t.accountId,
  };
  if (!paypal) return row;
  const title = paypalTitle(paypal) ?? bankTitle;
  return {
    ...row,
    title,
    detail: title !== bankTitle ? bankTitle : row.detail,
    paypalTransfer: true,
  };
}

/**
 * PayPal's word for "pending" in the CSV languages, the REST API's status
 * code (P) and Enable Banking's (PDNG), lower case.
 */
const PAYPAL_PENDING = new Set([
  "pending",
  "ausstehend",
  "en attente",
  "in sospeso",
  "pendiente",
  "pendente",
  "p",
  "pdng",
]);

/** Whether PayPal's status text (as reported) means not yet booked. */
export function isPaypalPending(status: string | undefined): boolean {
  return !!status && PAYPAL_PENDING.has(status.trim().toLowerCase());
}

/**
 * A PayPal transaction as a row. The amount is the net (what moved the
 * balance); the fee is kept apart so the page can name it.
 */
export function paypalTransactionRow(t: {
  _id: string;
  connectionId: string;
  date: string;
  gross: number;
  fee: number;
  net: number;
  currency: string;
  counterpartyName?: string;
  type?: string;
  status?: string;
  description?: string;
}): TransactionRow {
  const title = paypalTitle(t);
  const detail = [t.description, t.type].find((d) => d && d !== title);
  return {
    id: t._id,
    source: "paypal",
    date: t.date,
    title,
    detail,
    amount: t.net === 0 ? 0 : t.net,
    currency: t.currency,
    pending: isPaypalPending(t.status),
    connectionId: t.connectionId,
    fee: t.fee !== 0 ? t.fee : undefined,
  };
}
