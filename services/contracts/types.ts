/**
 * Pure domain types and shared enum constants for Fiscalis contract detection.
 *
 * Convex `schema.ts` derives its literal unions directly from these `const`
 * arrays (mirroring `services/finance/loanScheduleService.ts`).
 */

export const CONTRACT_DIRECTIONS = ["expense", "income"] as const;
export type ContractDirection = (typeof CONTRACT_DIRECTIONS)[number];

export const CONTRACT_CATEGORIES = [
  "subscriptions",
  "utilities",
  "insurance",
  "housing",
  "telecom",
  "software",
  "memberships",
  "loans",
  "transport",
  "public_fees",
  "charity",
  "salary",
  "retainer",
  "rental_income",
  "other",
] as const;
export type ContractCategory = (typeof CONTRACT_CATEGORIES)[number];

export const CONTRACT_CADENCES = [
  "weekly",
  "biweekly",
  "four_weekly",
  "semi_monthly",
  "monthly",
  "bi_monthly",
  "quarterly",
  "semi_annual",
  "annual",
] as const;
export type ContractCadence = (typeof CONTRACT_CADENCES)[number];

export const CONTRACT_AMOUNT_MODELS = [
  "fixed",
  "stepped",
  "fx_drift",
  "variable",
] as const;
export type ContractAmountModel = (typeof CONTRACT_AMOUNT_MODELS)[number];

export const CONTRACT_LIFECYCLE_STATES = [
  "candidate",
  "active",
  "overdue",
  "paused",
  "ended",
  "stale",
] as const;
export type ContractLifecycleState = (typeof CONTRACT_LIFECYCLE_STATES)[number];

export const CONTRACT_USER_STATUSES = [
  "unreviewed",
  "confirmed",
  "dismissed",
] as const;
export type ContractUserStatus = (typeof CONTRACT_USER_STATUSES)[number];

export const CONTRACT_CONFIDENCE_TIERS = ["high", "review", "low"] as const;
export type ContractConfidenceTier = (typeof CONTRACT_CONFIDENCE_TIERS)[number];

export const CONTRACT_TXN_ROLES = [
  "charge",
  "trial",
  "proration",
  "retry",
  "refund",
  "manual",
] as const;
export type ContractTxnRole = (typeof CONTRACT_TXN_ROLES)[number];

export const CONTRACT_RULE_KINDS = [
  "confirm",
  "dismiss",
  "merge",
  "split",
  "alias",
] as const;
export type ContractRuleKind = (typeof CONTRACT_RULE_KINDS)[number];

export const CONTRACT_SOURCES = ["detected", "manual"] as const;
export type ContractSource = (typeof CONTRACT_SOURCES)[number];

/** Zero-decimal ISO 4217 currencies; all others default to 2 decimal places. */
const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA",
  "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF",
]);

export function currencyMinorExponent(currency: string): number {
  return ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase()) ? 0 : 2;
}

export function toMinorUnits(amount: number, currency: string): number {
  const factor = 10 ** currencyMinorExponent(currency);
  return Math.round(amount * factor);
}

export function fromMinorUnits(minor: number, currency: string): number {
  const factor = 10 ** currencyMinorExponent(currency);
  return minor / factor;
}

/** Multiplier to convert one billing cycle into a monthly equivalent. */
export function cadenceMonthlyMultiplier(cadence: ContractCadence): number {
  switch (cadence) {
    case "weekly":
      return 52 / 12;
    case "biweekly":
      return 26 / 12;
    case "four_weekly":
      return 365.25 / (28 * 12);
    case "semi_monthly":
      return 2;
    case "monthly":
      return 1;
    case "bi_monthly":
      return 0.5;
    case "quarterly":
      return 1 / 3;
    case "semi_annual":
      return 1 / 6;
    case "annual":
      return 1 / 12;
  }
}

/** Canonical nominal period length in days. */
export function cadenceNominalDays(cadence: ContractCadence): number {
  switch (cadence) {
    case "weekly":
      return 7;
    case "biweekly":
      return 14;
    case "four_weekly":
      return 28;
    case "semi_monthly":
      return 15.22;
    case "monthly":
      return 30.4375;
    case "bi_monthly":
      return 60.875;
    case "quarterly":
      return 91.3125;
    case "semi_annual":
      return 182.625;
    case "annual":
      return 365.25;
  }
}

/** Unified raw transaction fed into the pure detection engine (Plaid or PayPal). */
export interface ContractInputTransaction {
  /** Stable unique key, e.g. "plaid:<plaidTransactionId>" or "paypal:<paypalTransactionId>" */
  txnKey: string;
  source: "plaid" | "paypal";
  /** Plaid itemId or PayPal connectionId */
  sourceConnectionId: string;
  /** Plaid accountId or PayPal connectionId */
  accountId: string;
  /** Positive = money out (expense), negative = money in (income). Normalized at boundary. */
  signedOutflowAmount: number;
  currency: string;
  /** Posted date (YYYY-MM-DD) */
  date: string;
  /** Authorization date (YYYY-MM-DD), preferred when present */
  authorizedDate?: string;
  pending: boolean;
  pendingTransactionId?: string;
  /** True when a Plaid row is already matched to a PayPal transaction (skip to prevent double-counting) */
  isMatchedPaypalBankLeg?: boolean;
  name: string;
  merchantName?: string;
  merchantEntityId?: string;
  originalDescription?: string;
  counterpartyName?: string;
  counterpartyEntityId?: string;
  category?: string;
  pfcPrimary?: string;
  pfcDetailed?: string;
  paymentChannel?: string;
  transactionCode?: string;
}

/** Freshness / health metadata for each connected bank item or PayPal connection. */
export interface ContractSourceHealth {
  sourceConnectionId: string;
  status: "active" | "error" | "pending_reauth" | "needs_reauth" | "disconnected";
  lastSyncedAt?: number;
}

/** User-edited overrides that survive re-detection. */
export interface ContractOverrides {
  displayName?: string;
  category?: ContractCategory;
  cadence?: ContractCadence;
  expectedAmount?: number;
  nextExpectedDate?: string;
  endedOn?: string;
  /** Optional cancellation notice period in days (e.g. German Kündigungsfrist: 30, 90) */
  noticePeriodDays?: number;
  /** Optional user-entered contract end / renewal deadline (YYYY-MM-DD) */
  contractEndDate?: string;
  notes?: string;
}

/** Snapshot of an already-persisted contract for stable ID reconciliation. */
export interface ExistingContractSnapshot {
  id: string;
  source: ContractSource;
  direction: ContractDirection;
  merchantKey: string;
  cadence: ContractCadence;
  userStatus: ContractUserStatus;
  overrides?: ContractOverrides;
  txnKeys: string[];
}

/** Persistent user decision rule fed back into the engine. */
export interface UserContractRule {
  kind: ContractRuleKind;
  merchantKeys: string[];
  targetContractId?: string;
  pinnedTxnKeys?: string[];
}

export interface DetectedContractTxn {
  txnKey: string;
  date: string;
  /** Positive magnitude in major units */
  amount: number;
  role: ContractTxnRole;
}

export interface DetectedContract {
  /** Existing contract id if reconciled, else undefined (new insert) */
  existingId?: string;
  direction: ContractDirection;
  merchantKey: string;
  displayName: string;
  category: ContractCategory;
  cadence: ContractCadence;
  anchorDay?: number;
  amountModel: ContractAmountModel;
  /** Expected per-cycle amount (positive major units) */
  expectedAmount: number;
  amountLow?: number;
  amountHigh?: number;
  previousAmount?: number;
  priceChangedAt?: string;
  currency: string;
  monthlyEquivalent: number;
  annualEquivalent: number;
  firstChargeDate: string;
  lastChargeDate: string;
  nextExpectedDate?: string;
  occurrenceCount: number;
  lifecycleState: ContractLifecycleState;
  confidence: number;
  baseConfidence?: number;
  learnedAdjustment?: number;
  confidenceTier: ContractConfidenceTier;
  confidenceReasons: string[];
  sourceConnectionIds: string[];
  transactions: DetectedContractTxn[];
}

export interface DetectionConfig {
  /** Minimum confidence for automatic display in Active (default 0.80) */
  highConfidenceThreshold: number;
  /** Minimum confidence to surface in Needs Review (default 0.45) */
  reviewConfidenceThreshold: number;
  /** Minimum occurrences for automatic high-confidence display (default 3) */
  minAutoOccurrences: number;
}

export const DEFAULT_DETECTION_CONFIG: DetectionConfig = {
  highConfidenceThreshold: 0.8,
  reviewConfidenceThreshold: 0.45,
  minAutoOccurrences: 3,
};

export interface DetectionResult {
  contracts: DetectedContract[];
  /** Existing auto-detected contract IDs no longer matched (for cleanup unless confirmed/manual) */
  unmatchedExistingIds: string[];
}
