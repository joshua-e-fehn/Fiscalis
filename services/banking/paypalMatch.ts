/**
 * Bank legs of PayPal payments (ENG-331, docs/paypal.md).
 *
 * A payment through PayPal can show up twice: once in PayPal (to the
 * merchant) and once on the bank account PayPal debited for it. The same
 * goes the other way for a withdrawal from PayPal to the bank. The bank
 * leg is a transfer between the user's own accounts, so it is linked to
 * its PayPal transaction (plaidTransactions.paypalMatchId), shown under
 * the PayPal counterparty's name and never counted as spending.
 *
 * A bank transaction is a PayPal leg when its text names PayPal or
 * PayPal's SEPA creditor id. It matches a PayPal transaction of the same
 * user with the same absolute amount and currency within ±3 days, one to
 * one: a bank leg with several candidates, or a candidate several bank
 * legs could be, stays unmatched.
 *
 * Framework-free: imported by Convex functions and vitest.
 */

/** Days a bank leg may lie before or after its PayPal transaction. */
export const PAYPAL_MATCH_DAYS = 3;

/** PayPal (Europe)'s SEPA direct debit creditor id. */
export const PAYPAL_SEPA_CREDITOR_ID = "LU96ZZZ0000000000000000058";

/** The fields of a stored bank transaction (plaidTransactions) read here. */
export interface BankLeg<Id extends string = string> {
  id: Id;
  /** YYYY-MM-DD */
  date: string;
  /** Plaid's sign: positive is money out of the bank account */
  amount: number;
  /** The transaction's currency, else its account's */
  currency?: string;
  name: string;
  merchantName?: string;
}

/** The fields of a stored PayPal transaction (paypalTransactions) read here. */
export interface PaypalLeg<Id extends string = string> {
  id: Id;
  connectionId: string;
  paypalTransactionId: string;
  /** YYYY-MM-DD */
  date: string;
  /** Signed: negative is money out of PayPal */
  net: number;
  currency: string;
  balanceImpact?: "credit" | "debit" | "memo";
  referenceTransactionId?: string;
  /** PayPal's type: the REST event group or the CSV "Type" column */
  type?: string;
}

/**
 * Whether a bank transaction's text names PayPal: "paypal" anywhere in
 * its name or merchant (any case), or PayPal's SEPA creditor id (any
 * spacing).
 */
export function isPaypalBankTransaction(t: {
  name: string;
  merchantName?: string;
}): boolean {
  const text = `${t.name} ${t.merchantName ?? ""}`;
  if (/paypal/i.test(text)) return true;
  return text.replace(/\s+/g, "").toUpperCase().includes(PAYPAL_SEPA_CREDITOR_ID);
}

/** Whole days from `a` to `b` (YYYY-MM-DD); NaN when either is unreadable. */
function daysBetween(a: string, b: string): number {
  return (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;
}

/** The day `days` after `date` (YYYY-MM-DD); negative goes back. */
export function addDays(date: string, days: number): string {
  const time = Date.parse(`${date}T00:00:00Z`);
  return new Date(time + days * 86_400_000).toISOString().slice(0, 10);
}

const cents = (amount: number) => Math.round(Math.abs(amount) * 100);

const sameCurrency = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();

/**
 * PayPal's names for a currency conversion: the REST event group
 * "Currency conversion" (paypalRest.ts EVENT_CODE_GROUPS, T02) and the
 * CSV types "General Currency Conversion" and "Allgemeine
 * Währungsumrechnung".
 */
const CONVERSION_TYPE = /currency conversion|währungsumrechnung/i;

/**
 * Whether a PayPal transaction is one side of a currency conversion. A
 * purchase in another currency paid from the bank is booked as a deposit
 * from the bank, a conversion out of that currency and into the payment's,
 * and the payment. The conversion's first side has the bank leg's amount,
 * currency and direction but is never the bank's counterpart. Known by its
 * type, or, under a type in another language, by its other side: a row of
 * the same connection, day and reference in another currency, the other
 * way.
 */
function isConversion<P extends string>(p: PaypalLeg<P>, paypal: PaypalLeg<P>[]): boolean {
  if (p.type && CONVERSION_TYPE.test(p.type)) return true;
  const ref = p.referenceTransactionId;
  return (
    !!ref &&
    paypal.some(
      (o) =>
        o !== p &&
        o.connectionId === p.connectionId &&
        o.date === p.date &&
        o.referenceTransactionId === ref &&
        !sameCurrency(o.currency, p.currency) &&
        Math.sign(o.net) === -Math.sign(p.net),
    )
  );
}

/**
 * The PayPal transactions a bank leg can be, after dropping funding legs:
 * PayPal books a purchase paid from the bank as the payment (money out,
 * like the bank leg) plus a deposit from the bank (money in, the other
 * way). Both have the bank leg's amount. When both are candidates, in one
 * connection on the same day or one referring to the other, the deposit
 * goes and the payment, which names the merchant, stays. A withdrawal to
 * the bank after a refund pairs the same way. Conversion rows are never
 * candidates (isConversion).
 */
function candidates<B extends string, P extends string>(
  bank: BankLeg<B>,
  paypal: PaypalLeg<P>[],
): PaypalLeg<P>[] {
  if (!bank.currency || bank.amount === 0 || !isPaypalBankTransaction(bank)) {
    return [];
  }
  const currency = bank.currency;
  const amount = cents(bank.amount);
  const found = paypal.filter(
    (p) =>
      p.balanceImpact !== "memo" &&
      p.net !== 0 &&
      sameCurrency(p.currency, currency) &&
      cents(p.net) === amount &&
      Math.abs(daysBetween(bank.date, p.date)) <= PAYPAL_MATCH_DAYS &&
      !isConversion(p, paypal),
  );
  // The user's view: money out of the bank is negative, as in PayPal
  const sign = Math.sign(-bank.amount);
  const same = found.filter((p) => Math.sign(p.net) === sign);
  return found.filter(
    (p) =>
      Math.sign(p.net) === sign ||
      !same.some(
        (s) =>
          s.connectionId === p.connectionId &&
          (s.date === p.date ||
            s.referenceTransactionId === p.paypalTransactionId ||
            p.referenceTransactionId === s.paypalTransactionId),
      ),
  );
}

/**
 * The payment in another currency that a funding leg (money the other way
 * than the bank leg: a deposit from the bank) paid for, through a
 * conversion: the row of the same connection it refers to, in another
 * currency and the bank leg's direction, within PAYPAL_MATCH_DAYS. The
 * bank leg is shown as that payment, which names the merchant.
 */
function fundedPayment<B extends string, P extends string>(
  bank: BankLeg<B>,
  funding: PaypalLeg<P>,
  paypal: PaypalLeg<P>[],
): PaypalLeg<P> | undefined {
  const sign = Math.sign(-bank.amount);
  const ref = funding.referenceTransactionId;
  if (!ref || Math.sign(funding.net) === sign) return undefined;
  const found = paypal.filter(
    (p) =>
      p.connectionId === funding.connectionId &&
      p.paypalTransactionId === ref &&
      p.balanceImpact !== "memo" &&
      Math.sign(p.net) === sign &&
      !sameCurrency(p.currency, funding.currency) &&
      Math.abs(daysBetween(funding.date, p.date)) <= PAYPAL_MATCH_DAYS,
  );
  return found.length === 1 ? found[0] : undefined;
}

/**
 * Bank legs matched to their PayPal transaction, one to one: a bank leg
 * is matched when it has exactly one candidate and that candidate is no
 * other bank leg's candidate. Anything ambiguous stays unmatched. A
 * deposit that funded a payment in another currency stands for that
 * payment (fundedPayment). Returns bank id → PayPal id.
 */
export function matchPaypalTransactions<B extends string, P extends string>(
  bank: BankLeg<B>[],
  paypal: PaypalLeg<P>[],
): Map<B, P> {
  const options = new Map<BankLeg<B>, PaypalLeg<P>[]>();
  const claims = new Map<P, number>();
  for (const b of bank) {
    const found = candidates(b, paypal);
    if (found.length === 0) continue;
    options.set(b, found);
    for (const p of found) claims.set(p.id, (claims.get(p.id) ?? 0) + 1);
  }
  const matches = new Map<B, P>();
  for (const [b, found] of options) {
    if (found.length === 1 && claims.get(found[0].id) === 1) {
      matches.set(b.id, (fundedPayment(b, found[0], paypal) ?? found[0]).id);
    }
  }
  return matches;
}

// ═══════════════════════════════════════════════════════════════
// Windows: which rows a recomputation reads and rewrites
// ═══════════════════════════════════════════════════════════════

/**
 * Whether a bank leg is matched depends on the PayPal transactions within
 * PAYPAL_MATCH_DAYS of it and on the bank legs competing for them, which
 * in turn depend on the PayPal transactions near them. A change on a day
 * can therefore move a match up to three windows away.
 */
export const PAYPAL_MATCH_REACH_DAYS = 3 * PAYPAL_MATCH_DAYS;

/**
 * The bank days to recompute after transactions on `dates` were added,
 * changed or removed (on either side), or undefined for none.
 */
export function paypalRematchSpan(
  dates: string[],
): { from: string; to: string } | undefined {
  const valid = dates.filter((d) => Number.isFinite(Date.parse(`${d}T00:00:00Z`)));
  if (valid.length === 0) return undefined;
  const sorted = [...valid].sort();
  return {
    from: addDays(sorted[0], -PAYPAL_MATCH_REACH_DAYS),
    to: addDays(sorted[sorted.length - 1], PAYPAL_MATCH_REACH_DAYS),
  };
}

/**
 * What a recomputation of the bank legs dated `from`..`to` must read so
 * its result is the same as over the whole history: the bank legs
 * competing with them, and every PayPal transaction any of those could be.
 */
export function paypalMatchReadWindow(
  from: string,
  to: string,
): { bankFrom: string; bankTo: string; paypalFrom: string; paypalTo: string } {
  return {
    bankFrom: addDays(from, -2 * PAYPAL_MATCH_DAYS),
    bankTo: addDays(to, 2 * PAYPAL_MATCH_DAYS),
    paypalFrom: addDays(from, -PAYPAL_MATCH_REACH_DAYS),
    paypalTo: addDays(to, PAYPAL_MATCH_REACH_DAYS),
  };
}
