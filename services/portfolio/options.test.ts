import { describe, expect, it } from "vitest";

import {
  daysToExpiry,
  exchangeToday,
  expiryLadder,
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
