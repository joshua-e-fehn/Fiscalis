import { describe, expect, it } from "vitest";

import {
  activityDate,
  activityTotals,
  compareActivityByDateDesc,
  filterActivity,
  findHeld,
  groupByMonth,
  heldIsinKey,
  heldSymbolKey,
  isBitpandaSecurityType,
  normalizeActivityType,
  resolveActivitySubcategory,
  type ActivityType,
} from "./activity";
import { valuationSteps } from "./manualAssets";

describe("normalizeActivityType", () => {
  it("maps SnapTrade activity types, any case", () => {
    expect(normalizeActivityType("snaptrade", "BUY")).toBe("buy");
    expect(normalizeActivityType("snaptrade", "sell")).toBe("sell");
    expect(normalizeActivityType("snaptrade", "DIVIDEND")).toBe("dividend");
    expect(normalizeActivityType("snaptrade", "REI")).toBe("dividend");
    expect(normalizeActivityType("snaptrade", "STOCK_DIVIDEND")).toBe("dividend");
    expect(normalizeActivityType("snaptrade", "FEE")).toBe("fee");
    expect(normalizeActivityType("snaptrade", "TAX")).toBe("fee");
    expect(normalizeActivityType("snaptrade", "INTEREST")).toBe("interest");
    expect(normalizeActivityType("snaptrade", "CONTRIBUTION")).toBe("transfer");
    expect(normalizeActivityType("snaptrade", "WITHDRAWAL")).toBe("transfer");
    expect(normalizeActivityType("snaptrade", "TRANSFER")).toBe("transfer");
    expect(normalizeActivityType("snaptrade", "SPLIT")).toBe("other");
    expect(normalizeActivityType("snaptrade", "OPTIONEXPIRATION")).toBe("other");
    expect(normalizeActivityType("snaptrade", "")).toBe("other");
  });

  it("maps Bitpanda's normalized types; a reward on a security is other", () => {
    expect(normalizeActivityType("bitpanda", "buy")).toBe("buy");
    expect(normalizeActivityType("bitpanda", "sell")).toBe("sell");
    expect(normalizeActivityType("bitpanda", "deposit")).toBe("transfer");
    expect(normalizeActivityType("bitpanda", "withdrawal")).toBe("transfer");
    expect(normalizeActivityType("bitpanda", "transfer")).toBe("transfer");
    expect(normalizeActivityType("bitpanda", "reward")).toBe("other");
    expect(normalizeActivityType("bitpanda", "refund")).toBe("other");
  });

  it("maps a bank depot trade's side", () => {
    expect(normalizeActivityType("plaid", "buy")).toBe("buy");
    expect(normalizeActivityType("plaid", "sell")).toBe("sell");
    expect(normalizeActivityType("plaid", "split")).toBe("other");
  });
});

describe("subcategory resolution", () => {
  const held = new Map([
    [heldSymbolKey("snaptrade", "VWCE"), { category: "equities", subcategory: "etfs", name: "Vanguard" }],
    [heldSymbolKey("snaptrade", "BTC"), { category: "crypto", subcategory: "bitcoin", name: "Bitcoin" }],
    [heldIsinKey("DE000A2N8127"), { category: "equities", subcategory: "funds", name: "Fund" }],
    [heldSymbolKey("bitpanda", "TSLA"), { category: "equities", subcategory: "stocks", name: "Tesla" }],
  ]);

  it("finds a holding by ISIN first, then by the provider's symbol, any case", () => {
    expect(findHeld({ provider: "snaptrade", symbol: "vwce" }, held)?.subcategory).toBe("etfs");
    expect(findHeld({ provider: "plaid", isin: "de000a2n8127" }, held)?.subcategory).toBe("funds");
    // Symbols are per provider
    expect(findHeld({ provider: "bitpanda", symbol: "VWCE" }, held)).toBeUndefined();
    expect(findHeld({ provider: "snaptrade", symbol: "TSLA" }, held)).toBeUndefined();
  });

  it("takes the held subcategory; a holding in another category is not equities", () => {
    expect(resolveActivitySubcategory(held.get(heldSymbolKey("snaptrade", "VWCE")))).toBe("etfs");
    expect(resolveActivitySubcategory(held.get(heldSymbolKey("snaptrade", "BTC")))).toBeNull();
  });

  it("falls back to the security's classification once the holding is gone", () => {
    expect(resolveActivitySubcategory(undefined, { category: "equities", subcategory: "stocks" })).toBe(
      "stocks",
    );
    expect(resolveActivitySubcategory(undefined, { category: "crypto", subcategory: "altcoins" })).toBeNull();
    // Known not to be equities
    expect(resolveActivitySubcategory(undefined, null)).toBeNull();
    // Nothing known: equities of an unknown subcategory
    expect(resolveActivitySubcategory(undefined)).toBe("unknown");
  });

  it("prefers the holding over the fallback", () => {
    expect(
      resolveActivitySubcategory(
        { category: "equities", subcategory: "etfs" },
        { category: "equities", subcategory: "stocks" },
      ),
    ).toBe("etfs");
  });

  it("reads a subcategory outside equities' as unknown", () => {
    expect(resolveActivitySubcategory({ category: "equities", subcategory: "bogus" })).toBe("unknown");
  });

  it("treats Bitpanda coins, metals and cash as never a security", () => {
    expect(isBitpandaSecurityType("stock")).toBe(true);
    expect(isBitpandaSecurityType("etf")).toBe(true);
    expect(isBitpandaSecurityType("unknown")).toBe(true);
    expect(isBitpandaSecurityType(undefined)).toBe(true);
    for (const type of ["crypto", "metal", "commodity", "fiat", "index", "CRYPTO"]) {
      expect(isBitpandaSecurityType(type)).toBe(false);
    }
  });
});

describe("activityTotals", () => {
  const row = (type: ActivityType, amount: number | null, fee: number | null = null) => ({
    type,
    amount,
    fee,
  });

  it("sums bought, sold, dividends and fees (amounts with either sign)", () => {
    const totals = activityTotals(
      [
        row("buy", -1000, 2),
        row("buy", 500),
        row("sell", 300, 1),
        row("dividend", 12.5),
        row("fee", -3),
        row("interest", 9),
        row("transfer", 1000),
        row("other", 50),
      ],
      (r) => r.amount,
      (r) => r.fee,
    );
    expect(totals).toEqual({
      bought: 1500,
      sold: 300,
      dividends: 12.5,
      fees: 6,
      buyCount: 2,
      sellCount: 1,
      dividendCount: 1,
      feeCount: 1,
      notConverted: 0,
    });
  });

  it("leaves a row without a rate out and counts it", () => {
    const totals = activityTotals([row("buy", null), row("buy", 10), row("transfer", null)], (r) => r.amount);
    expect(totals.bought).toBe(10);
    expect(totals.buyCount).toBe(1);
    expect(totals.notConverted).toBe(1);
  });
});

describe("filterActivity", () => {
  const rows = [
    { type: "buy", symbol: "SAP", name: "SAP SE", isin: "DE0007164600" },
    { type: "dividend", symbol: "SAP", name: "SAP SE", isin: undefined },
    { type: "buy", symbol: "VWCE", name: "Vanguard FTSE All-World", isin: undefined },
  ];
  const text = (r: (typeof rows)[number]) => [r.symbol, r.name, r.isin];

  it("filters by type and by text in any field, case-insensitive", () => {
    expect(filterActivity(rows, "all", "", text)).toHaveLength(3);
    expect(filterActivity(rows, "buy", "", text)).toHaveLength(2);
    expect(filterActivity(rows, "all", " vanguard ", text)).toEqual([rows[2]]);
    expect(filterActivity(rows, "all", "de0007", text)).toEqual([rows[0]]);
    expect(filterActivity(rows, "dividend", "vwce", text)).toEqual([]);
  });
});

describe("groupByMonth", () => {
  it("groups by UTC month in list order, undated last", () => {
    const items = [
      { id: "a", date: "2026-11-30T23:30:00-02:00" }, // Dec 1 in UTC
      { id: "b", date: "2026-11-15" },
      { id: "c", date: null },
      { id: "d", date: "2026-11-01T00:00:00Z" },
      { id: "e", date: "garbage" },
    ];
    const groups = groupByMonth(items, (i) => i.date);
    expect(groups.map((g) => [g.month, g.items.map((i) => i.id)])).toEqual([
      ["2026-12", ["a"]],
      ["2026-11", ["b", "d"]],
      [null, ["c", "e"]],
    ]);
  });
});

describe("dates", () => {
  it("reads ISO dates as stored and epoch seconds or ms as ISO", () => {
    expect(activityDate("2026-11-15")).toBe("2026-11-15");
    expect(activityDate("1763208000")).toBe("2025-11-15T12:00:00.000Z");
    expect(activityDate("1763208000000")).toBe("2025-11-15T12:00:00.000Z");
    expect(activityDate("")).toBeNull();
    expect(activityDate("not a date")).toBeNull();
    expect(activityDate(undefined)).toBeNull();
  });

  it("sorts newest first, undated last", () => {
    const rows = [{ date: null }, { date: "2026-01-01" }, { date: "2026-03-01T10:00:00Z" }];
    expect([...rows].sort(compareActivityByDateDesc).map((r) => r.date)).toEqual([
      "2026-03-01T10:00:00Z",
      "2026-01-01",
      null,
    ]);
  });
});

describe("valuationSteps", () => {
  it("lists valuations newest first with the change since the previous one", () => {
    expect(
      valuationSteps([
        { date: "2026-06-01", value: 120 },
        { date: "2026-01-01", value: 100 },
        { date: "2026-09-01", value: 90 },
      ]),
    ).toEqual([
      { date: "2026-09-01", value: 90, change: -30 },
      { date: "2026-06-01", value: 120, change: 20 },
      { date: "2026-01-01", value: 100, change: null },
    ]);
    expect(valuationSteps([])).toEqual([]);
  });
});
