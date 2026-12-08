/**
 * Private equity capital accounts (ENG-352): what an investor in a fund or
 * a direct stake has paid in, got back and still holds, and what that
 * made, measured the way fund statements report it.
 *
 * A private-equity manual asset (equities / private, manualAssets.ts) is
 * valued by its dated valuations, the NAV. It may also carry a capital
 * account: the commitment (what the investor promised to pay in) and the
 * dated cash flows between investor and fund, capital calls (paid in) and
 * distributions (paid out). From those:
 *
 * - paid-in = Σ calls, distributed = Σ distributions, NAV = latest valuation;
 * - DPI = distributed / paid-in (realised), RVPI = NAV / paid-in
 *   (unrealised), TVPI = (distributed + NAV) / paid-in = DPI + RVPI;
 * - unfunded commitment = commitment − paid-in, never below 0;
 * - IRR: the XIRR of the calls (out), the distributions (in) and the NAV
 *   as if paid out on its date. It is the investor's IRR on the amounts
 *   recorded; no fee or carry is modelled, so it is not labelled net;
 * - the J-curve: the cumulative net cash flow (distributions − calls) over
 *   time, which dips while capital is called and climbs as it comes back,
 *   with the NAV beside it;
 * - a stale-valuation flag when the NAV is more than 12 months old;
 * - the public market equivalent against a benchmark index (ENG-379):
 *   the Kaplan-Schoar PME and the Long-Nickels PME IRR, on the amounts in
 *   the index's currency at each date's rate (pooledPublicMarketEquivalent).
 *
 * Without any recorded call the asset's cost basis stands in for paid-in,
 * dated at its first valuation (paidInSource "costBasis"), so an asset
 * entered before the capital account still gets its multiples; the UI says
 * so. Without either, paid-in is unknown and the ratios are null.
 *
 * Every amount of one account is in one currency (the asset's own; flows in
 * another currency are converted at their date's rate before they get
 * here, convex/manualAssets.ts capitalAccountsView). The ratios and the IRR
 * of one account do not depend on the currency. A portfolio total pools
 * accounts in several currencies: each flow is converted at the rate of its
 * own date (capitalAccountInBase, then convertCapitalAccountInput), so an
 * exchange rate move after a call is not taken for a return.
 *
 * The same capital account feeds the portfolio snapshots (ENG-406): a
 * private-equity holding records its net contributed capital
 * (netContributedCapital), and the change of it between two snapshots is
 * that holding's exact external flow (aggregate.ts holdingNetFlow), so a
 * distribution is money out, never a loss, and a call money in, never a
 * gain.
 *
 * Framework-free: imported by Convex functions, the app and vitest.
 */

import { addMonthsClamped, formatIsoDate, parseIsoDate } from "../contracts/calendar";
import type { ToBaseAmount } from "../finance/metalsLedger";
import type { UserErrorCode } from "../i18n/userErrorCodes";
import type { ToBaseOn } from "./flows";
import { STALE_VALUATION_MONTHS } from "./insights";
import {
  isIsoDate,
  latestValuation,
  manualAssetCurrency,
  type ManualValuation,
} from "./manualAssets";

// ═══════════════════════════════════════════════════════════════
// Which assets have a capital account
// ═══════════════════════════════════════════════════════════════

/**
 * The (category, subcategory) pairs whose manual assets record a capital
 * account: private equity only. Elsewhere the capital-account mutations
 * refuse it; an asset moved out keeps what it recorded, unused, so moving
 * it back restores it.
 */
const CAPITAL_ACCOUNT_SUBCATEGORIES: Readonly<Record<string, readonly string[]>> = {
  equities: ["private"],
};

/** Whether a manual asset in this subcategory records a capital account. */
export function supportsCapitalAccount(category: string, subcategory: string): boolean {
  return (
    Object.hasOwn(CAPITAL_ACCOUNT_SUBCATEGORIES, category) &&
    CAPITAL_ACCOUNT_SUBCATEGORIES[category].includes(subcategory)
  );
}

// ═══════════════════════════════════════════════════════════════
// Cash flows
// ═══════════════════════════════════════════════════════════════

export const CAPITAL_FLOW_TYPES = ["call", "distribution"] as const;

/** A capital call (investor pays in) or a distribution (investor is paid). */
export type CapitalFlowType = (typeof CAPITAL_FLOW_TYPES)[number];

/**
 * One cash flow as stored (convex/lib/manualAssetValidators.ts
 * capitalFlowValidator): always a positive amount, its direction is
 * `type`. Without `currency` it is in the asset's currency.
 */
export interface CapitalFlow {
  /** ISO date, YYYY-MM-DD */
  date: string;
  type: CapitalFlowType;
  amount: number;
  /** ISO code, upper case; absent = the asset's currency */
  currency?: string;
}

/** Most cash flows one asset keeps. */
export const CAPITAL_FLOW_MAX = 500;

const DAY_MS = 86_400_000;

/**
 * The first rule a flow breaks, as a user error code, or null when it is
 * valid. A date up to a day ahead of UTC `now` (ms) is accepted, for time
 * zones ahead of it (as for valuations, manualAssets.ts).
 */
export function validateCapitalFlow(flow: CapitalFlow, now: number): UserErrorCode | null {
  if (!isIsoDate(flow.date)) return "capitalFlowInvalidDate";
  if (Date.parse(`${flow.date}T00:00:00Z`) > now + DAY_MS) return "capitalFlowDateInFuture";
  if (!CAPITAL_FLOW_TYPES.includes(flow.type)) return "capitalFlowTypeInvalid";
  if (!Number.isFinite(flow.amount) || flow.amount <= 0) return "capitalFlowAmountInvalid";
  if (flow.currency !== undefined && !manualAssetCurrency(flow.currency)) {
    return "capitalFlowCurrencyInvalid";
  }
  return null;
}

/**
 * A flow as stored: the currency upper case, and left out when it is the
 * asset's own (so a change of the asset's currency carries such flows
 * with it, as its valuations).
 */
export function normalizeCapitalFlow(flow: CapitalFlow, assetCurrency: string): CapitalFlow {
  const currency = flow.currency !== undefined ? manualAssetCurrency(flow.currency) : null;
  return {
    date: flow.date,
    type: flow.type,
    amount: flow.amount,
    ...(currency && currency !== assetCurrency ? { currency } : {}),
  };
}

/**
 * The flows oldest first; flows on the same date keep the order they were
 * given in (unlike valuations, two calls on one day are two calls).
 */
export function sortCapitalFlows<T extends { date: string }>(flows: readonly T[]): T[] {
  return flows
    .map((flow, i) => ({ flow, i }))
    .sort((a, b) =>
      a.flow.date < b.flow.date ? -1 : a.flow.date > b.flow.date ? 1 : a.i - b.i,
    )
    .map(({ flow }) => flow);
}

// ═══════════════════════════════════════════════════════════════
// XIRR
// ═══════════════════════════════════════════════════════════════

/** A signed, dated amount: negative paid out by the investor, positive received. */
export interface DatedAmount {
  /** ISO date, YYYY-MM-DD */
  date: string;
  amount: number;
}

const XIRR_TOLERANCE = 1e-7;
const XIRR_MAX_ITERATIONS = 100;
/** Lowest rate tried: −99.9999 % a year (the NPV is undefined at −100 %) */
const XIRR_MIN_RATE = -0.999999;
/** Highest rate tried before giving up: 10^6 = 100 million % a year */
const XIRR_MAX_RATE = 1e6;

function daysSinceEpoch(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / DAY_MS;
}

/**
 * The annual rate at which the flows' net present value is 0 (Excel's
 * XIRR, years of 365 days from the first flow), or null when there is
 * none: no flow both ways, an unreadable date, flows that all fall on one
 * day (no time passes, so there is no rate per year: a cost basis dated
 * at the only valuation, with the NAV that day, ENG-404), or no root in
 * range.
 *
 * Newton's method from 10 % converges in a few steps for ordinary flows;
 * when it leaves the domain (≤ −100 %), stalls or diverges, a bisection
 * over a bracket where the NPV changes sign takes over, which always
 * converges once a bracket is found.
 */
export function xirr(flows: readonly DatedAmount[]): number | null {
  const valid = flows.filter((f) => Number.isFinite(f.amount) && f.amount !== 0);
  if (!valid.some((f) => f.amount > 0) || !valid.some((f) => f.amount < 0)) return null;
  const days = valid.map((f) => daysSinceEpoch(f.date));
  if (days.some((d) => !Number.isFinite(d))) return null;
  const start = Math.min(...days);
  if (Math.max(...days) === start) return null;
  const years = days.map((d) => (d - start) / 365);
  const amounts = valid.map((f) => f.amount);

  const npv = (rate: number) =>
    amounts.reduce((sum, a, i) => sum + a / Math.pow(1 + rate, years[i]), 0);
  const dNpv = (rate: number) =>
    amounts.reduce(
      (sum, a, i) => sum - (years[i] * a) / Math.pow(1 + rate, years[i] + 1),
      0,
    );

  // Newton
  let rate = 0.1;
  for (let i = 0; i < XIRR_MAX_ITERATIONS; i++) {
    const value = npv(rate);
    const slope = dNpv(rate);
    if (!Number.isFinite(value) || !Number.isFinite(slope) || slope === 0) break;
    const next = rate - value / slope;
    if (!Number.isFinite(next) || next <= XIRR_MIN_RATE || next > XIRR_MAX_RATE) break;
    if (Math.abs(next - rate) < XIRR_TOLERANCE) {
      return Math.abs(npv(next)) < 1e-6 * Math.max(1, ...amounts.map(Math.abs))
        ? next
        : bisect(npv);
    }
    rate = next;
  }
  return bisect(npv);
}

/**
 * Rates the bisection brackets a root between: a sign change of the NPV
 * between two neighbours is a bracket. Ordered, from just above −100 %.
 */
const BRACKET_RATES = [
  XIRR_MIN_RATE, -0.99, -0.9, -0.5, 0, 0.5, 1, 10, 100, 1e3, 1e4, 1e5, XIRR_MAX_RATE,
];

/**
 * A root of `npv` by bisection inside the first bracket where it changes
 * sign (the root nearest −100 %, which for ordinary flows is the only
 * one), or null when it changes sign nowhere in range.
 */
function bisect(npv: (rate: number) => number): number | null {
  for (let b = 0; b < BRACKET_RATES.length - 1; b++) {
    let lo = BRACKET_RATES[b];
    let hi = BRACKET_RATES[b + 1];
    let fLo = npv(lo);
    const fHi = npv(hi);
    if (!Number.isFinite(fLo) || !Number.isFinite(fHi)) continue;
    if (fLo === 0) return lo;
    if (fHi === 0) return hi;
    if (Math.sign(fLo) === Math.sign(fHi)) continue;
    for (let i = 0; i < 200 && hi - lo > XIRR_TOLERANCE * Math.max(1, Math.abs(lo)); i++) {
      const mid = (lo + hi) / 2;
      const fMid = npv(mid);
      if (fMid === 0) return mid;
      if (Math.sign(fMid) === Math.sign(fLo)) {
        lo = mid;
        fLo = fMid;
      } else {
        hi = mid;
      }
    }
    return (lo + hi) / 2;
  }
  return null;
}

// ═══════════════════════════════════════════════════════════════
// Capital account metrics
// ═══════════════════════════════════════════════════════════════

/** A flow already in the account's currency (converted where it was not). */
export interface CapitalAccountFlow {
  date: string;
  type: CapitalFlowType;
  amount: number;
}

/** One investment's capital account, every amount in one currency. */
export interface CapitalAccountInput {
  valuations: readonly ManualValuation[];
  flows: readonly CapitalAccountFlow[];
  commitment?: number | null;
  /** The asset's purchase price: paid-in when no flow is recorded */
  costBasis?: number | null;
}

/** Where paid-in comes from: the recorded calls, the cost basis, or nowhere. */
export type PaidInSource = "flows" | "costBasis" | "none";

/** A point of the J-curve and the valuation timeline. */
export interface JCurvePoint {
  /** ISO date */
  date: string;
  /** Σ calls up to and including the date */
  paidIn: number;
  /** Σ distributions up to and including the date */
  distributed: number;
  /** distributed − paidIn: the J-curve proper */
  netCashFlow: number;
  /** The latest valuation on or before the date (0 before the first) */
  nav: number;
  /** netCashFlow + nav: what the investor is up or down, all told */
  netValue: number;
}

export interface CapitalAccountMetrics {
  paidIn: number;
  distributed: number;
  /** The latest valuation (summed over accounts for a total) */
  nav: number;
  /** Its date; for a total, the oldest of the accounts' NAV dates */
  navDate: string | null;
  /** null when no commitment is recorded */
  commitment: number | null;
  /** commitment − paid-in, not below 0; null without a commitment */
  unfunded: number | null;
  /** distributed / paid-in; null while paid-in is 0 or unknown */
  dpi: number | null;
  /** NAV / paid-in */
  rvpi: number | null;
  /** (distributed + NAV) / paid-in */
  tvpi: number | null;
  /** IRR as a fraction (0.12 = 12 % a year); null when undefined */
  irr: number | null;
  /** For a total: "costBasis" when any account fell back to its cost basis */
  paidInSource: PaidInSource;
  /**
   * The NAV (any account's, for a total) is older than the stale-valuation
   * months (STALE_VALUATION_MONTHS unless the user set their own)
   */
  isStale: boolean;
  /** Cumulative cash flows and NAV over time, oldest first */
  jCurve: JCurvePoint[];
}

/**
 * Whether a NAV dated `navDate` is more than `months` old on `today`: the
 * user's stale-valuation months, the same limit as the stale-valuation
 * insight (insights.ts STALE_VALUATION_MONTHS by default).
 */
export function isValuationStale(
  navDate: string | null,
  today: string,
  months: number = STALE_VALUATION_MONTHS,
): boolean {
  const day = parseIsoDate(today);
  if (!navDate || !day) return false;
  return navDate < formatIsoDate(addMonthsClamped(day, -months));
}

/** How capital account metrics are measured. */
export interface CapitalAccountOptions {
  /** A NAV older than this many months is stale (default 12) */
  staleMonths?: number;
}

/** The account's flows and where its paid-in comes from (the cost basis fallback). */
function effectiveFlows(input: CapitalAccountInput): {
  flows: CapitalAccountFlow[];
  source: PaidInSource;
} {
  if (input.flows.some((f) => f.type === "call")) {
    return { flows: sortCapitalFlows(input.flows), source: "flows" };
  }
  const first = [...input.valuations].sort((a, b) => (a.date < b.date ? -1 : 1))[0];
  if (input.costBasis != null && input.costBasis > 0 && first) {
    return {
      flows: sortCapitalFlows([
        { date: first.date, type: "call", amount: input.costBasis },
        ...input.flows,
      ]),
      source: "costBasis",
    };
  }
  return { flows: sortCapitalFlows(input.flows), source: input.flows.length ? "flows" : "none" };
}

/** The latest valuation on or before `date` (valuations sorted oldest first). */
function navOn(sorted: readonly ManualValuation[], date: string): number {
  let nav = 0;
  for (const v of sorted) {
    if (v.date > date) break;
    nav = v.value;
  }
  return nav;
}

/**
 * The J-curve of one or more accounts: a point on every date with a flow
 * or a valuation, the cumulative flows and the NAVs summed across them.
 */
export function jCurveSeries(
  accounts: readonly { flows: readonly CapitalAccountFlow[]; valuations: readonly ManualValuation[] }[],
): JCurvePoint[] {
  const sorted = accounts.map((a) => ({
    flows: sortCapitalFlows(a.flows),
    valuations: [...a.valuations].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0)),
  }));
  const dates = [
    ...new Set(sorted.flatMap((a) => [...a.flows, ...a.valuations].map((x) => x.date))),
  ].sort();
  return dates.map((date) => {
    let paidIn = 0;
    let distributed = 0;
    let nav = 0;
    for (const a of sorted) {
      for (const f of a.flows) {
        if (f.date > date) break;
        if (f.type === "call") paidIn += f.amount;
        else distributed += f.amount;
      }
      nav += navOn(a.valuations, date);
    }
    const netCashFlow = distributed - paidIn;
    return { date, paidIn, distributed, netCashFlow, nav, netValue: netCashFlow + nav };
  });
}

/**
 * An account's cash flows for its IRR and PME: the calls (out) and
 * distributions (in), and the latest NAV as a final inflow on the later
 * of its date and the last flow's; none without a paid-in (a value with
 * nothing paid in for it would read as pure gain).
 */
function accountCashFlows(input: CapitalAccountInput): PmeCashFlow[] {
  const { flows } = effectiveFlows(input);
  if (!flows.some((f) => f.type === "call" && f.amount > 0)) return [];
  const cashFlows: PmeCashFlow[] = flows.map((f) => ({
    date: f.date,
    amount: f.type === "call" ? -f.amount : f.amount,
    kind: f.type,
  }));
  const latest = latestValuation(input.valuations);
  if (latest && latest.value > 0) {
    const lastFlow = flows.at(-1)?.date;
    const at = lastFlow && lastFlow > latest.date ? lastFlow : latest.date;
    cashFlows.push({ date: at, amount: latest.value, kind: "nav" });
  }
  return cashFlows;
}

/**
 * The metrics of a set of accounts taken together (a single account is a
 * set of one): flows and NAVs summed, the IRR of all their flows pooled,
 * each NAV a final inflow on the later of its date and its account's last
 * flow (an IRR as of the valuation, not of today, so it does not decay
 * while a NAV waits for its next statement). An account without any
 * paid-in (no call, no cost basis) still adds its NAV and distributions
 * to the sums shown, but not to the multiples or the IRR: a value with
 * nothing paid in for it would read as pure gain.
 */
export function pooledCapitalAccountMetrics(
  inputs: readonly CapitalAccountInput[],
  today: string,
  options?: CapitalAccountOptions,
): CapitalAccountMetrics {
  let paidIn = 0;
  let distributed = 0;
  let nav = 0;
  let navDate: string | null = null;
  let commitment: number | null = null;
  let unfunded: number | null = null;
  let isStale = false;
  let anyFallback = false;
  let anyPaidIn = false;
  // Distributions and NAV of the accounts with a paid-in: the multiples' numerators
  let measuredDistributed = 0;
  let measuredNav = 0;
  const cashFlows: PmeCashFlow[] = [];
  const curves: { flows: CapitalAccountFlow[]; valuations: readonly ManualValuation[] }[] = [];

  for (const input of inputs) {
    const { flows, source } = effectiveFlows(input);
    if (source === "costBasis") anyFallback = true;
    let accountPaidIn = 0;
    let accountDistributed = 0;
    for (const f of flows) {
      if (f.type === "call") accountPaidIn += f.amount;
      else accountDistributed += f.amount;
    }
    const measured = accountPaidIn > 0;
    if (measured) {
      anyPaidIn = true;
      cashFlows.push(...accountCashFlows(input));
      measuredDistributed += accountDistributed;
    }
    paidIn += accountPaidIn;
    distributed += accountDistributed;

    const latest = latestValuation(input.valuations);
    if (latest) {
      nav += latest.value;
      if (navDate === null || latest.date < navDate) navDate = latest.date;
      if (isValuationStale(latest.date, today, options?.staleMonths)) isStale = true;
      if (measured) measuredNav += latest.value;
    }

    if (input.commitment != null) {
      commitment = (commitment ?? 0) + input.commitment;
      unfunded = (unfunded ?? 0) + Math.max(0, input.commitment - accountPaidIn);
    }
    curves.push({ flows, valuations: input.valuations });
  }

  const ratio = (x: number) => (paidIn > 0 ? x / paidIn : null);
  return {
    paidIn,
    distributed,
    nav,
    navDate,
    commitment,
    unfunded,
    dpi: ratio(measuredDistributed),
    rvpi: ratio(measuredNav),
    tvpi: ratio(measuredDistributed + measuredNav),
    irr: xirr(cashFlows),
    paidInSource: anyFallback ? "costBasis" : anyPaidIn || distributed > 0 ? "flows" : "none",
    isStale,
    jCurve: jCurveSeries(curves),
  };
}

/** One account's metrics (pooledCapitalAccountMetrics of one). */
export function capitalAccountMetrics(
  input: CapitalAccountInput,
  today: string,
  options?: CapitalAccountOptions,
): CapitalAccountMetrics {
  return pooledCapitalAccountMetrics([input], today, options);
}

/**
 * The account converted into another currency: each flow at the rate of
 * its own date (`flowRate`, units of the target per unit of the account's
 * currency), the cost basis, which stands in for paid-in dated at the
 * first valuation, at that date's rate; the valuations and the commitment
 * at `valueRate`, the rate net worth values the asset at. Pooled accounts
 * so converted measure the money as it was actually paid and received.
 */
export function convertCapitalAccountInput(
  input: CapitalAccountInput,
  flowRate: (date: string) => number,
  valueRate: number,
): CapitalAccountInput {
  const first = firstValuationDate(input.valuations);
  return {
    valuations: input.valuations.map((v) => ({ date: v.date, value: v.value * valueRate })),
    flows: input.flows.map((f) => ({ ...f, amount: f.amount * flowRate(f.date) })),
    commitment: input.commitment != null ? input.commitment * valueRate : input.commitment,
    costBasis:
      input.costBasis != null
        ? input.costBasis * (first ? flowRate(first) : valueRate)
        : input.costBasis,
  };
}

/**
 * The account with every amount multiplied by `factor`: into the base or
 * the display currency at one rate. Ratios and the IRR are unchanged by it.
 */
export function scaleCapitalAccountInput(
  input: CapitalAccountInput,
  factor: number,
): CapitalAccountInput {
  return convertCapitalAccountInput(input, () => factor, factor);
}

function firstValuationDate(valuations: readonly ManualValuation[]): string | null {
  let first: string | null = null;
  for (const v of valuations) if (first === null || v.date < first) first = v.date;
  return first;
}

// ═══════════════════════════════════════════════════════════════
// In the base currency, and in the snapshots (ENG-406)
// ═══════════════════════════════════════════════════════════════

/** The fields of a stored private-equity asset the base conversion reads. */
export interface CapitalAccountAssetLike {
  currency: string;
  valuations: readonly ManualValuation[];
  costBasis?: number;
  commitment?: number;
  capitalFlows?: readonly CapitalFlow[];
}

/**
 * A stored asset's capital account in the base currency (EUR): each flow,
 * in whatever currency it was recorded, at the rate of its own date
 * (`toBaseOn`), the cost basis at the rate of the first valuation's date
 * (where effectiveFlows dates it), the valuations and the commitment at
 * today's rate (`toBaseAmount`, as net worth). Null when a flow, the cost
 * basis or the asset's currency today has no rate: a partial account
 * would misstate both the pooled IRR and the snapshot flows.
 */
export function capitalAccountInBase(
  asset: CapitalAccountAssetLike,
  toBaseOn: ToBaseOn,
  toBaseAmount: ToBaseAmount,
): CapitalAccountInput | null {
  const unit = toBaseAmount(1, asset.currency);
  if (unit === null) return null;
  const flows: CapitalAccountFlow[] = [];
  for (const f of asset.capitalFlows ?? []) {
    const amount = toBaseOn(f.amount, f.currency ?? asset.currency, f.date);
    if (amount === null) return null;
    flows.push({ date: f.date, type: f.type, amount });
  }
  let costBasis: number | null = null;
  if (asset.costBasis != null) {
    const first = firstValuationDate(asset.valuations);
    costBasis = first
      ? toBaseOn(asset.costBasis, asset.currency, first)
      : asset.costBasis * unit;
    if (costBasis === null) return null;
  }
  return {
    valuations: asset.valuations.map((v) => ({ date: v.date, value: v.value * unit })),
    flows,
    commitment: asset.commitment != null ? asset.commitment * unit : null,
    costBasis,
  };
}

/**
 * Net contributed capital: paid-in less distributed (the cost basis
 * standing in for paid-in without a recorded call, as in the metrics).
 * What a private-equity holding records in each snapshot, so the change
 * between two snapshots is the money moved in or out of it. Null when the
 * account records neither paid-in nor a distribution.
 */
export function netContributedCapital(input: CapitalAccountInput): number | null {
  const { flows, source } = effectiveFlows(input);
  if (source === "none") return null;
  let net = 0;
  for (const f of flows) net += f.type === "call" ? f.amount : -f.amount;
  return net;
}

/**
 * The cost a private-equity holding's P/L is measured against (ENG-404):
 * its cost basis when it has one, else, when capital calls are recorded,
 * its net contributed capital (paid-in less distributed,
 * netContributedCapital). Value less that cost is NAV + distributions −
 * calls: the account's whole gain, realised and unrealised, the same
 * money the Capital tab's TVPI measures ((TVPI − 1) × paid-in). Gross
 * paid-in would count a distribution as a loss. Null without either, so
 * the P/L stays unknown rather than 0. Net contributed can be 0 or below
 * once distributions exceed the calls: the P/L amount is still right, its
 * percentage is then undefined (holdingProfitLoss).
 */
export function privateEquityCostBasis(input: CapitalAccountInput): number | null {
  if (input.costBasis != null) return input.costBasis;
  if (!input.flows.some((f) => f.type === "call")) return null;
  return netContributedCapital(input);
}

// ═══════════════════════════════════════════════════════════════
// Public market equivalent (ENG-379)
// ═══════════════════════════════════════════════════════════════

/**
 * A benchmark index's level on a day (YYYY-MM-DD), null when unknown
 * (before its history). The last close on or before the day
 * (portfolio/benchmark.ts closeOnOrBefore).
 */
export type BenchmarkLevelOn = (date: string) => number | null;

/**
 * A cash flow of the IRR, kept apart by kind for the PME: the calls
 * (negative), the distributions and the NAV taken as paid out on its
 * date (positive).
 */
export interface PmeCashFlow extends DatedAmount {
  kind: CapitalFlowType | "nav";
}

export interface PublicMarketEquivalent {
  /**
   * Kaplan-Schoar PME: the distributions and NAV over the calls, each
   * compounded by the index to the last date. Above 1 the investment beat
   * the index, below 1 it lagged it.
   */
  ksPme: number;
  /**
   * Long-Nickels PME IRR: the IRR the calls and distributions would have
   * earned in the index (the calls bought it, the distributions sold it,
   * what is left is the final value). Null when the distributions sold
   * more than the index position held (a negative final value, where the
   * method breaks down) or the IRR has no root.
   */
  lnIrr: number | null;
  /**
   * The IRR of the same flows, in the index's currency like lnIrr (so it
   * can differ from a foreign-currency account's own IRR)
   */
  irr: number | null;
  /** The last date: where every flow is compounded to */
  asOf: string;
}

/**
 * The public market equivalent of the flows against a benchmark index,
 * every flow compounded to the last date by the index's growth since its
 * own date. Null when there is no call or nothing paid back (no NAV, no
 * distribution), or the index has no level on a flow's date (its history
 * starts later).
 */
export function publicMarketEquivalent(
  flows: readonly PmeCashFlow[],
  levelOn: BenchmarkLevelOn,
): PublicMarketEquivalent | null {
  const valid = flows.filter((f) => Number.isFinite(f.amount) && f.amount !== 0 && isIsoDate(f.date));
  if (!valid.some((f) => f.amount < 0) || !valid.some((f) => f.amount > 0)) return null;
  const asOf = valid.reduce((last, f) => (f.date > last ? f.date : last), valid[0].date);
  const end = levelOn(asOf);
  if (end === null || !(end > 0)) return null;

  let calls = 0;
  let returned = 0;
  // The index position the calls bought and the distributions sold, at asOf
  let indexValue = 0;
  for (const f of valid) {
    const level = levelOn(f.date);
    if (level === null || !(level > 0)) return null;
    const compounded = Math.abs(f.amount) * (end / level);
    if (f.amount < 0) {
      calls += compounded;
      indexValue += compounded;
    } else {
      returned += compounded;
      if (f.kind !== "nav") indexValue -= compounded;
    }
  }

  const lnIrr =
    indexValue >= 0
      ? xirr([
          ...valid.filter((f) => f.kind !== "nav"),
          ...(indexValue > 0 ? [{ date: asOf, amount: indexValue }] : []),
        ])
      : null;
  return { ksPme: returned / calls, lnIrr, irr: xirr(valid), asOf };
}

/**
 * The PME of accounts pooled (one account alone, or a total): the same
 * cash flows as their IRR (pooledCapitalAccountMetrics), against the
 * index. The amounts must be in the index's currency at each date's rate
 * (capitalAccountAtDatedRates): a fund in USD measured against an EUR
 * index in USD would leave the exchange rate's move out of the comparison.
 */
export function pooledPublicMarketEquivalent(
  inputsInIndexCurrency: readonly CapitalAccountInput[],
  levelOn: BenchmarkLevelOn,
): PublicMarketEquivalent | null {
  // pooledCapitalAccountMetrics' IRR flows; `today` only flags staleness
  const flows: PmeCashFlow[] = [];
  for (const input of inputsInIndexCurrency) flows.push(...accountCashFlows(input));
  return publicMarketEquivalent(flows, levelOn);
}

/**
 * The account with every amount converted at its own date's rate
 * (`convert`, e.g. into EUR for the PME against an EUR index): each flow
 * and valuation at its date, the cost basis at the first valuation's (the
 * date it stands in for a call on). The commitment is left out (no date).
 * Null when any amount has no rate.
 */
export function capitalAccountAtDatedRates(
  input: CapitalAccountInput,
  convert: (amount: number, date: string) => number | null,
): CapitalAccountInput | null {
  const valuations: ManualValuation[] = [];
  for (const v of input.valuations) {
    const value = convert(v.value, v.date);
    if (value === null) return null;
    valuations.push({ date: v.date, value });
  }
  const flows: CapitalAccountFlow[] = [];
  for (const f of input.flows) {
    const amount = convert(f.amount, f.date);
    if (amount === null) return null;
    flows.push({ ...f, amount });
  }
  let costBasis: number | null = null;
  if (input.costBasis != null) {
    const first = [...input.valuations].sort((a, b) => (a.date < b.date ? -1 : 1))[0];
    costBasis = first ? convert(input.costBasis, first.date) : null;
    if (first && costBasis === null) return null;
  }
  return { valuations, flows, commitment: null, costBasis };
}
