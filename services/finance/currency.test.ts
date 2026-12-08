import { describe, it, expect, vi } from "vitest";

import {
  FALLBACK_FX_RATES,
  MIRRORED_CURRENCIES,
  bankAccountBaseFields,
  bankAccountWithBaseFields,
  brokerAccountBaseFields,
  brokerAccountWithBaseFields,
  convertBetween,
  dayWindows,
  fxRatesFromDaily,
  inMajorUnits,
  mergeFxDailyRates,
  needsRestamp,
  parseEcbCsv,
  positionWithBaseFields,
  normalizeCurrency,
  parseFxDailyRates,
  positionBaseFields,
  toBase,
  withMarketRate,
} from "./currency";

// EUR/USD 1.17 → 1 USD = 0.8547 EUR; EUR/CHF 0.94 → 1 CHF = 1.0638 EUR
const rates = fxRatesFromDaily([
  { date: "2026-11-09", currency: "USD", unitsPerEur: 1.16 },
  { date: "2026-11-10", currency: "USD", unitsPerEur: 1.17 },
  { date: "2026-11-10", currency: "CHF", unitsPerEur: 0.94 },
]);

describe("normalizeCurrency", () => {
  it("maps minor-unit quotes to their major currency", () => {
    expect(normalizeCurrency("GBX")).toEqual({ code: "GBP", divisor: 100 });
    expect(normalizeCurrency("GBp")).toEqual({ code: "GBP", divisor: 100 });
    expect(normalizeCurrency("ZAc")).toEqual({ code: "ZAR", divisor: 100 });
    expect(normalizeCurrency("ILA")).toEqual({ code: "ILS", divisor: 100 });
  });

  it("keeps GBP as pounds and upper-cases ISO codes", () => {
    expect(normalizeCurrency("GBP")).toEqual({ code: "GBP", divisor: 1 });
    expect(normalizeCurrency(" usd ")).toEqual({ code: "USD", divisor: 1 });
  });

  it("rejects missing, malformed and no-currency codes", () => {
    expect(normalizeCurrency(undefined)).toBeNull();
    expect(normalizeCurrency("")).toBeNull();
    expect(normalizeCurrency("XXX")).toBeNull();
    expect(normalizeCurrency("US$")).toBeNull();
    expect(normalizeCurrency("USDT")).toBeNull();
  });
});

describe("fxRatesFromDaily", () => {
  it("uses the latest row per currency as a market rate", () => {
    expect(rates.USD).toEqual({
      eurPerUnit: 1 / 1.17,
      date: "2026-11-10",
      source: "market",
    });
    expect(rates.CHF.source).toBe("market");
  });

  it("keeps the fallback table for currencies the rows do not cover", () => {
    expect(rates.GBP).toEqual({ eurPerUnit: 1.19, source: "fallback" });
    expect(fxRatesFromDaily([])).toEqual(FALLBACK_FX_RATES);
  });

  it("flags a latest row older than FX_MAX_AGE_DAYS as stale", () => {
    const now = Date.parse("2026-11-20T12:00:00Z");
    const r = fxRatesFromDaily(
      [
        { date: "2026-11-10", currency: "USD", unitsPerEur: 1.17 },
        { date: "2026-11-19", currency: "CHF", unitsPerEur: 0.94 },
      ],
      now,
    );
    expect(r.USD).toEqual({
      eurPerUnit: 1 / 1.17,
      date: "2026-11-10",
      source: "stale",
    });
    expect(r.CHF.source).toBe("market");
    // Exactly at the limit is still market
    const edge = fxRatesFromDaily(
      [{ date: "2026-11-13", currency: "USD", unitsPerEur: 1.17 }],
      now,
    );
    expect(edge.USD.source).toBe("market");
  });

  it("ignores rows with a non-positive rate", () => {
    const r = fxRatesFromDaily([
      { date: "2026-11-11", currency: "USD", unitsPerEur: 0 },
    ]);
    expect(r.USD.source).toBe("fallback");
  });
});

describe("toBase", () => {
  it("converts with the market rate and reports its date", () => {
    const c = toBase(1_000, "USD", rates);
    expect(c).toMatchObject({
      ok: true,
      rateDate: "2026-11-10",
      source: "market",
    });
    expect(c.ok && c.value).toBeCloseTo(854.70, 2);
  });

  it("is the identity for EUR", () => {
    expect(toBase(5, "eur", rates)).toEqual({
      ok: true,
      value: 5,
      rate: 1,
      source: "identity",
    });
  });

  it("divides minor units by 100 (1,000 GBX = £10)", () => {
    const c = toBase(1_000, "GBX", rates);
    expect(c.ok && c.value).toBeCloseTo(11.9, 10);
    expect(c).toMatchObject({ source: "fallback" });
    expect(toBase(250, "GBp", { GBP: { eurPerUnit: 1.2, source: "market" } }))
      .toMatchObject({ ok: true, value: 3 });
  });

  it("flags a currency with no rate instead of converting at 1.0", () => {
    expect(toBase(100, "VND", rates)).toEqual({
      ok: false,
      reason: "unknown_currency",
    });
  });

  it("flags a missing currency", () => {
    expect(toBase(100, undefined, rates)).toEqual({
      ok: false,
      reason: "missing_currency",
    });
    expect(toBase(100, "XXX", rates)).toEqual({
      ok: false,
      reason: "missing_currency",
    });
  });

  it("prefers a market rate added with withMarketRate", () => {
    const live = withMarketRate(FALLBACK_FX_RATES, "usd", 0.9, "2026-11-11");
    expect(toBase(100, "USD", live)).toMatchObject({
      ok: true,
      value: 90,
      source: "market",
      rateDate: "2026-11-11",
    });
    expect(withMarketRate(live, "EUR", 2)).toBe(live);
  });
});

describe("parseFxDailyRates", () => {
  it("keeps well-formed rows and accepts numeric strings", () => {
    expect(
      parseFxDailyRates({
        base: "EUR",
        rates: [
          { date: "2026-11-10", currency: "USD", unitsPerEur: "1.1700" },
          { date: "2026-11-10", currency: "CHF", unitsPerEur: 0.94 },
          { date: "2026-11-10", currency: "EUR", unitsPerEur: 1 },
          { date: "10/11/2026", currency: "USD", unitsPerEur: 1.1 },
          { date: "2026-11-10", currency: "usd", unitsPerEur: 1.1 },
          { date: "2026-11-10", currency: "USD", unitsPerEur: -1 },
          null,
        ],
      }),
    ).toEqual([
      { date: "2026-11-10", currency: "USD", unitsPerEur: 1.17 },
      { date: "2026-11-10", currency: "CHF", unitsPerEur: 0.94 },
    ]);
  });

  it("returns nothing for an unexpected payload", () => {
    expect(parseFxDailyRates(null)).toEqual([]);
    expect(parseFxDailyRates({ error: "x" })).toEqual([]);
    expect(parseFxDailyRates([{ date: "2026-11-10" }])).toEqual([]);
  });
});

describe("positionBaseFields", () => {
  it("converts value and cost with one rate and derives P/L in EUR", () => {
    // $11,000 position bought for $10,000 at 1.17 USD/EUR
    const f = positionBaseFields(
      { marketValue: 11_000, totalCostBasis: 10_000, currency: "USD" },
      rates,
    );
    expect(f.valueInBaseCurrency).toBeCloseTo(11_000 / 1.17, 9);
    expect(f.costBasisInBaseCurrency).toBeCloseTo(10_000 / 1.17, 9);
    expect(f.unrealizedPLInBaseCurrency).toBeCloseTo(1_000 / 1.17, 9);
    expect(f).toMatchObject({
      exchangeRateDate: "2026-11-10",
      exchangeRateSource: "market",
      baseCurrency: "EUR",
    });
  });

  it("leaves the cost and P/L undefined without a cost basis", () => {
    const f = positionBaseFields({ marketValue: 50, currency: "EUR" }, rates);
    expect(f).toMatchObject({
      valueInBaseCurrency: 50,
      costBasisInBaseCurrency: undefined,
      unrealizedPLInBaseCurrency: undefined,
      exchangeRateUsed: 1,
      exchangeRateSource: "identity",
    });
  });

  it("clears every value for an unknown currency", () => {
    const f = positionBaseFields(
      { marketValue: 1_000, totalCostBasis: 900, currency: "VND" },
      rates,
    );
    expect(f).toEqual({
      valueInBaseCurrency: undefined,
      costBasisInBaseCurrency: undefined,
      unrealizedPLInBaseCurrency: undefined,
      exchangeRateUsed: undefined,
      exchangeRateSource: "unknown",
      baseCurrency: "EUR",
    });
  });

  it("values a GBX-quoted position in pounds", () => {
    const f = positionBaseFields(
      { marketValue: 1_000, currency: "GBX" },
      rates,
    );
    expect(f.valueInBaseCurrency).toBeCloseTo(11.9, 10);
  });
});

describe("account base fields", () => {
  it("converts a bank balance", () => {
    const f = bankAccountBaseFields(
      { currentBalance: 940, currency: "CHF" },
      rates,
    );
    expect(f.valueInBaseCurrency).toBeCloseTo(1_000, 9);
    expect(f.exchangeRateSource).toBe("market");
  });

  it("flags a bank account without a currency", () => {
    const f = bankAccountBaseFields(
      { currentBalance: 100, currency: "XXX" },
      rates,
    );
    expect(f.valueInBaseCurrency).toBeUndefined();
    expect(f.exchangeRateSource).toBe("unknown");
  });

  it("converts broker balance and cash with the account's rate", () => {
    const f = brokerAccountBaseFields(
      { balance: 11_700, cash: 1_170, currency: "USD" },
      rates,
    );
    expect(f.balanceInBaseCurrency).toBeCloseTo(10_000, 9);
    expect(f.cashValueInBaseCurrency).toBeCloseTo(1_000, 9);
    expect(f.cashExchangeRateUsed).toBeCloseTo(1 / 1.17, 12);
    expect(f.exchangeRateSource).toBe("market");
  });
});

describe("ECB source", () => {
  const csv = [
    "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,TITLE_COMPL",
    'EXR.D.GBP.EUR.SP00.A,D,GBP,EUR,SP00,A,2026-11-10,0.8712,A,"ECB reference exchange rate, UK pound sterling/Euro, 2.15 pm (C.E.T.)"',
    'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-11-10,1.1700,A,"rate, ""quoted"""',
    "EXR.D.JPY.EUR.SP00.A,D,JPY,EUR,SP00,A,2026-11-10,NaN,A,x",
    "EXR.D.USD.GBP.SP00.A,D,USD,GBP,SP00,A,2026-11-10,1.34,A,x",
    "",
  ].join("\r\n");

  it("parses EUR-denominated reference rates by header name", () => {
    expect(parseEcbCsv(csv)).toEqual([
      { date: "2026-11-10", currency: "GBP", unitsPerEur: 0.8712 },
      { date: "2026-11-10", currency: "USD", unitsPerEur: 1.17 },
    ]);
  });

  it("returns [] for an unexpected payload", () => {
    expect(parseEcbCsv("")).toEqual([]);
    expect(parseEcbCsv("<html>error</html>")).toEqual([]);
  });

  it("values GBP at the ECB market rate instead of the fallback", () => {
    const r = fxRatesFromDaily(parseEcbCsv(csv));
    expect(r.GBP).toEqual({
      eurPerUnit: 1 / 0.8712,
      date: "2026-11-10",
      source: "market",
    });
  });

  it("keeps the primary row for a (day, currency) both sources have", () => {
    const merged = mergeFxDailyRates(
      [{ date: "2026-11-10", currency: "USD", unitsPerEur: 1.18 }],
      parseEcbCsv(csv),
    );
    expect(merged).toEqual([
      { date: "2026-11-10", currency: "USD", unitsPerEur: 1.18 },
      { date: "2026-11-10", currency: "GBP", unitsPerEur: 0.8712 },
    ]);
  });

  it("reads every ECB and fallback currency from the mirror", () => {
    expect(MIRRORED_CURRENCIES).toEqual(
      expect.arrayContaining(["GBP", "USD", "CHF", "RON", "RUB", "AED"]),
    );
    expect(new Set(MIRRORED_CURRENCIES).size).toBe(MIRRORED_CURRENCIES.length);
  });
});

describe("dayWindows", () => {
  it("splits a backfill from 2015 into contiguous windows of at most 365 days", () => {
    const windows = dayWindows("2015-01-01", "2026-11-11", 365);
    expect(windows[0].from).toBe("2015-01-01");
    expect(windows.at(-1)!.to).toBe("2026-11-11");
    for (const [i, w] of windows.entries()) {
      const days = (Date.parse(w.to) - Date.parse(w.from)) / 86_400_000 + 1;
      expect(days).toBeLessThanOrEqual(365);
      if (i > 0) {
        expect(Date.parse(w.from) - Date.parse(windows[i - 1].to)).toBe(
          86_400_000,
        );
      }
    }
  });

  it("returns one window for a short range and none for an inverted one", () => {
    expect(dayWindows("2026-11-01", "2026-11-11", 365)).toEqual([
      { from: "2026-11-01", to: "2026-11-11" },
    ]);
    expect(dayWindows("2026-11-12", "2026-11-11", 365)).toEqual([]);
  });
});

describe("read-time stamping of rows stored before stamping", () => {
  it("stamps an unstamped position, bank and broker account", () => {
    const position = positionWithBaseFields(
      { marketValue: 1_170, totalCostBasis: 1_053, currency: "USD" },
      rates,
    );
    expect(position.valueInBaseCurrency).toBeCloseTo(1_000, 9);
    expect(position.costBasisInBaseCurrency).toBeCloseTo(900, 9);
    expect(position.exchangeRateSource).toBe("market");

    const bank = bankAccountWithBaseFields(
      { currentBalance: 940, currency: "CHF", exchangeRateTimestamp: 1 },
      rates,
    );
    expect(bank.valueInBaseCurrency).toBeCloseTo(1_000, 9);
    expect(bank.exchangeRateTimestamp).toBeUndefined();

    const broker = brokerAccountWithBaseFields(
      { cash: 1_170, currency: "CHF", balanceCurrency: "USD" },
      rates,
    );
    expect(broker.cashValueInBaseCurrency).toBeCloseTo(1_000, 9);
  });

  it("returns a stamped row as stored, an unknown one included", () => {
    const stamped = {
      marketValue: 1_170,
      currency: "USD",
      valueInBaseCurrency: 990,
      exchangeRateSource: "market" as const,
    };
    expect(positionWithBaseFields(stamped, rates)).toBe(stamped);
    const unknown = {
      currentBalance: 100,
      currency: "VND",
      exchangeRateSource: "unknown" as const,
    };
    expect(bankAccountWithBaseFields(unknown, rates)).toBe(unknown);
  });
});

describe("brokerAccountBaseFields options", () => {
  it("leaves a mixed-currency balance without a base value", () => {
    const f = brokerAccountBaseFields(
      { balance: 5_000, cash: 1_170, currency: "USD" },
      rates,
      { balanceIsMixed: true },
    );
    expect(f.balanceInBaseCurrency).toBeUndefined();
    expect(f.cashValueInBaseCurrency).toBeCloseTo(1_000, 9);
  });

  it("keeps the stored mixed flag when re-stamping a stored account", () => {
    const stored = {
      balance: 5_000,
      cash: 1_170,
      currency: "USD",
      balanceIsMixed: true,
    };
    // The backfill and read-time stamping pass no option
    expect(brokerAccountBaseFields(stored, rates).balanceInBaseCurrency).toBeUndefined();
    expect(
      brokerAccountWithBaseFields(stored, rates).balanceInBaseCurrency,
    ).toBeUndefined();
    // A sync deciding anew overrides it
    expect(
      brokerAccountBaseFields(stored, rates, { balanceIsMixed: false })
        .balanceInBaseCurrency,
    ).toBeCloseTo(5_000 / 1.17, 6);
  });
});

describe("convertBetween", () => {
  const unitsPerEur = { USD: 1.17, CHF: 0.94, GBP: 0.88 };

  it("is the identity within one currency, with or without rates", () => {
    expect(convertBetween(100, "EUR", "eur", {})).toBe(100);
    expect(convertBetween(100, "SEK", "SEK", {})).toBe(100);
  });

  it("converts from and to EUR", () => {
    expect(convertBetween(100, "EUR", "USD", unitsPerEur)).toBeCloseTo(117);
    expect(convertBetween(117, "USD", "EUR", unitsPerEur)).toBeCloseTo(100);
  });

  it("crosses USD to CHF through EUR", () => {
    expect(convertBetween(117, "USD", "CHF", unitsPerEur)).toBeCloseTo(94);
    expect(convertBetween(94, "chf", "usd", unitsPerEur)).toBeCloseTo(117);
  });

  it("is null when a rate is missing or invalid", () => {
    expect(convertBetween(100, "EUR", "JPY", unitsPerEur)).toBeNull();
    expect(convertBetween(100, "JPY", "EUR", unitsPerEur)).toBeNull();
    expect(convertBetween(100, "EUR", "USD", { USD: 0 })).toBeNull();
    expect(convertBetween(100, "EUR", "USD", { USD: Number.NaN })).toBeNull();
  });

  it("is null for missing or malformed codes", () => {
    expect(convertBetween(100, "", "EUR", unitsPerEur)).toBeNull();
    expect(convertBetween(100, "EUR", "XXX", unitsPerEur)).toBeNull();
    expect(convertBetween(100, "euro", "USD", unitsPerEur)).toBeNull();
  });

  it("reads GBX pence as 1/100 GBP", () => {
    expect(convertBetween(8_800, "GBX", "EUR", unitsPerEur)).toBeCloseTo(100);
    expect(convertBetween(8_800, "GBp", "GBP", unitsPerEur)).toBeCloseTo(88);
    expect(convertBetween(1, "GBP", "GBX", unitsPerEur)).toBeCloseTo(100);
  });
});

describe("the January 2025 fallback table (ENG-380)", () => {
  it("fills only the currencies a caller read the mirror for", () => {
    const r = fxRatesFromDaily(
      [{ date: "2026-11-10", currency: "USD", unitsPerEur: 1.17 }],
      undefined,
      ["USD", "GBP"],
    );
    expect(Object.keys(r).sort()).toEqual(["GBP", "USD"]);
    expect(r.USD.source).toBe("market");
    expect(r.GBP.source).toBe("fallback");
    // CHF was not read: no rate rather than the 2025 table
    expect(toBase(100, "CHF", r)).toEqual({ ok: false, reason: "unknown_currency" });
  });

  it("logs a conversion at the fallback table once per currency", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const only = { NOK: { eurPerUnit: 0.084, source: "fallback" as const } };
      toBase(10, "NOK", only);
      toBase(20, "NOK", only);
      toBase(10, "USD", rates);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("NOK");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("read-time re-stamping of a degraded stamp (ENG-380)", () => {
  // Synced while the mirror had no USD row: value and cost at 0.92 EUR/USD
  const fallbackStamped = {
    marketValue: 1_170,
    totalCostBasis: 1_053,
    currency: "USD",
    ...positionBaseFields(
      { marketValue: 1_170, totalCostBasis: 1_053, currency: "USD" },
      { USD: { eurPerUnit: 0.92, source: "fallback" } },
    ),
  };

  it("re-stamps a fallback-stamped position at the newest stored rate", () => {
    expect(fallbackStamped.valueInBaseCurrency).toBeCloseTo(1_076.4, 9);
    const p = positionWithBaseFields(fallbackStamped, rates);
    // Value, cost and P/L at the one mirrored rate
    expect(p.valueInBaseCurrency).toBeCloseTo(1_000, 9);
    expect(p.costBasisInBaseCurrency).toBeCloseTo(900, 9);
    expect(p.unrealizedPLInBaseCurrency).toBeCloseTo(100, 9);
    expect(p).toMatchObject({ exchangeRateSource: "market", exchangeRateDate: "2026-11-10" });
  });

  it("re-stamps a stale stamp only for a newer mirrored day", () => {
    const stale = {
      ...fallbackStamped,
      exchangeRateSource: "stale" as const,
      exchangeRateDate: "2026-10-01",
    };
    expect(needsRestamp(stale, "USD", rates)).toBe(true);
    expect(positionWithBaseFields(stale, rates).valueInBaseCurrency).toBeCloseTo(1_000, 9);
    const sameDay = { ...stale, exchangeRateDate: "2026-11-10" };
    expect(positionWithBaseFields(sameDay, rates)).toBe(sameDay);
  });

  it("keeps a degraded stamp while the mirror has nothing better", () => {
    expect(needsRestamp(fallbackStamped, "USD", FALLBACK_FX_RATES)).toBe(false);
    expect(needsRestamp(fallbackStamped, "USD", {})).toBe(false);
    // A market stamp is final until the next sync
    expect(needsRestamp({ exchangeRateSource: "market" }, "USD", rates)).toBe(false);
  });

  it("values an unknown-stamped account once a rate exists", () => {
    const unknown = {
      currentBalance: 940,
      currency: "CHF",
      exchangeRateSource: "unknown" as const,
    };
    expect(bankAccountWithBaseFields(unknown, rates).valueInBaseCurrency).toBeCloseTo(1_000, 9);
    const broker = brokerAccountWithBaseFields(
      { cash: 1_170, currency: "CHF", balanceCurrency: "USD", exchangeRateSource: "fallback" as const },
      rates,
    );
    expect(broker.cashValueInBaseCurrency).toBeCloseTo(1_000, 9);
  });
});

describe("inMajorUnits", () => {
  it("shows pence in pounds and keeps other codes", () => {
    expect(inMajorUnits(1_250, "GBp")).toEqual({ amount: 12.5, currency: "GBP" });
    expect(inMajorUnits(10, "usd")).toEqual({ amount: 10, currency: "USD" });
    expect(inMajorUnits(10, "XXX")).toEqual({ amount: 10, currency: "XXX" });
  });
});
