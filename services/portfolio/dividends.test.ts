import { describe, expect, it } from "vitest";
import type { FxRates } from "../finance/currency";
import {
  forwardIncome,
  holdingDividends,
  trailingDividends,
  upcomingDividends,
} from "./dividends";

const RATES: FxRates = { USD: { eurPerUnit: 0.8, source: "market" } };

describe("trailingDividends", () => {
  const row = (type: string, date: string | null, amount: number | null) => ({
    type: type as "dividend",
    date,
    amount,
  });

  it("sums the dividends of the last 365 days, today included", () => {
    const result = trailingDividends(
      [
        row("dividend", "2026-12-08T10:00:00Z", 10),
        row("dividend", "2025-12-09", 5), // 364 days ago
        row("dividend", "2025-12-08", 100), // a year ago: out
        row("dividend", "2026-12-09", 100), // tomorrow: out
        row("buy", "2026-06-01", 1_000),
        row("dividend", null, 100),
      ],
      "2026-12-08",
      (r) => r.amount,
    );
    expect(result).toEqual({ total: 15, count: 2, notConverted: 0 });
  });

  it("counts a row without a converted amount apart", () => {
    expect(
      trailingDividends([row("dividend", "2026-11-01", null)], "2026-12-08", (r) => r.amount),
    ).toEqual({ total: 0, count: 0, notConverted: 1 });
  });
});

describe("holdingDividends", () => {
  it("converts units × rate and units × last dividend into EUR", () => {
    const d = holdingDividends(10, { dividendRate: 2.12, lastDividendValue: 0.53, currency: "USD" }, RATES);
    expect(d.annualBase).toBeCloseTo(16.96, 10);
    expect(d.nextBase).toBeCloseTo(4.24, 10);
  });

  it("expects 0 a year from a security that pays none", () => {
    expect(holdingDividends(10, { dividendRate: 0, currency: "EUR" }, RATES)).toEqual({ annualBase: 0 });
  });

  it("leaves out what has no rate, currency or units", () => {
    expect(holdingDividends(10, { dividendRate: 1, currency: "SEK" }, RATES)).toEqual({});
    expect(holdingDividends(10, { dividendRate: 1 }, RATES)).toEqual({});
    expect(holdingDividends(-5, { dividendRate: 1, currency: "EUR" }, RATES)).toEqual({});
    expect(holdingDividends(5, { currency: "EUR" }, RATES)).toEqual({});
  });
});

describe("forwardIncome", () => {
  it("sums the known rates and says how much value they cover", () => {
    const income = forwardIncome([
      { value: 1_000, annual: 30 },
      { value: 500, annual: 0 },
      { value: 500, annual: null },
      { value: 0, annual: 5 },
    ]);
    expect(income).toEqual({
      total: 30,
      yield: 0.02,
      coveredValue: 1_500,
      coverage: 0.75,
      unknownCount: 1,
    });
  });

  it("has no yield without coverage", () => {
    expect(forwardIncome([{ value: 100, annual: null }])).toMatchObject({ total: 0, yield: null, coverage: 0 });
    expect(forwardIncome([])).toMatchObject({ yield: null, coverage: null });
  });
});

describe("upcomingDividends", () => {
  const event = (id: string, ex?: string, pay?: string) => ({
    id,
    name: id,
    exDividendDate: ex,
    payDate: pay,
    amount: 1,
  });

  it("lists by ex-date, then by payment once the ex-date passed, soonest first", () => {
    const list = upcomingDividends(
      [
        event("later", "2027-02-01", "2027-02-15"),
        event("earned", "2026-12-01", "2026-12-15"),
        event("today", "2026-12-08"),
        event("done", "2026-11-01", "2026-11-15"),
        event("past-ex-only", "2026-11-01"),
        event("none"),
      ],
      "2026-12-08",
    );
    expect(list.map((d) => [d.id, d.date, d.daysUntil, d.earned])).toEqual([
      ["today", "2026-12-08", 0, false],
      ["earned", "2026-12-15", 7, true],
      ["later", "2027-02-01", 55, false],
    ]);
  });
});
