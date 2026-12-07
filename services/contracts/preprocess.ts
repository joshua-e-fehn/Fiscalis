/**
 * Stage 0: Canonicalization, deduplication, noise filtering, retry & refund pairing.
 *
 * Handles both Plaid (`plaidTransactions`) and PayPal (`paypalTransactions`)
 * in a single normalized stream, skipping matched PayPal bank legs so
 * PayPal-billed subscriptions are never double-counted.
 */

import {
  daysBetween,
  parseIsoDate,
  type CivilDate,
} from "./calendar";
import {
  buildFuzzyKeyMap,
  foldText,
  normalizeDescriptor,
  type NormalizedDescriptor,
} from "./normalize";
import {
  toMinorUnits,
  type ContractDirection,
  type ContractInputTransaction,
  type ContractTxnRole,
} from "./types";

export interface CanonicalTxn {
  txnKey: string;
  source: "plaid" | "paypal";
  sourceConnectionId: string;
  accountId: string;
  direction: ContractDirection;
  /** Positive integer minor units */
  amountMinor: number;
  /** Positive major units */
  amountMajor: number;
  currency: string;
  /** Effective civil date (authorizedDate ?? date) */
  effectiveDate: CivilDate;
  effectiveIso: string;
  descriptor: NormalizedDescriptor;
  /** Post-fuzzy-merge merchant key */
  canonicalMerchantKey: string;
  pfcPrimary?: string;
  pfcDetailed?: string;
  paymentChannel?: string;
  transactionCode?: string;
  /** True for fixed monthly P2P/standing-order candidates (e.g. private landlord rent) */
  isP2pRentCandidate: boolean;
  /** True for in-store / retail spend that should be suppressed unless strictly fixed */
  isRetailLike: boolean;
  /** Role assigned during preprocessing (charge, retry, refund) */
  role: ContractTxnRole;
}

const HARD_EXCLUDED_PFC_PRIMARY_EXPENSE = new Set([
  "TRANSFER_IN",
  "TRANSFER_OUT",
  "INCOME",
]);

const HARD_EXCLUDED_PFC_DETAILED = new Set([
  "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT",
  "BANK_FEES_ATM_FEES",
  "TRANSFER_OUT_ACCOUNT_TRANSFER",
  "TRANSFER_IN_ACCOUNT_TRANSFER",
  "TRANSFER_OUT_WITHDRAWAL",
  "TRANSFER_IN_DEPOSIT",
]);

const RETAIL_PFC_PRIMARY = new Set([
  "FOOD_AND_DRINK",
  "GENERAL_MERCHANDISE",
]);

const RETAIL_KEYWORDS_RE =
  /\b(?:rewe|edeka|aldi|lidl|penny|netto|kaufland|dm[- ]drogerie|rossmann|bäckerei|baeckerei|starbucks|cafe|coffee|bakery|supermarket|grocery|trader joe|whole foods|walmart|target|costco|shell|aral|esso|totalenergies|tankstelle|chevron|exxon)\b/i;

const ATM_OR_CC_KEYWORDS_RE =
  /\b(?:atm withdrawal|geldautomat|bargeldauszahlung|credit card payment|kreditkartenabrechnung|autopay.*card|chase card|amex epayment)\b/i;

const P2P_KEYWORDS_RE =
  /\b(?:venmo|zelle|cash app|paypal friends|privat|wero|twint)\b/i;

const RENT_KEYWORDS_RE =
  /\b(?:miete|kaltmiete|warmmiete|rent|landlord|vermieter|hausverwaltung|wohnungsbau|vonovia|deutsche wohnen|nebenkosten|hausgeld)\b/i;

export function preprocessTransactions(
  rawTransactions: ContractInputTransaction[],
  mergeRules: string[][] = [],
): CanonicalTxn[] {
  // 1. Collect pendingTransactionIds superseded by a posted row
  const supersededPendingKeys = new Set<string>();
  for (const t of rawTransactions) {
    if (!t.pending && t.pendingTransactionId) {
      supersededPendingKeys.add(`${t.source}:${t.pendingTransactionId}`);
    }
  }

  // 2. Basic filtering, date parsing, and descriptor normalization
  const preNormalized: Array<{
    raw: ContractInputTransaction;
    date: CivilDate;
    iso: string;
    direction: ContractDirection;
    amountMajor: number;
    amountMinor: number;
    currency: string;
    descriptor: NormalizedDescriptor;
    isP2pRentCandidate: boolean;
    isRetailLike: boolean;
  }> = [];

  for (const raw of rawTransactions) {
    if (raw.pending) continue;
    if (raw.isMatchedPaypalBankLeg) continue;
    if (supersededPendingKeys.has(raw.txnKey)) continue;
    if (!Number.isFinite(raw.signedOutflowAmount) || raw.signedOutflowAmount === 0) {
      continue;
    }

    const iso = (raw.authorizedDate ?? raw.date).slice(0, 10);
    const date = parseIsoDate(iso);
    if (!date) continue;

    const direction: ContractDirection =
      raw.signedOutflowAmount > 0 ? "expense" : "income";
    const amountMajor = Math.abs(raw.signedOutflowAmount);
    const currency = (raw.currency || "EUR").toUpperCase();
    const amountMinor = toMinorUnits(amountMajor, currency);
    if (amountMinor <= 0) continue;

    const fullText = foldText(
      [raw.name, raw.merchantName, raw.originalDescription, raw.counterpartyName]
        .filter(Boolean)
        .join(" "),
    );
    const pfcPrimary = raw.pfcPrimary?.toUpperCase();
    const pfcDetailed = raw.pfcDetailed?.toUpperCase();
    const txnCode = raw.transactionCode?.toLowerCase();
    const channel = raw.paymentChannel?.toLowerCase();

    // Hard exclusions: ATM, credit card repayment
    if (txnCode === "atm" || ATM_OR_CC_KEYWORDS_RE.test(fullText)) {
      continue;
    }
    if (pfcDetailed && HARD_EXCLUDED_PFC_DETAILED.has(pfcDetailed)) {
      continue;
    }

    const isRentHint = RENT_KEYWORDS_RE.test(fullText);
    const isP2p =
      P2P_KEYWORDS_RE.test(fullText) ||
      pfcDetailed === "TRANSFER_OUT_OTHER_TRANSFER_OUT";
    const isStandingOrder =
      txnCode === "standing order" ||
      fullText.includes("dauerauftrag") ||
      fullText.includes("standing order");

    // Hard-exclude transfers on expense side unless it's a standing order / rent P2P candidate
    if (direction === "expense") {
      if (
        (pfcPrimary && HARD_EXCLUDED_PFC_PRIMARY_EXPENSE.has(pfcPrimary)) ||
        txnCode === "transfer"
      ) {
        if (!isRentHint && !isStandingOrder && !isP2p) {
          continue;
        }
      }
    } else {
      // Income side: exclude explicit bank-to-bank transfers unless rent/salary/retainer hint
      if (
        pfcPrimary === "TRANSFER_IN" &&
        !isRentHint &&
        !/\b(?:gehalt|lohn|salary|payroll|retainer|honorar|vergütung|verguetung|miete)\b/i.test(
          fullText,
        )
      ) {
        continue;
      }
    }

    const descriptor = normalizeDescriptor({
      name: raw.name,
      merchantName: raw.merchantName,
      merchantEntityId: raw.merchantEntityId,
      originalDescription: raw.originalDescription,
      counterpartyName: raw.counterpartyName,
      counterpartyEntityId: raw.counterpartyEntityId,
    });

    const isP2pRentCandidate =
      direction === "expense" && (isP2p || (isStandingOrder && !descriptor.sepa.creditorId));
    const isRetailLike =
      direction === "expense" &&
      !isRentHint &&
      (RETAIL_KEYWORDS_RE.test(fullText) ||
        (channel === "in store" &&
          !!pfcPrimary &&
          RETAIL_PFC_PRIMARY.has(pfcPrimary)) ||
        (!!pfcPrimary &&
          pfcPrimary === "FOOD_AND_DRINK" &&
          pfcDetailed !== "FOOD_AND_DRINK_GROCERIES_DELIVERY"));

    preNormalized.push({
      raw,
      date,
      iso,
      direction,
      amountMajor,
      amountMinor,
      currency,
      descriptor,
      isP2pRentCandidate,
      isRetailLike,
    });
  }

  // 3. Filter own-account transfers (equal & opposite amounts across distinct accounts within ±3 days)
  const ownTransferIndices = new Set<number>();
  const byAmountCurrency = new Map<string, number[]>();
  for (let i = 0; i < preNormalized.length; i++) {
    const t = preNormalized[i];
    const key = `${t.currency}:${t.amountMinor}`;
    const list = byAmountCurrency.get(key) ?? [];
    list.push(i);
    byAmountCurrency.set(key, list);
  }
  for (const indices of byAmountCurrency.values()) {
    if (indices.length < 2) continue;
    for (let a = 0; a < indices.length; a++) {
      const i = indices[a];
      if (ownTransferIndices.has(i)) continue;
      const ti = preNormalized[i];
      for (let b = a + 1; b < indices.length; b++) {
        const j = indices[b];
        if (ownTransferIndices.has(j)) continue;
        const tj = preNormalized[j];
        if (
          ti.direction !== tj.direction &&
          ti.raw.accountId !== tj.raw.accountId &&
          Math.abs(daysBetween(ti.date, tj.date)) <= 3
        ) {
          ownTransferIndices.add(i);
          ownTransferIndices.add(j);
          break;
        }
      }
    }
  }

  // 4. Build fuzzy merchant key map
  const surviving = preNormalized.filter((_, idx) => !ownTransferIndices.has(idx));
  const fuzzyMap = buildFuzzyKeyMap(
    surviving.map((t) => ({
      merchantKey: t.descriptor.merchantKey,
      normalizedTokens: t.descriptor.normalizedTokens,
      isOpaqueFacilitator: t.descriptor.isOpaqueFacilitator,
    })),
    mergeRules,
  );

  const canonical: CanonicalTxn[] = surviving.map((t) => ({
    txnKey: t.raw.txnKey,
    source: t.raw.source,
    sourceConnectionId: t.raw.sourceConnectionId,
    accountId: t.raw.accountId,
    direction: t.direction,
    amountMinor: t.amountMinor,
    amountMajor: t.amountMajor,
    currency: t.currency,
    effectiveDate: t.date,
    effectiveIso: t.iso,
    descriptor: t.descriptor,
    canonicalMerchantKey:
      fuzzyMap.get(t.descriptor.merchantKey) ?? t.descriptor.merchantKey,
    pfcPrimary: t.raw.pfcPrimary?.toUpperCase(),
    pfcDetailed: t.raw.pfcDetailed?.toUpperCase(),
    paymentChannel: t.raw.paymentChannel?.toLowerCase(),
    transactionCode: t.raw.transactionCode?.toLowerCase(),
    isP2pRentCandidate: t.isP2pRentCandidate,
    isRetailLike: t.isRetailLike,
    role: "charge",
  }));

  // Deterministic sort: effectiveDate ascending, then txnKey
  canonical.sort((a, b) => {
    if (a.effectiveIso !== b.effectiveIso) {
      return a.effectiveIso < b.effectiveIso ? -1 : 1;
    }
    return a.txnKey < b.txnKey ? -1 : a.txnKey > b.txnKey ? 1 : 0;
  });

  // 5. Pair full refunds (same merchant, opposite direction, identical amount within ≤ 14 days)
  const byMerchantCurrency = new Map<string, CanonicalTxn[]>();
  for (const t of canonical) {
    const key = `${t.canonicalMerchantKey}|${t.currency}`;
    const list = byMerchantCurrency.get(key) ?? [];
    list.push(t);
    byMerchantCurrency.set(key, list);
  }

  for (const list of byMerchantCurrency.values()) {
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.role !== "charge") continue;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (b.role !== "charge") continue;
        const gap = daysBetween(a.effectiveDate, b.effectiveDate);
        if (gap > 14) break;
        if (a.direction !== b.direction && a.amountMinor === b.amountMinor) {
          a.role = "refund";
          b.role = "refund";
          break;
        }
      }
    }

    // 6. Collapse rapid retries (same merchant, same direction, identical amount within ≤ 10 days)
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.role !== "charge") continue;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (b.role !== "charge") continue;
        const gap = daysBetween(a.effectiveDate, b.effectiveDate);
        if (gap > 10) break;
        if (a.direction === b.direction && a.amountMinor === b.amountMinor) {
          // Keep the later settled charge; mark the earlier attempt as retry
          a.role = "retry";
          break;
        }
      }
    }
  }

  return canonical;
}
