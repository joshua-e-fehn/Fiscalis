import { describe, expect, it } from "vitest";

import { validateManualAsset } from "./manualAssets";

import {
  capitalAccountInBase,
  capitalAccountMetrics,
  convertCapitalAccountInput,
  isValuationStale,
  netContributedCapital,
  jCurveSeries,
  normalizeCapitalFlow,
  pooledCapitalAccountMetrics,
  capitalAccountAtDatedRates,
  pooledPublicMarketEquivalent,
  publicMarketEquivalent,
  scaleCapitalAccountInput,
  sortCapitalFlows,
  supportsCapitalAccount,
  validateCapitalFlow,
  xirr,
  type CapitalAccountInput,
} from "./privateEquity";

const NOW = Date.parse("2026-11-15T12:00:00Z");
const TODAY = "2026-11-15";

/** A fund: 1 000 committed, 600 called, 200 distributed, NAV 700. */
const FUND: CapitalAccountInput = {
  commitment: 1_000,
  valuations: [
    { date: "2024-12-31", value: 380 },
    { date: "2026-09-30", value: 700 },
  ],
  flows: [
    { date: "2024-01-15", type: "call", amount: 400 },
    { date: "2025-03-01", type: "call", amount: 200 },
    { date: "2026-06-30", type: "distribution", amount: 200 },
  ],
};

describe("supportsCapitalAccount", () => {
  it("is private equity only", () => {
    expect(supportsCapitalAccount("equities", "private")).toBe(true);
    expect(supportsCapitalAccount("equities", "stocks")).toBe(false);
    expect(supportsCapitalAccount("real-estate", "residential")).toBe(false);
    expect(supportsCapitalAccount("hasOwnProperty", "private")).toBe(false);
  });
});

describe("validateCapitalFlow", () => {
  const flow = { date: "2026-01-10", type: "call" as const, amount: 100 };

  it("accepts a dated positive call or distribution", () => {
    expect(validateCapitalFlow(flow, NOW)).toBeNull();
    expect(validateCapitalFlow({ ...flow, type: "distribution", currency: "usd" }, NOW)).toBeNull();
  });

  it("rejects a bad date, a future date, a bad type, amount or currency", () => {
    expect(validateCapitalFlow({ ...flow, date: "2026-02-30" }, NOW)).toBe("capitalFlowInvalidDate");
    expect(validateCapitalFlow({ ...flow, date: "2026-11-20" }, NOW)).toBe("capitalFlowDateInFuture");
    expect(
      validateCapitalFlow({ ...flow, type: "fee" as unknown as "call" }, NOW),
    ).toBe("capitalFlowTypeInvalid");
    expect(validateCapitalFlow({ ...flow, amount: 0 }, NOW)).toBe("capitalFlowAmountInvalid");
    expect(validateCapitalFlow({ ...flow, amount: -5 }, NOW)).toBe("capitalFlowAmountInvalid");
    expect(validateCapitalFlow({ ...flow, amount: Number.NaN }, NOW)).toBe("capitalFlowAmountInvalid");
    expect(validateCapitalFlow({ ...flow, currency: "XYZ" }, NOW)).toBe("capitalFlowCurrencyInvalid");
  });
});

describe("commitment (validateManualAsset)", () => {
  const fund = {
    category: "equities",
    subcategory: "private",
    name: "Fund I",
    currency: "EUR",
    valuations: [{ date: "2026-01-10", value: 1_000 }],
  };

  it("takes a commitment of 0 or more", () => {
    expect(validateManualAsset({ ...fund, commitment: 0 }, NOW)).toBeNull();
    expect(validateManualAsset({ ...fund, commitment: 5_000 }, NOW)).toBeNull();
    expect(validateManualAsset({ ...fund, commitment: -1 }, NOW)).toBe(
      "manualAssetCommitmentInvalid",
    );
    expect(validateManualAsset({ ...fund, commitment: Number.NaN }, NOW)).toBe(
      "manualAssetCommitmentInvalid",
    );
  });
});

describe("normalizeCapitalFlow / sortCapitalFlows", () => {
  it("stores the currency upper case, and drops it when it is the asset's", () => {
    expect(normalizeCapitalFlow({ date: "2026-01-01", type: "call", amount: 5, currency: "usd" }, "EUR"))
      .toEqual({ date: "2026-01-01", type: "call", amount: 5, currency: "USD" });
    expect(normalizeCapitalFlow({ date: "2026-01-01", type: "call", amount: 5, currency: "eur" }, "EUR"))
      .toEqual({ date: "2026-01-01", type: "call", amount: 5 });
  });

  it("sorts by date and keeps same-day flows in their order", () => {
    const flows = [
      { date: "2026-02-01", id: 1 },
      { date: "2026-01-01", id: 2 },
      { date: "2026-02-01", id: 3 },
    ];
    expect(sortCapitalFlows(flows).map((f) => f.id)).toEqual([2, 1, 3]);
  });
});

describe("xirr", () => {
  it("is null when every flow falls on one day: no time, no annual rate (ENG-404)", () => {
    expect(
      xirr([
        { date: "2025-01-01", amount: -100 },
        { date: "2025-01-01", amount: 100 },
      ]),
    ).toBeNull();
    expect(
      xirr([
        { date: "2025-01-01", amount: -100 },
        { date: "2025-01-01", amount: 40 },
      ]),
    ).toBeNull();
  });

  it("matches a one-year 10 % return", () => {
    expect(
      xirr([
        { date: "2025-01-01", amount: -100 },
        { date: "2026-01-01", amount: 110 },
      ]),
    ).toBeCloseTo(0.1, 6);
  });

  it("matches Excel's XIRR example", () => {
    // Microsoft's documentation example: XIRR = 37.34 %
    expect(
      xirr([
        { date: "2008-01-01", amount: -10_000 },
        { date: "2008-03-01", amount: 2_750 },
        { date: "2008-10-30", amount: 4_250 },
        { date: "2009-02-15", amount: 3_250 },
        { date: "2009-04-01", amount: 2_750 },
      ]),
    ).toBeCloseTo(0.373363, 4);
  });

  it("finds a total loss's rate near −100 %", () => {
    const rate = xirr([
      { date: "2025-01-01", amount: -100 },
      { date: "2026-01-01", amount: 0.01 },
    ]);
    expect(rate).not.toBeNull();
    expect(rate!).toBeCloseTo(-0.9999, 3);
  });

  it("finds a very large return", () => {
    const rate = xirr([
      { date: "2026-01-01", amount: -1 },
      { date: "2026-03-15", amount: 3 },
    ]);
    expect(rate).not.toBeNull();
    // 3^(365/73) − 1 = 242
    expect(rate!).toBeCloseTo(242, 3);
  });

  it("is null when the rate is beyond the range tried", () => {
    // 3^36.5 − 1, about 10^17 a year
    expect(
      xirr([
        { date: "2026-01-01", amount: -1 },
        { date: "2026-01-11", amount: 3 },
      ]),
    ).toBeNull();
  });

  it("is null without flows both ways, or for unreadable dates", () => {
    expect(xirr([])).toBeNull();
    expect(xirr([{ date: "2025-01-01", amount: -100 }])).toBeNull();
    expect(
      xirr([
        { date: "2025-01-01", amount: 100 },
        { date: "2026-01-01", amount: 50 },
      ]),
    ).toBeNull();
    expect(
      xirr([
        { date: "not a date", amount: -100 },
        { date: "2026-01-01", amount: 50 },
      ]),
    ).toBeNull();
  });
});

describe("isValuationStale", () => {
  it("flags a NAV more than 12 months old", () => {
    expect(isValuationStale("2025-11-15", TODAY)).toBe(false);
    expect(isValuationStale("2025-11-14", TODAY)).toBe(true);
    expect(isValuationStale(null, TODAY)).toBe(false);
  });

  it("takes the user's stale-valuation months", () => {
    expect(isValuationStale("2026-06-01", TODAY)).toBe(false);
    expect(isValuationStale("2026-06-01", TODAY, 3)).toBe(true);
    expect(capitalAccountMetrics(FUND, TODAY, { staleMonths: 1 }).isStale).toBe(true);
  });
});

describe("capitalAccountMetrics", () => {
  it("has no IRR when the cost basis and the only NAV share a date (ENG-404)", () => {
    const m = capitalAccountMetrics(
      { valuations: [{ date: "2025-06-30", value: 15_000 }], flows: [], costBasis: 15_000 },
      TODAY,
    );
    expect(m.paidInSource).toBe("costBasis");
    expect(m.tvpi).toBe(1);
    expect(m.irr).toBeNull();
  });

  it("measures paid-in, distributions, NAV and the multiples", () => {
    const m = capitalAccountMetrics(FUND, TODAY);
    expect(m.paidIn).toBe(600);
    expect(m.distributed).toBe(200);
    expect(m.nav).toBe(700);
    expect(m.navDate).toBe("2026-09-30");
    expect(m.dpi).toBeCloseTo(200 / 600, 10);
    expect(m.rvpi).toBeCloseTo(700 / 600, 10);
    expect(m.tvpi).toBeCloseTo(900 / 600, 10);
    expect(m.tvpi!).toBeCloseTo(m.dpi! + m.rvpi!, 10);
    expect(m.commitment).toBe(1_000);
    expect(m.unfunded).toBe(400);
    expect(m.paidInSource).toBe("flows");
    expect(m.isStale).toBe(false);
  });

  it("takes the IRR of the flows with the NAV as a final inflow", () => {
    const m = capitalAccountMetrics(FUND, TODAY);
    expect(m.irr).toBeCloseTo(
      xirr([
        { date: "2024-01-15", amount: -400 },
        { date: "2025-03-01", amount: -200 },
        { date: "2026-06-30", amount: 200 },
        { date: "2026-09-30", amount: 700 },
      ])!,
      10,
    );
    expect(m.irr!).toBeGreaterThan(0.15);
    expect(m.irr!).toBeLessThan(0.25);
  });

  it("never reports a negative unfunded commitment", () => {
    expect(capitalAccountMetrics({ ...FUND, commitment: 500 }, TODAY).unfunded).toBe(0);
    expect(capitalAccountMetrics({ ...FUND, commitment: undefined }, TODAY).unfunded).toBeNull();
  });

  it("falls back to the cost basis as paid-in, dated at the first valuation", () => {
    const m = capitalAccountMetrics(
      {
        valuations: [
          { date: "2024-01-01", value: 1_000 },
          { date: "2025-01-01", value: 1_210 },
        ],
        flows: [],
        costBasis: 1_000,
      },
      TODAY,
    );
    expect(m.paidInSource).toBe("costBasis");
    expect(m.paidIn).toBe(1_000);
    expect(m.tvpi).toBeCloseTo(1.21, 10);
    // 1 000 → 1 210 over 2024 (366 days): about 21 % a year
    expect(m.irr!).toBeCloseTo(Math.pow(1.21, 365 / 366) - 1, 6);
    expect(m.isStale).toBe(true);
  });

  it("keeps distributions recorded alongside the cost-basis fallback", () => {
    const m = capitalAccountMetrics(
      {
        valuations: [{ date: "2024-01-01", value: 500 }],
        flows: [{ date: "2025-01-01", type: "distribution", amount: 300 }],
        costBasis: 500,
      },
      TODAY,
    );
    expect(m.paidInSource).toBe("costBasis");
    expect(m.dpi).toBeCloseTo(0.6, 10);
  });

  it("has no multiples or IRR without paid-in", () => {
    const m = capitalAccountMetrics({ valuations: [{ date: "2026-01-01", value: 5 }], flows: [] }, TODAY);
    expect(m.paidInSource).toBe("none");
    expect(m.paidIn).toBe(0);
    expect(m.tvpi).toBeNull();
    expect(m.dpi).toBeNull();
    expect(m.rvpi).toBeNull();
    expect(m.irr).toBeNull();
  });

  it("dates the NAV inflow after the last flow when the valuation is older", () => {
    const m = capitalAccountMetrics(
      {
        valuations: [{ date: "2024-12-31", value: 1_100 }],
        flows: [
          { date: "2024-01-01", type: "call", amount: 1_000 },
          { date: "2025-12-31", type: "call", amount: 0.000001 },
        ],
      },
      TODAY,
    );
    // ~1 000 → 1 100 over two years
    expect(m.irr!).toBeCloseTo(Math.sqrt(1.1) - 1, 2);
  });
});

describe("jCurveSeries", () => {
  it("dips with the calls and climbs with the distributions, NAV beside it", () => {
    const curve = capitalAccountMetrics(FUND, TODAY).jCurve;
    expect(curve.map((p) => p.date)).toEqual([
      "2024-01-15",
      "2024-12-31",
      "2025-03-01",
      "2026-06-30",
      "2026-09-30",
    ]);
    expect(curve.map((p) => p.netCashFlow)).toEqual([-400, -400, -600, -400, -400]);
    expect(curve.map((p) => p.nav)).toEqual([0, 380, 380, 380, 700]);
    expect(curve.at(-1)).toEqual({
      date: "2026-09-30",
      paidIn: 600,
      distributed: 200,
      netCashFlow: -400,
      nav: 700,
      netValue: 300,
    });
  });

  it("sums several accounts on the union of their dates", () => {
    const curve = jCurveSeries([
      { flows: [{ date: "2026-01-01", type: "call", amount: 10 }], valuations: [] },
      { flows: [], valuations: [{ date: "2026-02-01", value: 5 }] },
    ]);
    expect(curve).toEqual([
      { date: "2026-01-01", paidIn: 10, distributed: 0, netCashFlow: -10, nav: 0, netValue: -10 },
      { date: "2026-02-01", paidIn: 10, distributed: 0, netCashFlow: -10, nav: 5, netValue: -5 },
    ]);
  });
});

describe("pooledCapitalAccountMetrics", () => {
  it("sums the accounts and pools their cash flows for the IRR", () => {
    const other: CapitalAccountInput = {
      commitment: 500,
      valuations: [{ date: "2023-06-30", value: 900 }],
      flows: [{ date: "2023-01-01", type: "call", amount: 500 }],
    };
    const total = pooledCapitalAccountMetrics([FUND, other], TODAY);
    expect(total.paidIn).toBe(1_100);
    expect(total.distributed).toBe(200);
    expect(total.nav).toBe(1_600);
    expect(total.commitment).toBe(1_500);
    expect(total.unfunded).toBe(400);
    expect(total.tvpi).toBeCloseTo(1_800 / 1_100, 10);
    expect(total.navDate).toBe("2023-06-30");
    expect(total.isStale).toBe(true);
    expect(total.irr).not.toBeNull();
  });

  it("reports the cost-basis fallback when any account uses it", () => {
    const fallback: CapitalAccountInput = {
      valuations: [{ date: "2026-01-01", value: 10 }],
      flows: [],
      costBasis: 8,
    };
    expect(pooledCapitalAccountMetrics([FUND, fallback], TODAY).paidInSource).toBe("costBasis");
  });

  it("leaves an account without paid-in out of the multiples and the IRR", () => {
    const funded: CapitalAccountInput = {
      valuations: [{ date: "2024-01-01", value: 100 }],
      flows: [{ date: "2023-01-01", type: "call", amount: 100 }],
    };
    const unknown: CapitalAccountInput = {
      valuations: [{ date: "2024-01-01", value: 100 }],
      flows: [],
    };
    const total = pooledCapitalAccountMetrics([funded, unknown], TODAY);
    expect(total.nav).toBe(200);
    expect(total.paidIn).toBe(100);
    expect(total.tvpi).toBeCloseTo(1, 10);
    expect(total.rvpi).toBeCloseTo(1, 10);
    expect(total.irr).toBeCloseTo(0, 8);
  });

  it("is empty for no accounts", () => {
    const m = pooledCapitalAccountMetrics([], TODAY);
    expect(m.paidIn).toBe(0);
    expect(m.tvpi).toBeNull();
    expect(m.jCurve).toEqual([]);
    expect(m.paidInSource).toBe("none");
  });
});

describe("scaleCapitalAccountInput", () => {
  it("scales every amount and leaves the multiples and IRR unchanged", () => {
    const scaled = scaleCapitalAccountInput(FUND, 1.1);
    expect(scaled.commitment).toBeCloseTo(1_100, 10);
    expect(scaled.flows[0].amount).toBeCloseTo(440, 10);
    const a = capitalAccountMetrics(FUND, TODAY);
    const b = capitalAccountMetrics(scaled, TODAY);
    expect(b.tvpi).toBeCloseTo(a.tvpi!, 10);
    expect(b.irr).toBeCloseTo(a.irr!, 8);
    expect(b.nav).toBeCloseTo(770, 10);
  });
});

describe("publicMarketEquivalent", () => {
  const DAY = 86_400_000;
  /** An index growing at `rate` a year (365-day years, as xirr) */
  const growing =
    (rate: number) =>
    (date: string): number =>
      Math.pow(1 + rate, Date.parse(`${date}T00:00:00Z`) / DAY / 365);

  it("equals TVPI against a flat index, with a PME IRR near 0", () => {
    const m = capitalAccountMetrics(FUND, TODAY);
    const pme = pooledPublicMarketEquivalent([FUND], () => 100);
    expect(pme).not.toBeNull();
    expect(pme!.ksPme).toBeCloseTo(m.tvpi!, 10);
    expect(pme!.lnIrr!).toBeCloseTo(0, 8);
    expect(pme!.irr).toBeCloseTo(m.irr!, 10);
    expect(pme!.asOf).toBe("2026-09-30");
  });

  it("is 1 against an index that grew at the fund's own IRR", () => {
    const irr = capitalAccountMetrics(FUND, TODAY).irr!;
    const pme = pooledPublicMarketEquivalent([FUND], growing(irr))!;
    expect(pme.ksPme).toBeCloseTo(1, 6);
    expect(pme.lnIrr!).toBeCloseTo(irr, 6);
  });

  it("is below 1 when the index beat the fund, above when it lagged", () => {
    const irr = capitalAccountMetrics(FUND, TODAY).irr!;
    expect(pooledPublicMarketEquivalent([FUND], growing(irr + 0.1))!.ksPme).toBeLessThan(1);
    expect(pooledPublicMarketEquivalent([FUND], growing(irr - 0.1))!.ksPme).toBeGreaterThan(1);
  });

  it("compounds each flow by the index from its own date", () => {
    // Index 100 → 200: the call doubles, the distribution at 200 does not
    const pme = publicMarketEquivalent(
      [
        { date: "2024-01-01", amount: -100, kind: "call" },
        { date: "2025-01-01", amount: 150, kind: "distribution" },
      ],
      (date) => (date < "2025-01-01" ? 100 : 200),
    )!;
    expect(pme.ksPme).toBeCloseTo(0.75, 10);
    // The index position: 200 bought, 150 sold, 50 left
    expect(pme.lnIrr).toBeCloseTo(1, 2);
  });

  it("has no PME IRR when distributions sold more than the index held", () => {
    const pme = publicMarketEquivalent(
      [
        { date: "2024-01-01", amount: -100, kind: "call" },
        { date: "2025-01-01", amount: 300, kind: "distribution" },
      ],
      () => 100,
    )!;
    expect(pme.ksPme).toBeCloseTo(3, 10);
    expect(pme.lnIrr).toBeNull();
  });

  it("is null without a call, a return or the index's level on a date", () => {
    expect(publicMarketEquivalent([{ date: "2024-01-01", amount: 5, kind: "nav" }], () => 1)).toBeNull();
    expect(
      publicMarketEquivalent(
        [
          { date: "2019-01-01", amount: -100, kind: "call" },
          { date: "2025-01-01", amount: 120, kind: "nav" },
        ],
        (date) => (date < "2021-12-08" ? null : 100),
      ),
    ).toBeNull();
  });

  it("pools the accounts' flows as the IRR does", () => {
    const pooled = pooledPublicMarketEquivalent([FUND, FUND], () => 1)!;
    const tvpi = pooledCapitalAccountMetrics([FUND, FUND], TODAY).tvpi!;
    expect(pooled.ksPme).toBeCloseTo(tvpi, 10);
    expect(pooledPublicMarketEquivalent([], () => 1)).toBeNull();
  });

  it("measures a foreign-currency fund in the index's currency", () => {
    // 100 USD called at 1 USD/EUR, worth 100 USD a year later at
    // 1.25 USD/EUR: 100 EUR in, 80 EUR out, against a flat EUR index
    const usdFund: CapitalAccountInput = {
      valuations: [{ date: "2025-01-01", value: 100 }],
      flows: [{ date: "2024-01-01", type: "call", amount: 100 }],
    };
    const usdPerEur = (date: string) => (date < "2025-01-01" ? 1 : 1.25);
    const inEur = capitalAccountAtDatedRates(usdFund, (amount, date) => amount / usdPerEur(date))!;
    expect(pooledPublicMarketEquivalent([inEur], () => 100)!.ksPme).toBeCloseTo(0.8, 10);
    // In its own currency it would read as matching the index
    expect(pooledPublicMarketEquivalent([usdFund], () => 100)!.ksPme).toBeCloseTo(1, 10);
  });
});

describe("capitalAccountAtDatedRates", () => {
  it("converts each amount at its own date and the cost basis at the first valuation", () => {
    const account: CapitalAccountInput = {
      commitment: 1_000,
      costBasis: 50,
      valuations: [
        { date: "2025-06-01", value: 90 },
        { date: "2024-06-01", value: 60 },
      ],
      flows: [{ date: "2025-01-01", type: "distribution", amount: 10 }],
    };
    const rate = (date: string) => (date < "2025-01-01" ? 2 : 4);
    const converted = capitalAccountAtDatedRates(account, (a, d) => a * rate(d))!;
    expect(converted.valuations).toEqual([
      { date: "2025-06-01", value: 360 },
      { date: "2024-06-01", value: 120 },
    ]);
    expect(converted.flows).toEqual([{ date: "2025-01-01", type: "distribution", amount: 40 }]);
    expect(converted.costBasis).toBe(100);
    expect(converted.commitment).toBeNull();
  });

  it("is null when an amount has no rate", () => {
    expect(capitalAccountAtDatedRates(FUND, (a, d) => (d < "2025-01-01" ? null : a))).toBeNull();
  });
});

describe("netContributedCapital", () => {
  it("is paid-in less distributed", () => {
    expect(netContributedCapital(FUND)).toBe(400);
  });

  it("takes the cost basis for paid-in without a call", () => {
    expect(
      netContributedCapital({
        valuations: [{ date: "2024-01-01", value: 500 }],
        flows: [{ date: "2025-01-01", type: "distribution", amount: 300 }],
        costBasis: 500,
      }),
    ).toBe(200);
  });

  it("counts distributions without paid-in as money out", () => {
    expect(
      netContributedCapital({
        valuations: [{ date: "2024-01-01", value: 500 }],
        flows: [{ date: "2025-01-01", type: "distribution", amount: 300 }],
      }),
    ).toBe(-300);
  });

  it("is null with nothing recorded", () => {
    expect(netContributedCapital({ valuations: [{ date: "2024-01-01", value: 5 }], flows: [] })).toBeNull();
  });
});

describe("capitalAccountInBase", () => {
  // USD per EUR: 1.0 in 2024, 1.25 since 2025; today 1.25
  const usdPerEur = (date: string) => (date < "2025-01-01" ? 1 : 1.25);
  const toBaseOn = (amount: number, currency: string, date: string) =>
    currency === "EUR" ? amount : currency === "USD" ? amount / usdPerEur(date) : null;
  const toBaseAmount = (amount: number, currency: string) =>
    currency === "EUR" ? amount : currency === "USD" ? amount / 1.25 : null;

  it("converts each flow at its date's rate, values at today's", () => {
    const account = capitalAccountInBase(
      {
        currency: "USD",
        valuations: [{ date: "2026-06-30", value: 1_250 }],
        commitment: 2_500,
        capitalFlows: [
          { date: "2024-06-01", type: "call", amount: 1_000 },
          { date: "2025-06-01", type: "distribution", amount: 125, currency: "EUR" },
        ],
      },
      toBaseOn,
      toBaseAmount,
    )!;
    expect(account.flows).toEqual([
      { date: "2024-06-01", type: "call", amount: 1_000 },
      { date: "2025-06-01", type: "distribution", amount: 125 },
    ]);
    expect(account.valuations).toEqual([{ date: "2026-06-30", value: 1_000 }]);
    expect(account.commitment).toBe(2_000);
  });

  it("dates the cost basis at the first valuation", () => {
    const account = capitalAccountInBase(
      { currency: "USD", valuations: [{ date: "2024-03-01", value: 100 }], costBasis: 100 },
      toBaseOn,
      toBaseAmount,
    )!;
    expect(account.costBasis).toBe(100);
  });

  it("is null when a flow has no rate", () => {
    expect(
      capitalAccountInBase(
        {
          currency: "EUR",
          valuations: [],
          capitalFlows: [{ date: "2024-06-01", type: "call", amount: 1, currency: "XYZ" }],
        },
        toBaseOn,
        toBaseAmount,
      ),
    ).toBeNull();
  });
});

describe("pooled IRR across currencies (ENG-407)", () => {
  it("does not take an exchange rate move after a call for a return", () => {
    // A USD fund: $1 000 called when $1 = €1, valued at $1 000 a year
    // later, when $1.25 = €1. In USD it made nothing; in EUR the investor
    // lost 20 % to the currency, which the IRR must show, not hide
    const usd: CapitalAccountInput = {
      valuations: [{ date: "2025-01-01", value: 1_000 }],
      flows: [{ date: "2024-01-01", type: "call", amount: 1_000 }],
    };
    const rate = (date: string) => (date < "2025-01-01" ? 1 : 0.8);
    const atTradeDate = convertCapitalAccountInput(usd, rate, 0.8);
    const atToday = scaleCapitalAccountInput(usd, 0.8);
    const eur: CapitalAccountInput = {
      valuations: [{ date: "2025-01-01", value: 1_000 }],
      flows: [{ date: "2024-01-01", type: "call", amount: 1_000 }],
    };
    expect(pooledCapitalAccountMetrics([atToday, eur], TODAY).irr).toBeCloseTo(0, 8);
    const pooled = pooledCapitalAccountMetrics([atTradeDate, eur], TODAY);
    expect(pooled.paidIn).toBeCloseTo(2_000, 8);
    // −200 on 2 000 over 2024 (366 days)
    expect(pooled.irr!).toBeCloseTo(Math.pow(0.9, 365 / 366) - 1, 6);
  });
});
