import { describe, expect, it } from "vitest";

import {
  ASSIGNMENT_RISK_DAYS,
  daysToExpiry,
  exchangeToday,
  expiryLadder,
  ladderRowMoneyness,
  optionMoneyness,
  optionUnderlyingSymbols,
  yahooUnderlyingSymbol,
  optionSide,
  parseOccSymbol,
  parseOptionContract,
  parseSnaptradeOptionName,
} from "./options";

const AAPL_CALL = {
  underlying: "AAPL",
  expiry: "2025-01-17",
  right: "call",
  strike: 150,
};

describe("parseOccSymbol", () => {
  it("reads the padded OCC symbol (SnapTrade's ticker)", () => {
    expect(parseOccSymbol("AAPL  250117C00150000")).toEqual(AAPL_CALL);
  });

  it("reads the compact OCC symbol", () => {
    expect(parseOccSymbol("AAPL250117C00150000")).toEqual(AAPL_CALL);
  });

  it("reads puts, fractional strikes, six-character and adjusted roots", () => {
    expect(parseOccSymbol("SPXW  261218P04512500")).toEqual({
      underlying: "SPXW",
      expiry: "2026-12-18",
      right: "put",
      strike: 4512.5,
    });
    expect(parseOccSymbol("GOOGL1261218C00100000")?.underlying).toBe("GOOGL1");
    expect(parseOccSymbol("BRK.B 270115C00400000")?.underlying).toBe("BRK.B");
  });

  it("ignores case, surrounding spaces and O:/- prefixes", () => {
    expect(parseOccSymbol("  aapl250117c00150000 ")).toEqual(AAPL_CALL);
    expect(parseOccSymbol("O:AAPL250117C00150000")).toEqual(AAPL_CALL);
    expect(parseOccSymbol("-AAPL250117C00150000")).toEqual(AAPL_CALL);
  });

  it("rejects non-OCC symbols and impossible dates", () => {
    expect(parseOccSymbol("AAPL")).toBeNull();
    expect(parseOccSymbol("MINI")).toBeNull();
    expect(parseOccSymbol("AAPL251317C00150000")).toBeNull();
    expect(parseOccSymbol("AAPL250230C00150000")).toBeNull();
    expect(parseOccSymbol("AAPL250117X00150000")).toBeNull();
    expect(parseOccSymbol("TOOLONGX250117C00150000")).toBeNull();
  });
});

describe("parseSnaptradeOptionName", () => {
  it("reads the name SnapTrade option positions are stored with", () => {
    expect(parseSnaptradeOptionName("AAPL 2025-01-17 150 CALL")).toEqual(
      AAPL_CALL,
    );
    expect(parseSnaptradeOptionName("SPY 2026-03-20T00:00:00Z 412.5 PUT")).toEqual({
      underlying: "SPY",
      expiry: "2026-03-20",
      right: "put",
      strike: 412.5,
    });
  });

  it("rejects names that are missing a part", () => {
    expect(parseSnaptradeOptionName("SPY")).toBeNull();
    expect(parseSnaptradeOptionName("SPY 2026-03-20 CALL")).toBeNull();
    expect(parseSnaptradeOptionName("SPY 2026-02-30 400 CALL")).toBeNull();
  });
});

describe("parseOptionContract", () => {
  it("prefers the symbol and falls back to the name", () => {
    expect(
      parseOptionContract("AAPL250117C00150000", "SPY 2026-03-20 400 PUT"),
    ).toEqual(AAPL_CALL);
    expect(parseOptionContract("MINI", "AAPL 2025-01-17 150 CALL")).toEqual(
      AAPL_CALL,
    );
    expect(parseOptionContract("MINI")).toBeNull();
  });
});

describe("daysToExpiry and optionSide", () => {
  it("counts calendar days, negative once expired", () => {
    expect(daysToExpiry("2025-01-17", "2025-01-03")).toBe(14);
    expect(daysToExpiry("2025-01-17", "2025-01-17")).toBe(0);
    expect(daysToExpiry("2025-01-17", "2025-01-20")).toBe(-3);
    expect(daysToExpiry("2025-01-17", "bad")).toBeNull();
  });

  it("reads short from a negative quantity", () => {
    expect(optionSide(-2)).toBe("short");
    expect(optionSide(3)).toBe("long");
    expect(optionSide(0)).toBe("long");
  });
});

describe("expiryLadder", () => {
  const pos = (id: string, symbol: string, quantity: number, value: number, name?: string) => ({
    id,
    symbol,
    quantity,
    value,
    name,
  });

  it("groups by expiry soonest first, unknown last, never dropping one", () => {
    const ladder = expiryLadder(
      [
        pos("late", "AAPL  250620C00150000", 1, 500),
        pos("unknown", "MINI", -1, -30),
        pos("soon-put", "AAPL  250117P00140000", -2, -80),
        pos("soon-call", "AAPL  250117C00150000", 2, 300),
        pos("soon-msft", "MSFT  250117C00400000", 1, 120),
        pos("expired", "TSLA  241220C00300000", 1, 0),
      ],
      "2025-01-06",
    );

    expect(ladder.map((g) => [g.expiry, g.daysToExpiry, g.status])).toEqual([
      ["2024-12-20", -17, "expired"],
      ["2025-01-17", 11, "soon"],
      ["2025-06-20", 165, "later"],
      [null, null, "unknown"],
    ]);
    // Within an expiry: underlying, then strike
    expect(ladder[1].rows.map((r) => r.position.id)).toEqual([
      "soon-put",
      "soon-call",
      "soon-msft",
    ]);
    expect(ladder[1].rows[0].side).toBe("short");
    expect(ladder[1].value).toBe(340);
    expect(ladder[3].rows[0].contract).toBeNull();
    expect(ladder.flatMap((g) => g.rows)).toHaveLength(6);
  });

  it("highlights up to and including the soon threshold", () => {
    const ladder = expiryLadder(
      [pos("a", "AAPL250117C00150000", 1, 1)],
      "2025-01-03",
    );
    expect(ladder[0].status).toBe("soon");
    expect(
      expiryLadder([pos("a", "AAPL250117C00150000", 1, 1)], "2025-01-02")[0]
        .status,
    ).toBe("later");
  });

  it("is empty for no positions", () => {
    expect(expiryLadder([], "2025-01-01")).toEqual([]);
  });
});

describe("yahooUnderlyingSymbol", () => {
  it("maps index roots, dotted class shares and plain tickers", () => {
    expect(yahooUnderlyingSymbol("AAPL")).toBe("AAPL");
    expect(yahooUnderlyingSymbol("spxw")).toBe("^SPX");
    expect(yahooUnderlyingSymbol("NDX")).toBe("^NDX");
    expect(yahooUnderlyingSymbol("XSP")).toBe("^XSP");
    expect(yahooUnderlyingSymbol("XEO")).toBe("^OEX");
    expect(yahooUnderlyingSymbol("DJX")).toBe("^DJX");
    expect(yahooUnderlyingSymbol("BRK.B")).toBe("BRK-B");
  });

  it("refuses adjusted roots, whose deliverable is not the plain share", () => {
    expect(yahooUnderlyingSymbol("GOOGL1")).toBeNull();
    expect(yahooUnderlyingSymbol(" ")).toBeNull();
  });
});

describe("optionUnderlyingSymbols", () => {
  it("lists each readable underlying once, sorted", () => {
    expect(
      optionUnderlyingSymbols([
        { symbol: "MSFT  250117C00400000" },
        { symbol: "AAPL  250117C00150000" },
        { symbol: "AAPL250620P00140000" },
        { symbol: "X", name: "SPXW 2026-12-18 4500 PUT" },
        { symbol: "MINI" },
        { symbol: "GOOGL1261218C00100000" },
      ]),
    ).toEqual(["AAPL", "MSFT", "^SPX"]);
  });
});

describe("optionMoneyness", () => {
  const call = { underlying: "AAPL", expiry: "2025-01-17", right: "call", strike: 150 } as const;
  const put = { ...call, right: "put" } as const;
  const quote = (price: number) => ({ price, currency: "USD" });

  it("reads a call in the money with its intrinsic value and distance", () => {
    const m = optionMoneyness(call, 2, quote(165), 30)!;
    expect(m.moneyness).toBe("itm");
    expect(m.intrinsicPerShare).toBe(15);
    expect(m.intrinsicValue).toBe(3000);
    expect(m.distance).toBeCloseTo(0.1, 10);
    expect(m.assignmentRisk).toBe(false);
  });

  it("reads a put the other way round", () => {
    expect(optionMoneyness(put, 1, quote(165), 30)!).toMatchObject({
      moneyness: "otm",
      intrinsicPerShare: 0,
      intrinsicValue: 0,
    });
    expect(optionMoneyness(put, 1, quote(120), 30)!).toMatchObject({
      moneyness: "itm",
      intrinsicPerShare: 30,
    });
  });

  it("is at the money within 1% of the strike either side", () => {
    expect(optionMoneyness(call, 1, quote(151.4), 30)!.moneyness).toBe("atm");
    expect(optionMoneyness(put, 1, quote(148.6), 30)!.moneyness).toBe("atm");
    expect(optionMoneyness(call, 1, quote(152), 30)!.moneyness).toBe("itm");
  });

  it("signs a short's intrinsic value negative", () => {
    expect(optionMoneyness(call, -3, quote(160), 30)!.intrinsicValue).toBe(-3000);
  });

  it("flags a short in the money near expiry, and nothing else", () => {
    const risk = (q: number, price: number, days: number | null) =>
      optionMoneyness(call, q, quote(price), days)!.assignmentRisk;
    expect(risk(-1, 160, ASSIGNMENT_RISK_DAYS)).toBe(true);
    expect(risk(-1, 160, 0)).toBe(true);
    expect(risk(-1, 160, ASSIGNMENT_RISK_DAYS + 1)).toBe(false);
    expect(risk(-1, 160, -1)).toBe(false); // expired
    expect(risk(-1, 160, null)).toBe(false);
    expect(risk(1, 160, 2)).toBe(false); // long: the holder decides
    expect(risk(-1, 140, 2)).toBe(false); // out of the money
    // At the money but with intrinsic value: exercised at expiry all the same
    expect(risk(-1, 150.5, 2)).toBe(true);
    expect(risk(-1, 149.5, 2)).toBe(false); // at the money, no intrinsic value
    expect(risk(-1, 150, 2)).toBe(false); // exactly at the strike
  });

  it("is null without a usable quote or strike", () => {
    expect(optionMoneyness(call, 1, undefined, 3)).toBeNull();
    expect(optionMoneyness(call, 1, quote(0), 3)).toBeNull();
    expect(optionMoneyness({ ...call, strike: 0 }, 1, quote(10), 3)).toBeNull();
  });
});

describe("ladderRowMoneyness", () => {
  const quotes = new Map([
    ["AAPL", { price: 165, currency: "USD" }],
    ["^SPX", { price: 4400, currency: "USD" }],
  ]);
  const row = (symbol: string, quantity: number, currency?: string) => {
    const [group] = expiryLadder(
      [{ id: "a", symbol, quantity, value: 1, ...(currency ? { currency } : {}) }],
      "2025-01-14",
    );
    return { row: group.rows[0], days: group.daysToExpiry };
  };

  it("finds the quote of the row's underlying", () => {
    const { row: r, days } = row("AAPL  250117C00150000", -1, "USD");
    expect(ladderRowMoneyness(r, days, quotes)).toMatchObject({
      moneyness: "itm",
      assignmentRisk: true,
    });
    const spx = row("SPXW  250117P04500000", 1, "USD");
    expect(ladderRowMoneyness(spx.row, spx.days, quotes)?.moneyness).toBe("itm");
  });

  it("is null for an unknown contract, a missing quote or another currency", () => {
    expect(ladderRowMoneyness(row("MINI", 1).row, null, quotes)).toBeNull();
    expect(ladderRowMoneyness(row("MSFT  250117C00400000", 1).row, 3, quotes)).toBeNull();
    expect(ladderRowMoneyness(row("AAPL  250117C00150000", 1, "EUR").row, 3, quotes)).toBeNull();
  });
});

describe("exchangeToday", () => {
  it("is the New York date, not the UTC or viewer's one", () => {
    // 03:00 UTC is still the previous evening in New York
    expect(exchangeToday(Date.parse("2026-12-08T03:00:00Z"))).toBe("2026-12-07");
    expect(exchangeToday(Date.parse("2026-12-08T12:00:00Z"))).toBe("2026-12-08");
    // Daylight saving time: UTC-4 in July
    expect(exchangeToday(Date.parse("2026-07-01T03:59:00Z"))).toBe("2026-06-30");
    expect(exchangeToday(Date.parse("2026-07-01T04:00:00Z"))).toBe("2026-07-01");
  });

  it("takes another time zone", () => {
    expect(exchangeToday(Date.parse("2026-12-08T23:30:00Z"), "Europe/Berlin")).toBe(
      "2026-12-09",
    );
  });
});
