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
  isSnaptradeOptionActivity,
  normalizeActivityType,
  pageActivity,
  reconcileReinvestments,
  resolveActivitySubcategory,
  snaptradeActivityClassification,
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

describe("snaptradeActivityClassification (ENG-400)", () => {
  it("files an option's activity under Options, by contract or by event type", () => {
    expect(
      snaptradeActivityClassification({ type: "BUY", symbol: "AAPL", optionSymbol: "AAPL  250117C00150000" }),
    ).toEqual({ category: "equities", subcategory: "options" });
    expect(snaptradeActivityClassification({ type: "OPTIONEXPIRATION", symbol: "AAPL" })).toEqual({
      category: "equities",
      subcategory: "options",
    });
    expect(snaptradeActivityClassification({ type: "OPTIONASSIGNMENT" })?.subcategory).toBe("options");
    expect(isSnaptradeOptionActivity({ type: "OPTIONEXERCISE" })).toBe(true);
    expect(isSnaptradeOptionActivity({ type: "BUY", optionSymbol: "AAPL  250117C00150000" })).toBe(true);
    expect(isSnaptradeOptionActivity({ type: "BUY" })).toBe(false);
  });

  it("classifies a stored security type as a position of that type", () => {
    expect(snaptradeActivityClassification({ type: "SELL", symbol: "VWCE", assetType: "etf" })).toEqual({
      category: "equities",
      subcategory: "etfs",
    });
    expect(
      snaptradeActivityClassification({ type: "SELL", symbol: "X", assetType: "mutual_fund" })?.subcategory,
    ).toBe("funds");
    // A coin is not equities: the row is left out of the activity
    expect(
      snaptradeActivityClassification({ type: "BUY", symbol: "SOL", assetType: "cryptocurrency" })?.category,
    ).toBe("crypto");
  });

  it("falls back to the stored quote type, else nothing", () => {
    expect(snaptradeActivityClassification({ type: "SELL", symbol: "VWCE" }, "ETF")?.subcategory).toBe("etfs");
    expect(snaptradeActivityClassification({ type: "SELL", symbol: "SAP" }, "EQUITY")?.subcategory).toBe("stocks");
    expect(snaptradeActivityClassification({ type: "SELL", symbol: "SAP" })).toBeUndefined();
    expect(resolveActivitySubcategory(undefined, snaptradeActivityClassification({ type: "SELL" }))).toBe("unknown");
  });
});

describe("reconcileReinvestments (ENG-399)", () => {
  type Row = {
    id: string;
    provider: "snaptrade" | "bitpanda" | "plaid";
    type: ActivityType;
    rawType: string;
    symbol: string;
    date: string | null;
    amount: number;
    currency: string;
    quantity: number | null;
  };
  const row = (id: string, rawType: string, extra: Partial<Row> = {}): Row => ({
    id,
    provider: "snaptrade",
    type: normalizeActivityType("snaptrade", rawType),
    rawType,
    symbol: "VTI",
    date: "2026-06-15",
    amount: 24.5,
    currency: "USD",
    quantity: rawType === "DIVIDEND" ? null : 0.1,
    ...extra,
  });
  const types = (rows: Row[]) => reconcileReinvestments(rows).map((r) => [r.id, r.type]);

  it("keeps an REI reported alone as the dividend", () => {
    expect(types([row("rei", "REI")])).toEqual([["rei", "dividend"]]);
  });

  it("makes an REI next to its cash dividend the purchase with it", () => {
    expect(types([row("div", "DIVIDEND"), row("rei", "REI", { date: "2026-06-17" })])).toEqual([
      ["div", "dividend"],
      ["rei", "buy"],
    ]);
  });

  it("lists an REI that duplicates a dividend and its BUY as other", () => {
    const rows = [row("div", "DIVIDEND"), row("buy", "BUY"), row("rei", "REI")];
    expect(types(rows)).toEqual([
      ["div", "dividend"],
      ["buy", "buy"],
      ["rei", "other"],
    ]);
    const totals = activityTotals(reconcileReinvestments(rows), (r) => r.amount);
    expect(totals.dividends).toBe(24.5);
    expect(totals.bought).toBe(24.5);
  });

  it("pairs only the same symbol, currency, amount and window, each dividend once", () => {
    expect(types([row("div", "DIVIDEND", { symbol: "VXUS" }), row("rei", "REI")])).toEqual([
      ["div", "dividend"],
      ["rei", "dividend"],
    ]);
    expect(types([row("div", "DIVIDEND", { currency: "EUR" }), row("rei", "REI")])[1][1]).toBe("dividend");
    expect(types([row("div", "DIVIDEND", { amount: 30 }), row("rei", "REI")])[1][1]).toBe("dividend");
    expect(types([row("div", "DIVIDEND", { date: "2026-06-01" }), row("rei", "REI")])[1][1]).toBe("dividend");
    // Rounded by the broker: still the same dividend
    expect(types([row("div", "DIVIDEND", { amount: -24.49 }), row("rei", "REI")])[1][1]).toBe("buy");
    // Two REIs, one dividend: the second stays the dividend it records
    expect(
      types([row("div", "DIVIDEND"), row("rei1", "REI"), row("rei2", "REI", { date: "2026-06-16" })]),
    ).toEqual([
      ["div", "dividend"],
      ["rei1", "buy"],
      ["rei2", "dividend"],
    ]);
  });

  it("pairs an REI sent without units with its BUY by amount", () => {
    const rows = [row("div", "DIVIDEND"), row("buy", "BUY"), row("rei", "REI", { quantity: null })];
    expect(types(rows)).toEqual([
      ["div", "dividend"],
      ["buy", "buy"],
      ["rei", "other"],
    ]);
    // Without units, a BUY of another amount is another purchase
    expect(
      types([row("div", "DIVIDEND"), row("buy", "BUY", { amount: 500 }), row("rei", "REI", { quantity: null })])[2][1],
    ).toBe("buy");
  });

  it("leaves other providers' rows alone", () => {
    const bitpanda = row("bp", "REI", { provider: "bitpanda", type: "other" });
    expect(reconcileReinvestments([row("div", "DIVIDEND"), bitpanda])[1]).toBe(bitpanda);
  });
});

describe("pageActivity (ENG-401)", () => {
  const rows = [
    { id: "a", date: "2026-11-03" },
    { id: "c", date: "2026-11-02" },
    { id: "b", date: "2026-11-02" },
    { id: "d", date: "2026-11-01" },
    { id: "e", date: null },
  ].sort(compareActivityByDateDesc);

  it("orders rows of one date by id, so the order is total", () => {
    expect(rows.map((r) => r.id)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("pages through every row once, the cursor of the last page past the end", () => {
    const first = pageActivity(rows, { numItems: 2, cursor: null });
    expect(first.page.map((r) => r.id)).toEqual(["a", "b"]);
    expect(first.isDone).toBe(false);
    const second = pageActivity(rows, { numItems: 2, cursor: first.continueCursor });
    expect(second.page.map((r) => r.id)).toEqual(["c", "d"]);
    const third = pageActivity(rows, { numItems: 2, cursor: second.continueCursor });
    expect(third.page.map((r) => r.id)).toEqual(["e"]);
    expect(third.isDone).toBe(true);
    expect(pageActivity(rows, { numItems: 2, cursor: third.continueCursor })).toEqual({
      page: [],
      isDone: true,
      continueCursor: third.continueCursor,
    });
  });

  it("holds a page still when rows arrive before it", () => {
    const first = pageActivity(rows, { numItems: 2, cursor: null });
    const grown = [{ id: "z", date: "2026-12-01" }, ...rows].sort(compareActivityByDateDesc);
    // The next page starts after the same row
    expect(pageActivity(grown, { numItems: 2, cursor: first.continueCursor }).page.map((r) => r.id)).toEqual([
      "c",
      "d",
    ]);
    // A bound first page grows to take the new row
    const bound = pageActivity(grown, { numItems: 2, cursor: null, endCursor: first.continueCursor });
    expect(bound.page.map((r) => r.id)).toEqual(["z", "a", "b"]);
    expect(bound.continueCursor).toBe(first.continueCursor);
  });

  it("splits a merged list correctly where per-list caps would drop rows", () => {
    // Two members' rows interleaved: one page of 3 across both
    const merged = [
      { id: "m1:1", date: "2026-11-05" },
      { id: "m1:2", date: "2026-11-04" },
      { id: "m1:3", date: "2026-11-03" },
      { id: "m2:1", date: "2026-11-04T12:00:00Z" },
    ].sort(compareActivityByDateDesc);
    const page = pageActivity(merged, { numItems: 3, cursor: null });
    expect(page.page.map((r) => r.id)).toEqual(["m1:1", "m2:1", "m1:2"]);
    expect(pageActivity(merged, { numItems: 3, cursor: page.continueCursor }).page.map((r) => r.id)).toEqual([
      "m1:3",
    ]);
  });

  it("continues an empty page from where it started, losing no row", () => {
    const empty = pageActivity(rows, { numItems: 0, cursor: null });
    expect(empty).toMatchObject({ page: [], isDone: false });
    expect(pageActivity(rows, { numItems: 2, cursor: empty.continueCursor }).page.map((r) => r.id)).toEqual([
      "a",
      "b",
    ]);
    const first = pageActivity(rows, { numItems: 2, cursor: null });
    expect(pageActivity(rows, { numItems: 0, cursor: first.continueCursor }).continueCursor).toBe(
      first.continueCursor,
    );
  });

  it("starts over on an unreadable cursor", () => {
    expect(pageActivity(rows, { numItems: 1, cursor: "garbage" }).page.map((r) => r.id)).toEqual(["a"]);
  });
});
