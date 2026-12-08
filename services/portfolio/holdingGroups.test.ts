import { describe, expect, it } from "vitest";

import {
  ALL,
  accountKey,
  accountOptions,
  brokerKey,
  costSource,
  groupActivity,
  groupHoldings,
  holdingAccount,
  matchesAccountFilter,
  searchHoldingGroups,
  securityKeys,
  sortHoldingGroups,
  type HoldingInput,
} from "./holdingGroups";

const IWDA = "IE00B4L5Y983";
const AAPL_ISIN = "US0378331005";

const pos = (overrides: Partial<HoldingInput> & { id: string }): HoldingInput => ({
  provider: "snaptrade",
  source: "brokerPosition",
  symbol: "IWDA",
  name: "iShares Core MSCI World",
  quantity: 1,
  value: 100,
  ...overrides,
});

/** A position's P/L as the server sets it: value − cost, when the cost is known */
const withPl = (p: HoldingInput): HoldingInput =>
  p.costBasis != null && p.profitLoss === undefined
    ? { ...p, profitLoss: p.value - p.costBasis }
    : p;

const group = (inputs: HoldingInput[]) => groupHoldings(inputs.map(withPl), (x) => x);

describe("securityKeys", () => {
  it("keys by ISIN, joins a symbol-only position to its symbol's ISIN, else by symbol", () => {
    expect(
      securityKeys([
        pos({ id: "a", isin: IWDA }),
        pos({ id: "b", provider: "bitpanda", source: "bitpanda", isin: null }),
        pos({ id: "c", symbol: "msft", isin: undefined }),
        pos({ id: "d", symbol: "", isin: "not-an-isin" }),
      ]),
    ).toEqual([IWDA, IWDA, "symbol:MSFT", "id:d"]);
  });

  it("keeps a symbol-only position apart when its symbol names two ISINs", () => {
    const keys = securityKeys([
      pos({ id: "a", symbol: "X", isin: IWDA }),
      pos({ id: "b", symbol: "X", isin: AAPL_ISIN }),
      pos({ id: "c", symbol: "X" }),
    ]);
    expect(keys).toEqual([IWDA, AAPL_ISIN, "symbol:X"]);
  });
});

describe("groupHoldings", () => {
  it("merges one security across brokers, largest member first", () => {
    const [other, row] = group([
      pos({ id: "a", isin: IWDA, value: 300, quantity: 3, costBasis: 250, broker: "IBKR" }),
      pos({ id: "b", isin: IWDA, value: 700, quantity: 7, costBasis: 500, broker: "Scalable" }),
      pos({ id: "c", symbol: "MSFT", name: "MSFT", value: 600 }),
    ]);
    expect(other.key).toBe(IWDA);
    expect(other.members.map((m) => m.input.id)).toEqual(["b", "a"]);
    expect(other).toMatchObject({
      value: 1000,
      quantity: 10,
      costBasis: 750,
      profitLoss: 250,
      costCoverage: "full",
      weight: 0.625,
      isin: IWDA,
    });
    expect(other.profitLossPercent).toBeCloseTo(33.333, 2);
    expect(row.key).toBe("symbol:MSFT");
    expect(row.costCoverage).toBe("none");
    expect(row.profitLoss).toBeNull();
  });

  it("counts P/L only over the members with a known cost", () => {
    const [row] = group([
      pos({ id: "a", isin: IWDA, value: 100, costBasis: 80 }),
      pos({ id: "b", isin: IWDA, value: 50 }),
    ]);
    expect(row).toMatchObject({
      value: 150,
      costBasis: 80,
      profitLoss: 20,
      costCoverage: "partial",
    });
  });

  it("leaves a position valued at cost (a cost, no P/L) out of the P/L", () => {
    const [row] = group([
      pos({ id: "a", isin: IWDA, value: 100, costBasis: 80 }),
      pos({ id: "b", isin: IWDA, value: 40, costBasis: 40, profitLoss: null }),
    ]);
    expect(row).toMatchObject({ profitLoss: 20, costBasis: 80, costCoverage: "partial" });
    expect(row.members[1].costSource).toBe("broker");
  });

  it("names a row after a member whose name is more than its ticker", () => {
    const [row] = group([
      pos({ id: "a", isin: IWDA, name: "IWDA", value: 500 }),
      pos({ id: "b", isin: IWDA, name: "iShares Core MSCI World", value: 10 }),
    ]);
    expect(row.name).toBe("iShares Core MSCI World");
  });

  it("gives shorts no weight", () => {
    const rows = group([
      pos({ id: "a", symbol: "A", value: 25 }),
      pos({ id: "c", symbol: "C", value: 75 }),
      pos({ id: "b", symbol: "B", value: -10 }),
    ]);
    expect(rows.map((r) => [r.key, r.weight])).toEqual([
      ["symbol:C", 0.75],
      ["symbol:A", 0.25],
      ["symbol:B", 0],
    ]);
    expect(group([])).toEqual([]);
  });

  it("filters by account, keeping the keys and the unfiltered whole", () => {
    const inputs = [
      pos({ id: "a", isin: IWDA, value: 60, broker: "IBKR" }),
      pos({ id: "b", provider: "bitpanda", source: "bitpanda", value: 20 }),
      pos({ id: "c", symbol: "MSFT", value: 20, broker: "IBKR" }),
    ];
    const bitpanda = brokerKey(holdingAccount(inputs[1]));
    const rows = groupHoldings(inputs, (x) => x, {
      filter: { broker: bitpanda, account: ALL },
    });
    expect(rows.map((r) => [r.key, r.value, r.weight])).toEqual([[IWDA, 20, 0.2]]);
    expect(rows[0].members.map((m) => m.input.id)).toEqual(["b"]);
  });
});

describe("cost estimated at today's rate", () => {
  it("flags a row whose P/L counts a position with its cost at today's rate", () => {
    const [row] = group([
      pos({ id: "a", isin: IWDA, value: 100, costBasis: 80 }),
      pos({ id: "b", isin: IWDA, value: 50, costBasis: 40, costFxEstimated: true }),
    ]);
    expect(row.costFxEstimated).toBe(true);
    const [plain] = group([pos({ id: "a", isin: IWDA, value: 100, costBasis: 80 })]);
    expect(plain.costFxEstimated).toBe(false);
  });

  it("ignores the flag on a position left out of the P/L", () => {
    const [row] = group([
      pos({ id: "a", isin: IWDA, value: 100, costBasis: 80 }),
      pos({ id: "b", isin: IWDA, value: 40, costBasis: 40, profitLoss: null, costFxEstimated: true }),
    ]);
    expect(row.costFxEstimated).toBe(false);
  });
});

describe("costSource", () => {
  it("says where each kind of cost comes from", () => {
    expect(costSource({ source: "brokerPosition", costBasis: 1 })).toBe("broker");
    expect(
      costSource({ source: "brokerPosition", costBasis: 1, costFxEstimated: true }),
    ).toBe("brokerFxEstimated");
    expect(costSource({ source: "bitpanda", costBasis: 1 })).toBe("trades");
    expect(costSource({ source: "bankDepot", costBasis: 1 })).toBe("trades");
    expect(costSource({ source: "manualAsset", costBasis: 0 })).toBe("manual");
    expect(costSource({ source: "brokerPosition", costBasis: null })).toBe("unknown");
    expect(costSource({ source: "bitpanda" })).toBe("unknown");
  });
});

describe("account filters", () => {
  const ibkrA = holdingAccount(pos({ id: "1", broker: " IBKR ", account: "Main" }));
  const ibkrB = holdingAccount(pos({ id: "2", broker: "IBKR", account: "IRA" }));
  const bitpanda = holdingAccount(pos({ id: "3", provider: "bitpanda", broker: "" }));

  it("lists each broker once and the accounts of the picked broker", () => {
    const all = accountOptions([ibkrA, ibkrB, ibkrA, bitpanda]);
    expect(all.brokers.map((b) => b.key)).toEqual(["bitpanda|", "snaptrade|IBKR"]);
    expect(all.accounts).toHaveLength(3);
    const ibkr = accountOptions([ibkrA, ibkrB, bitpanda], brokerKey(ibkrA));
    expect(ibkr.accounts.map((a) => a.account)).toEqual(["IRA", "Main"]);
  });

  it("keeps two team members' accounts of the same name apart", () => {
    const mine = holdingAccount(pos({ id: "4", broker: "IBKR", account: "Main", owner: "m1" }));
    const theirs = holdingAccount(pos({ id: "5", broker: "IBKR", account: "Main", owner: "m2" }));
    const options = accountOptions([mine, theirs]);
    expect(options.brokers).toHaveLength(1);
    expect(options.brokers[0].owner).toBeNull();
    expect(options.accounts.map((a) => a.owner)).toEqual(["m1", "m2"]);
    expect(
      matchesAccountFilter(theirs, { broker: ALL, account: accountKey(mine) }),
    ).toBe(false);
    expect(
      matchesAccountFilter(theirs, { broker: brokerKey(mine), account: ALL }),
    ).toBe(true);
  });

  it("matches by broker and account", () => {
    expect(matchesAccountFilter(ibkrA, { broker: ALL, account: ALL })).toBe(true);
    expect(matchesAccountFilter(ibkrA, { broker: brokerKey(ibkrB), account: ALL })).toBe(true);
    expect(
      matchesAccountFilter(ibkrA, { broker: ALL, account: accountKey(ibkrB) }),
    ).toBe(false);
    expect(matchesAccountFilter(bitpanda, { broker: brokerKey(ibkrA), account: ALL })).toBe(
      false,
    );
  });
});

describe("searchHoldingGroups", () => {
  const rows = group([
    pos({ id: "a", isin: IWDA, broker: "Scalable" }),
    pos({ id: "b", symbol: "MSFT", name: "Microsoft", account: "Roth IRA" }),
  ]);

  it("finds by name, ISIN, broker or account", () => {
    expect(searchHoldingGroups(rows, "micro").map((r) => r.key)).toEqual(["symbol:MSFT"]);
    expect(searchHoldingGroups(rows, "ie00b4").map((r) => r.key)).toEqual([IWDA]);
    expect(searchHoldingGroups(rows, "scalable").map((r) => r.key)).toEqual([IWDA]);
    expect(searchHoldingGroups(rows, "roth").map((r) => r.key)).toEqual(["symbol:MSFT"]);
    expect(searchHoldingGroups(rows, "  ")).toHaveLength(2);
  });
});

describe("groupActivity", () => {
  const activity = [
    { id: 1, provider: "snaptrade" as const, symbol: "iwda", isin: undefined },
    { id: 2, provider: "bitpanda" as const, symbol: "IWDA", isin: undefined },
    { id: 3, provider: "plaid" as const, symbol: "A0RPWH", isin: IWDA },
    { id: 4, provider: "snaptrade" as const, symbol: "MSFT", isin: undefined },
  ];

  it("matches the activity of a row's ISINs and its members' symbols per provider", () => {
    const [row] = group([pos({ id: "a", isin: IWDA })]);
    expect(groupActivity(activity, row).map((r) => r.id)).toEqual([1, 3]);
    const [both] = group([
      pos({ id: "a", isin: IWDA }),
      pos({ id: "b", provider: "bitpanda", source: "bitpanda" }),
    ]);
    expect(groupActivity(activity, both).map((r) => r.id)).toEqual([1, 2, 3]);
  });

  it("matches nothing for a manual asset", () => {
    const [row] = group([pos({ id: "m", provider: "manual", source: "manualAsset", symbol: "" })]);
    expect(groupActivity(activity, row)).toEqual([]);
  });
});

describe("sortHoldingGroups", () => {
  const rows = group([
    pos({ id: "a", symbol: "A", name: "Beta", value: 10, costBasis: 5 }),
    pos({ id: "b", symbol: "B", name: "Alpha", value: 30 }),
    pos({ id: "c", symbol: "C", name: "Gamma", value: 20, costBasis: 30 }),
  ]);
  const names = (field: "name" | "value" | "profitLoss", dir: "asc" | "desc") =>
    sortHoldingGroups(rows, field, dir).map((r) => r.name);

  it("sorts by name, value or P/L, rows without a P/L last", () => {
    expect(names("name", "asc")).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(names("value", "desc")).toEqual(["Alpha", "Gamma", "Beta"]);
    expect(names("profitLoss", "desc")).toEqual(["Beta", "Gamma", "Alpha"]);
    expect(names("profitLoss", "asc")).toEqual(["Gamma", "Beta", "Alpha"]);
  });
});
