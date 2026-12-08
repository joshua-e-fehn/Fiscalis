/**
 * The Holdings tab of a subcategory page (ENG-382): the same security held
 * at several brokers or accounts as one row, with the positions it merges.
 *
 * - A security is known by its ISIN; a position without one (a Bitpanda
 *   holding, a broker that sends none) joins the ISIN its symbol is held
 *   under elsewhere when that is a single one, else it is keyed by its
 *   symbol. A position with neither is a row of its own.
 * - A row's P/L (and the cost it is a share of) is summed over the
 *   positions that have one; `costCoverage` says whether that is all,
 *   some or none of them, so a partial P/L is never shown as the whole. A
 *   position can know its cost but have no P/L (valued at cost when it
 *   has no price, aggregate.ts profitLossCostBase).
 * - A row's weight is its share of the positive total of all the rows.
 * - Where a position is held (provider, broker, account) is read once
 *   here and drives the broker and account filters. Filtering keeps the
 *   rows' keys and the whole as it is without the filter: a row narrowed
 *   to one broker is the same security, weighed against the same total.
 * - A row's activity is matched by the keys the activity log names a
 *   holding by (activity.ts heldSymbolKey / heldIsinKey).
 *
 * Values may be in any one currency. Framework-free: the app and vitest.
 */

import { isIsin } from "../pricing/yahooFundMetadata";
import {
  heldIsinKey,
  heldSymbolKey,
  type ActivityProvider,
  type ActivityRow,
} from "./activity";

// ═══════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════

/** What grouping reads of a position. */
export interface HoldingInput {
  /** Unique per position (the unified position's `_id`) */
  id: string;
  /** FinancialProvider: snaptrade, bitpanda, plaid, manual, ... */
  provider: string;
  /** HoldingSource (services/portfolio/aggregate.ts) */
  source: string;
  symbol: string;
  name: string;
  isin?: string | null;
  quantity: number;
  value: number;
  /** Null or absent when unknown (never 0 for that) */
  costBasis?: number | null;
  /** value − costBasis; null or absent when there is none */
  profitLoss?: number | null;
  /** The cost is converted at today's rate (convex/lib/netWorth.ts) */
  costFxEstimated?: boolean;
  /** The broker or institution name, when the provider says */
  broker?: string | null;
  /** The account name (or depot number), when the provider says */
  account?: string | null;
  /**
   * Whose position it is, in a team workspace (the member's id); absent in
   * a personal one. Two members' accounts of the same name are two.
   */
  owner?: string | null;
}

/** Where a position is held. */
export interface HoldingAccount {
  provider: string;
  broker: string | null;
  account: string | null;
  /** The owning member's id in a team workspace, else null */
  owner: string | null;
}

/** Where a position's cost basis comes from. */
export type CostSource =
  /** The broker's reported cost (SnapTrade), at the rates of its trades */
  | "broker"
  /** The broker's reported cost at today's rate: the trade dates are unknown */
  | "brokerFxEstimated"
  /** Average cost of the synced trades (Bitpanda, a bank depot) */
  | "trades"
  /** Entered by the user (a manual asset, a vault item) */
  | "manual"
  /** No cost is known */
  | "unknown";

export interface HoldingMember<T> {
  item: T;
  input: HoldingInput;
  account: HoldingAccount;
  costSource: CostSource;
}

export type CostCoverage = "full" | "partial" | "none";

export interface HoldingGroup<T> {
  key: string;
  name: string;
  symbol: string;
  isin: string | null;
  /** Largest first */
  members: HoldingMember<T>[];
  value: number;
  quantity: number;
  /** Sum of the costs of the positions with a P/L; null when none has one */
  costBasis: number | null;
  /** Over the positions with one; null when none has one */
  profitLoss: number | null;
  profitLossPercent: number | null;
  costCoverage: CostCoverage;
  /**
   * A position counted in the P/L has its cost at today's exchange rate
   * (costFxEstimated): the row's P/L is an estimate
   */
  costFxEstimated: boolean;
  /** Share of the positive total, 0..1; 0 when not worth anything positive */
  weight: number;
}

// ═══════════════════════════════════════════════════════════════
// Account and cost source
// ═══════════════════════════════════════════════════════════════

const trimmed = (value: string | null | undefined) => {
  const text = value?.trim();
  return text ? text : null;
};

export function holdingAccount(input: HoldingInput): HoldingAccount {
  return {
    provider: input.provider,
    broker: trimmed(input.broker),
    account: trimmed(input.account),
    owner: trimmed(input.owner),
  };
}

/** A broker filter's value: the provider and its broker name. */
export function brokerKey(account: HoldingAccount): string {
  return `${account.provider}|${account.broker ?? ""}`;
}

/**
 * An account filter's value: the broker, the owner (in a team workspace)
 * and the account name.
 */
export function accountKey(account: HoldingAccount): string {
  return `${brokerKey(account)}|${account.owner ?? ""}|${account.account ?? ""}`;
}

export function costSource(
  input: Pick<HoldingInput, "source" | "costBasis" | "costFxEstimated">,
): CostSource {
  if (input.costBasis == null || !Number.isFinite(input.costBasis)) return "unknown";
  switch (input.source) {
    case "brokerPosition":
      return input.costFxEstimated ? "brokerFxEstimated" : "broker";
    case "bitpanda":
    case "bankDepot":
      return "trades";
    case "manualAsset":
    case "vault":
      return "manual";
    default:
      return "unknown";
  }
}

// ═══════════════════════════════════════════════════════════════
// Filters
// ═══════════════════════════════════════════════════════════════

/** A filter value meaning no filter. */
export const ALL = "all";

export interface AccountFilter {
  /** A brokerKey, or ALL */
  broker: string;
  /** An accountKey, or ALL */
  account: string;
}

export function matchesAccountFilter(
  account: HoldingAccount,
  filter: AccountFilter,
): boolean {
  return (
    (filter.broker === ALL || brokerKey(account) === filter.broker) &&
    (filter.account === ALL || accountKey(account) === filter.account)
  );
}

export interface AccountOption extends HoldingAccount {
  key: string;
}

/**
 * The brokers, and the accounts (of `broker` when one is picked), the
 * positions are held at, each once, in name order.
 */
export function accountOptions(
  accounts: readonly HoldingAccount[],
  broker: string = ALL,
): { brokers: AccountOption[]; accounts: AccountOption[] } {
  const brokers = new Map<string, AccountOption>();
  const byAccount = new Map<string, AccountOption>();
  for (const a of accounts) {
    const bKey = brokerKey(a);
    if (!brokers.has(bKey)) {
      brokers.set(bKey, { ...a, account: null, owner: null, key: bKey });
    }
    if (broker !== ALL && bKey !== broker) continue;
    const aKey = accountKey(a);
    if (!byAccount.has(aKey)) byAccount.set(aKey, { ...a, key: aKey });
  }
  const order = (x: AccountOption, y: AccountOption) =>
    x.key.localeCompare(y.key);
  return {
    brokers: [...brokers.values()].sort(order),
    accounts: [...byAccount.values()].sort(order),
  };
}

// ═══════════════════════════════════════════════════════════════
// Grouping
// ═══════════════════════════════════════════════════════════════

const upper = (value: string | null | undefined) =>
  value?.trim().toUpperCase() ?? "";

const isinOf = (input: HoldingInput): string | null => {
  const isin = upper(input.isin);
  return isIsin(isin) ? isin : null;
};

/**
 * The key of each position's security: its ISIN; else the one ISIN its
 * symbol is held under by another position; else its symbol; else its id.
 */
export function securityKeys(inputs: readonly HoldingInput[]): string[] {
  const isinsBySymbol = new Map<string, Set<string>>();
  for (const input of inputs) {
    const isin = isinOf(input);
    const symbol = upper(input.symbol);
    if (!isin || !symbol) continue;
    const isins = isinsBySymbol.get(symbol) ?? new Set<string>();
    isins.add(isin);
    isinsBySymbol.set(symbol, isins);
  }
  return inputs.map((input) => {
    const isin = isinOf(input);
    if (isin) return isin;
    const symbol = upper(input.symbol);
    if (!symbol) return `id:${input.id}`;
    const isins = isinsBySymbol.get(symbol);
    return isins?.size === 1 ? [...isins][0] : `symbol:${symbol}`;
  });
}

/** The name of a row: the largest position's that is more than its ticker. */
function groupName(members: readonly HoldingMember<unknown>[]): string {
  const named = members.find(
    (m) => m.input.name.trim() && upper(m.input.name) !== upper(m.input.symbol),
  );
  return (named ?? members[0]).input.name;
}

function summarize<T>(key: string, members: HoldingMember<T>[]): HoldingGroup<T> {
  members.sort((a, b) => b.input.value - a.input.value);
  let value = 0;
  let quantity = 0;
  let cost = 0;
  let profit = 0;
  let costed = 0;
  let costFxEstimated = false;
  for (const { input } of members) {
    value += input.value;
    quantity += input.quantity;
    if (input.profitLoss != null && Number.isFinite(input.profitLoss)) {
      profit += input.profitLoss;
      cost += input.costBasis ?? 0;
      costed++;
      if (input.costFxEstimated) costFxEstimated = true;
    }
  }
  const profitLoss = costed > 0 ? profit : null;
  return {
    key,
    name: groupName(members),
    symbol: members[0].input.symbol,
    isin: members.map((m) => isinOf(m.input)).find(Boolean) ?? null,
    members,
    value,
    quantity,
    costBasis: costed > 0 ? cost : null,
    profitLoss,
    profitLossPercent:
      profitLoss !== null && cost > 0 ? (profitLoss / cost) * 100 : null,
    costCoverage:
      costed === 0 ? "none" : costed === members.length ? "full" : "partial",
    costFxEstimated,
    weight: 0,
  };
}

/**
 * The positions merged by security, largest row first, each with its
 * positions largest first. With a `filter`, only the positions held
 * there; a row with none is left out.
 */
export function groupHoldings<T>(
  items: readonly T[],
  read: (item: T) => HoldingInput,
  options?: { filter?: AccountFilter },
): HoldingGroup<T>[] {
  const inputs = items.map(read);
  const keys = securityKeys(inputs);
  const byKey = new Map<string, HoldingMember<T>[]>();
  items.forEach((item, i) => {
    const input = inputs[i];
    const member: HoldingMember<T> = {
      item,
      input,
      account: holdingAccount(input),
      costSource: costSource(input),
    };
    const members = byKey.get(keys[i]);
    if (members) members.push(member);
    else byKey.set(keys[i], [member]);
  });

  let total = 0;
  for (const members of byKey.values()) {
    const value = members.reduce((sum, m) => sum + m.input.value, 0);
    if (value > 0) total += value;
  }

  const filter = options?.filter;
  const groups: HoldingGroup<T>[] = [];
  for (const [key, all] of byKey) {
    const members = filter
      ? all.filter((m) => matchesAccountFilter(m.account, filter))
      : all;
    if (members.length === 0) continue;
    const group = summarize(key, members);
    group.weight = total > 0 && group.value > 0 ? group.value / total : 0;
    groups.push(group);
  }
  return groups.sort((a, b) => b.value - a.value);
}

export type HoldingSortField = "name" | "value" | "profitLoss";

/** Rows by a field; rows without a P/L last either way. */
export function sortHoldingGroups<T>(
  groups: readonly HoldingGroup<T>[],
  field: HoldingSortField,
  direction: "asc" | "desc",
): HoldingGroup<T>[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...groups].sort((a, b) => {
    switch (field) {
      case "name":
        return sign * a.name.localeCompare(b.name);
      case "value":
        return sign * (a.value - b.value);
      case "profitLoss":
        if (a.profitLoss === null || b.profitLoss === null) {
          return (a.profitLoss === null ? 1 : 0) - (b.profitLoss === null ? 1 : 0);
        }
        return sign * (a.profitLoss - b.profitLoss);
    }
  });
}

/**
 * The rows whose name, symbol, ISIN or a position's broker or account
 * contains `query` (case-insensitive, trimmed; empty matches all).
 */
export function searchHoldingGroups<T>(
  groups: readonly HoldingGroup<T>[],
  query: string,
): HoldingGroup<T>[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...groups];
  return groups.filter((g) =>
    [
      g.name,
      g.symbol,
      g.isin,
      ...g.members.flatMap((m) => [m.input.name, m.account.broker, m.account.account]),
    ].some((text) => (text ?? "").toLowerCase().includes(needle)),
  );
}

// ═══════════════════════════════════════════════════════════════
// Activity of a row
// ═══════════════════════════════════════════════════════════════

const ACTIVITY_PROVIDERS: ReadonlySet<string> = new Set<ActivityProvider>([
  "snaptrade",
  "bitpanda",
  "plaid",
]);

/**
 * The activity rows of a row's security, in the order given: those of
 * one of its ISINs, or of a position's symbol at the same provider.
 */
export function groupActivity<
  R extends Pick<ActivityRow, "provider" | "symbol" | "isin">,
>(rows: readonly R[], group: Pick<HoldingGroup<unknown>, "members">): R[] {
  const keys = new Set<string>();
  for (const { input } of group.members) {
    const isin = isinOf(input);
    if (isin) keys.add(heldIsinKey(isin));
    if (input.symbol && ACTIVITY_PROVIDERS.has(input.provider)) {
      keys.add(heldSymbolKey(input.provider as ActivityProvider, input.symbol));
    }
  }
  if (keys.size === 0) return [];
  return rows.filter(
    (row) =>
      (row.isin ? keys.has(heldIsinKey(row.isin)) : false) ||
      (row.symbol ? keys.has(heldSymbolKey(row.provider, row.symbol)) : false),
  );
}
