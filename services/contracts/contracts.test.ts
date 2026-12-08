import { describe, expect, it } from "vitest";
import {
  bankHolidaysForYear,
  buildMerchantEnrichmentMessages,
  businessDayDistance,
  computeCancellationDeadline,
  contractCancellationDeadlineNotification,
  detectContracts,
  easterSunday,
  extractSepaIdentifiers,
  holidayRegionForCurrency,
  isBankHoliday,
  needsDisplayNameCleanup,
  normalizeDescriptor,
  parseMerchantEnrichmentResponse,
  redactMerchantLabel,
  rollToBusinessDay,
  suggestContractMerges,
  suggestLoanLinks,
  type ContractInputTransaction,
} from "./index";
import { addDays, addMonthsClamped, formatIsoDate, parseIsoDate } from "./calendar";

let seq = 0;
function makeTxn(
  overrides: Partial<ContractInputTransaction> &
    Pick<ContractInputTransaction, "date" | "signedOutflowAmount" | "name">,
): ContractInputTransaction {
  seq++;
  const source = overrides.source ?? "plaid";
  return {
    txnKey: overrides.txnKey ?? `${source}:t-${seq}`,
    source,
    sourceConnectionId: overrides.sourceConnectionId ?? "item-1",
    accountId: overrides.accountId ?? "acct-checking",
    currency: overrides.currency ?? "EUR",
    pending: overrides.pending ?? false,
    ...overrides,
  };
}

function monthlySeries(params: {
  start: string;
  count: number;
  amount: number | ((idx: number) => number);
  name: string;
  extra?: Partial<ContractInputTransaction>;
  jitterDays?: number[];
}): ContractInputTransaction[] {
  const anchor = parseIsoDate(params.start)!;
  const out: ContractInputTransaction[] = [];
  for (let i = 0; i < params.count; i++) {
    const base = addMonthsClamped(anchor, i);
    const shifted = params.jitterDays?.[i]
      ? addDays(base, params.jitterDays[i])
      : base;
    const amt =
      typeof params.amount === "function" ? params.amount(i) : params.amount;
    out.push(
      makeTxn({
        date: formatIsoDate(shifted),
        signedOutflowAmount: amt,
        name: params.name,
        ...params.extra,
      }),
    );
  }
  return out;
}

describe("SEPA & descriptor normalization", () => {
  it("extracts CRED, MREF, EREF and IBAN from German SEPA remittance text", () => {
    const sepa = extractSepaIdentifiers(
      "SEPA BASISLASTSCHRIFT CRED DE98ZZZ09999999999 MREF ALLIANZ-KFZ-2025 EREF 2026-01-01 DE89370400440532013000 ALLIANZ VERSICHERUNG AG",
    );
    expect(sepa.creditorId).toBe("DE98ZZZ09999999999");
    expect(sepa.mandateRef).toBe("ALLIANZ-KFZ-2025");
    expect(sepa.endToEndRef).toBe("2026-01-01");
    expect(sepa.iban).toBe("DE89370400440532013000");
  });

  it("extracts sub-merchant from facilitators and flags opaque aggregators", () => {
    const ppSpotify = normalizeDescriptor({ name: "PAYPAL *SPOTIFY AB" });
    expect(ppSpotify.facilitator).toBe("paypal");
    expect(ppSpotify.isOpaqueFacilitator).toBe(false);
    expect(ppSpotify.normalizedTokens).toBe("spotify");

    const apple = normalizeDescriptor({ name: "APPLE.COM/BILL" });
    expect(apple.facilitator).toBe("apple");
    expect(apple.isOpaqueFacilitator).toBe(true);
    expect(apple.merchantKey).toBe("fac:apple");

    // PayPal Europe S.a.r.l. et Cie S.C.A. wrapping AldiTalk -> extracts AldiTalk cleanly
    const aldi = normalizeDescriptor({
      name: "Europe S.a.r.l. et Cie S.C.A - 1054506388779/. AldiTalk, Ihr Einkauf bei AldiTalk - IBAN: LU89751000135104200E",
    });
    expect(aldi.facilitator).toBe("paypal");
    expect(aldi.isOpaqueFacilitator).toBe(false);
    expect(aldi.displayName).toBe("AldiTalk");
    expect(aldi.merchantKey).toBe("tok:alditalk");

    // Bare PayPal Europe S.a.r.l. et Cie S.C.A. -> opaque PayPal
    const barePaypal = normalizeDescriptor({
      name: "Europe S.a.r.l. Et Cie S.c.a",
    });
    expect(barePaypal.facilitator).toBe("paypal");
    expect(barePaypal.isOpaqueFacilitator).toBe(true);
    expect(barePaypal.displayName).toBe("PayPal");

    // UUIDs, IBANs, and legal/city suffixes stripped cleanly from displayName & tokens
    const vercelUuid = normalizeDescriptor({
      name: "VERCEL INC. - ba4bce39-4381-350d-900e-22863dfbb483",
    });
    expect(vercelUuid.displayName).toBe("Vercel");
    expect(vercelUuid.merchantKey).toBe("tok:vercel");

    const openaiLtd = normalizeDescriptor({ name: "OpenAI Ireland Limited" });
    expect(openaiLtd.displayName).toBe("OpenAI");

    const openaiSub = normalizeDescriptor({ name: "Openai..chatgpt.subscr Dublin" });
    expect(openaiSub.displayName).toBe("Openai chatgpt");

    const ionos = normalizeDescriptor({ name: "Ionos Se" });
    expect(ionos.displayName).toBe("Ionos");

    const withIban = normalizeDescriptor({
      name: "Dr. Thomas Fehn - monatlicher Zuschuss - IBAN: DE25500105175407620444",
    });
    expect(withIban.displayName).not.toContain("IBAN");
    expect(withIban.displayName).not.toContain("DE25500105175407620444");
  });

  it("strips German umlauts, bank prefixes, dates, and legal forms", () => {
    const norm = normalizeDescriptor({
      name: "SEPA-Lastschrift Stadtwerke München GmbH 01/2026 #4412",
    });
    expect(norm.normalizedTokens).toBe("stadtwerke muenchen");
  });
});

describe("detectContracts — real-world edge cases", () => {
  it("detects Netflix with weekend drift and a €12.99 -> €15.99 price hike as ONE stepped contract", () => {
    const txns = monthlySeries({
      start: "2026-01-04",
      count: 7,
      amount: (i) => (i < 4 ? 12.99 : 15.99),
      name: "NETFLIX.COM AMSTERDAM",
      jitterDays: [0, 1, 0, 2, 0, 1, 0],
      extra: { merchantName: "Netflix" },
    });

    const res = detectContracts({ transactions: txns, asOfIso: "2026-07-20" });
    expect(res.contracts).toHaveLength(1);
    const nf = res.contracts[0];
    expect(nf.cadence).toBe("monthly");
    expect(nf.amountModel).toBe("stepped");
    expect(nf.expectedAmount).toBe(15.99);
    expect(nf.previousAmount).toBe(12.99);
    expect(nf.priceChangedAt).toBe("2026-05-04");
    expect(nf.confidenceTier).toBe("high");
    expect(nf.lifecycleState).toBe("active");
    expect(nf.category).toBe("subscriptions");
  });

  it("keeps a variable-amount electricity bill (Vattenfall) as ONE variable contract", () => {
    const txns = monthlySeries({
      start: "2026-01-05",
      count: 6,
      amount: (i) => [84.2, 112.5, 96.1, 71.8, 65.4, 89.0][i],
      name: "Vattenfall Europe Sales GmbH",
      extra: { pfcPrimary: "RENT_AND_UTILITIES" },
    });

    const res = detectContracts({ transactions: txns, asOfIso: "2026-06-20" });
    expect(res.contracts).toHaveLength(1);
    const vat = res.contracts[0];
    expect(vat.amountModel).toBe("variable");
    expect(vat.category).toBe("utilities");
    expect(vat.amountLow).toBeLessThan(vat.amountHigh!);
    expect(vat.confidenceTier).toBe("high");
  });

  it("splits concurrent APPLE.COM/BILL subscriptions (€2.99 + €19.95) and ignores a one-off app purchase", () => {
    const icloud = monthlySeries({
      start: "2026-01-03",
      count: 6,
      amount: 2.99,
      name: "APPLE.COM/BILL",
    });
    const appleOne = monthlySeries({
      start: "2026-01-18",
      count: 6,
      amount: 19.95,
      name: "APPLE.COM/BILL",
    });
    const oneOff = makeTxn({
      date: "2026-03-25",
      signedOutflowAmount: 34.99,
      name: "APPLE.COM/BILL",
    });

    const res = detectContracts({
      transactions: [...icloud, ...appleOne, oneOff],
      asOfIso: "2026-06-25",
    });
    expect(res.contracts).toHaveLength(2);
    const amounts = res.contracts.map((c) => c.expectedAmount).sort((a, b) => a - b);
    expect(amounts).toEqual([2.99, 19.95]);
  });

  it("splits two insurance policies at the same insurer using SEPA MREF", () => {
    const kfz = monthlySeries({
      start: "2026-01-01",
      count: 5,
      amount: 58.4,
      name: "Allianz Versicherung",
      extra: {
        originalDescription:
          "SEPA BASISLASTSCHRIFT CRED DE11ZZZ00000123456 MREF POL-KFZ-01 ALLIANZ",
      },
    });
    const haft = monthlySeries({
      start: "2026-01-15",
      count: 5,
      amount: 12.5,
      name: "Allianz Versicherung",
      extra: {
        originalDescription:
          "SEPA BASISLASTSCHRIFT CRED DE11ZZZ00000123456 MREF POL-HAFT-02 ALLIANZ",
      },
    });

    const res = detectContracts({
      transactions: [...kfz, ...haft],
      asOfIso: "2026-05-20",
    });
    expect(res.contracts).toHaveLength(2);
    expect(res.contracts.every((c) => c.category === "insurance")).toBe(true);
    expect(res.contracts.map((c) => c.expectedAmount).sort((a, b) => a - b)).toEqual([
      12.5, 58.4,
    ]);
  });

  it("deduplicates matched PayPal bank legs and detects recurring PayPal subscriptions by real merchant", () => {
    const bankLegs = monthlySeries({
      start: "2026-01-10",
      count: 5,
      amount: 10.99,
      name: "PayPal Europe S.a.r.l.",
      extra: { source: "plaid", isMatchedPaypalBankLeg: true },
    });
    const paypalTxns = monthlySeries({
      start: "2026-01-09",
      count: 5,
      amount: 10.99,
      name: "Spotify AB",
      extra: {
        source: "paypal",
        sourceConnectionId: "pp-conn-1",
        accountId: "pp-conn-1",
        counterpartyName: "Spotify AB",
      },
    });

    const res = detectContracts({
      transactions: [...bankLegs, ...paypalTxns],
      asOfIso: "2026-05-20",
    });
    expect(res.contracts).toHaveLength(1);
    expect(res.contracts[0].displayName).toContain("Spotify");
    expect(res.contracts[0].expectedAmount).toBe(10.99);
  });

  it("detects recurring incoming salary and retainers with direction='income'", () => {
    const salary = monthlySeries({
      start: "2026-01-28",
      count: 6,
      amount: -3850,
      name: "LOHN / GEHALT ACME TECH GMBH",
      extra: { pfcPrimary: "INCOME", pfcDetailed: "INCOME_WAGES" },
    });

    const res = detectContracts({ transactions: salary, asOfIso: "2026-07-05" });
    expect(res.contracts).toHaveLength(1);
    expect(res.contracts[0].direction).toBe("income");
    expect(res.contracts[0].category).toBe("salary");
    expect(res.contracts[0].expectedAmount).toBe(3850);
    expect(res.contracts[0].confidenceTier).toBe("high");
  });

  it("rejects frequent groceries, coffee, ATM withdrawals, CC autopays, and own-account transfers", () => {
    const noise: ContractInputTransaction[] = [
      // Irregular frequent REWE groceries
      ...[
        ["2026-01-02", 54.2], ["2026-01-09", 61.8], ["2026-01-14", 38.5],
        ["2026-01-23", 72.1], ["2026-02-01", 49.0], ["2026-02-07", 83.4],
        ["2026-02-16", 44.9], ["2026-02-24", 66.2], ["2026-03-03", 58.7],
      ].map(([date, amt]) =>
        makeTxn({
          date: date as string,
          signedOutflowAmount: amt as number,
          name: "REWE Filiale 102",
          paymentChannel: "in store",
          pfcPrimary: "FOOD_AND_DRINK",
        }),
      ),
      // ATM withdrawals
      ...monthlySeries({
        start: "2026-01-10",
        count: 5,
        amount: 100,
        name: "ATM Withdrawal Sparkasse",
        extra: { transactionCode: "atm" },
      }),
      // Credit card autopay
      ...monthlySeries({
        start: "2026-01-15",
        count: 5,
        amount: 420,
        name: "Chase Card Autopay",
        extra: { pfcDetailed: "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT" },
      }),
      // Own-account transfers (checking -> savings)
      ...monthlySeries({
        start: "2026-01-01",
        count: 5,
        amount: 500,
        name: "Umbuchung Tagesgeld",
        extra: { accountId: "acct-checking" },
      }),
      ...monthlySeries({
        start: "2026-01-02",
        count: 5,
        amount: -500,
        name: "Umbuchung Tagesgeld",
        extra: { accountId: "acct-savings" },
      }),
    ];

    const res = detectContracts({ transactions: noise, asOfIso: "2026-05-20" });
    expect(res.contracts.filter((c) => c.confidenceTier === "high")).toHaveLength(0);
  });

  it("routes fixed monthly P2P rent and single-charge annual insurance into Needs Review (never auto-active)", () => {
    const p2pRent = monthlySeries({
      start: "2026-01-01",
      count: 4,
      amount: 950,
      name: "Dauerauftrag Miete Max Mueller",
      extra: { transactionCode: "standing order" },
    });
    const singleAnnual = makeTxn({
      date: "2026-02-10",
      signedOutflowAmount: 420,
      name: "HUK-COBURG Jahresbeitrag KFZ Versicherung",
    });

    const res = detectContracts({
      transactions: [...p2pRent, singleAnnual],
      asOfIso: "2026-04-20",
    });
    const rent = res.contracts.find((c) => c.expectedAmount === 950);
    const annual = res.contracts.find((c) => c.expectedAmount === 420);
    expect(rent?.confidenceTier).toBe("review");
    expect(rent?.confidenceReasons).toContain("p2p_rent_candidate");
    expect(annual?.confidenceTier).toBe("review");
    expect(annual?.cadence).toBe("annual");
    expect(annual?.confidenceReasons).toContain("possible_annual");
  });

  it("freezes lifecycle as 'stale' when the backing bank item is in pending_reauth", () => {
    const txns = monthlySeries({
      start: "2026-01-05",
      count: 4,
      amount: 9.99,
      name: "Spotify AB",
      extra: { sourceConnectionId: "item-eu" },
    });

    // 4 months later: would normally be 'ended', but item-eu needs reauth -> 'stale'
    const res = detectContracts({
      transactions: txns,
      sourceHealth: [{ sourceConnectionId: "item-eu", status: "pending_reauth" }],
      asOfIso: "2026-08-20",
    });
    expect(res.contracts).toHaveLength(1);
    expect(res.contracts[0].lifecycleState).toBe("stale");
  });

  it("tags trial first charge and collapses retries/refunds cleanly", () => {
    const txns = [
      makeTxn({ date: "2026-01-05", signedOutflowAmount: 0.99, name: "Hetzner Cloud" }),
      makeTxn({ date: "2026-02-05", signedOutflowAmount: 19.9, name: "Hetzner Cloud" }),
      // Rapid retry 3 days earlier -> collapsed
      makeTxn({ date: "2026-03-02", signedOutflowAmount: 19.9, name: "Hetzner Cloud" }),
      makeTxn({ date: "2026-03-05", signedOutflowAmount: 19.9, name: "Hetzner Cloud" }),
      makeTxn({ date: "2026-04-05", signedOutflowAmount: 19.9, name: "Hetzner Cloud" }),
      makeTxn({ date: "2026-05-05", signedOutflowAmount: 19.9, name: "Hetzner Cloud" }),
    ];

    const res = detectContracts({ transactions: txns, asOfIso: "2026-05-20" });
    expect(res.contracts).toHaveLength(1);
    expect(res.contracts[0].expectedAmount).toBe(19.9);
    expect(res.contracts[0].amountModel).toBe("fixed");
    expect(res.contracts[0].transactions.some((t) => t.role === "trial")).toBe(true);
    expect(res.contracts[0].transactions.some((t) => t.role === "retry")).toBe(true);
  });

  it("is deterministic regardless of input order and reconciles existing IDs via Jaccard overlap", () => {
    const txns = monthlySeries({
      start: "2026-01-10",
      count: 5,
      amount: 14.99,
      name: "Netflix",
    });
    const first = detectContracts({ transactions: txns, asOfIso: "2026-05-20" });
    const reversed = detectContracts({
      transactions: [...txns].reverse(),
      asOfIso: "2026-05-20",
    });
    expect(reversed.contracts).toEqual(first.contracts);

    // Add 6th charge with slight descriptor drift -> must keep existing ID
    const withNew = [
      ...txns,
      makeTxn({ date: "2026-06-10", signedOutflowAmount: 14.99, name: "NETFLIX.COM" }),
    ];
    const reconciled = detectContracts({
      transactions: withNew,
      existingContracts: [
        {
          id: "contract-123",
          source: "detected",
          direction: "expense",
          merchantKey: first.contracts[0].merchantKey,
          cadence: "monthly",
          userStatus: "confirmed",
          txnKeys: first.contracts[0].transactions.map((t) => t.txnKey),
        },
      ],
      asOfIso: "2026-06-20",
    });
    expect(reconciled.contracts[0].existingId).toBe("contract-123");
  });
});

describe("Synthetic benchmark — precision >= 95%, recall >= 85%, speed < 200ms", () => {
  it("meets precision, recall, and performance gates over a realistic 12-month ledger", () => {
    const trueContracts = [
      { key: "netflix", name: "Netflix", amt: 15.99, start: "2025-07-04", n: 12 },
      { key: "spotify", name: "Spotify AB", amt: 10.99, start: "2025-07-12", n: 12 },
      { key: "telekom", name: "Telekom Deutschland GmbH", amt: 44.95, start: "2025-07-02", n: 12 },
      { key: "vattenfall", name: "Vattenfall Strom", amt: 92.0, start: "2025-07-05", n: 12 },
      { key: "mcfit", name: "McFIT Fitnessstudio", amt: 24.9, start: "2025-07-01", n: 12 },
      { key: "openai", name: "OpenAI ChatGPT", amt: 20.0, start: "2025-07-18", n: 12 },
      { key: "github", name: "GitHub Inc", amt: 10.0, start: "2025-07-20", n: 12 },
      { key: "allianz", name: "Allianz Haftpflicht", amt: 18.5, start: "2025-07-15", n: 12 },
      { key: "rundfunk", name: "ARD ZDF Deutschlandradio Beitragsservice", amt: 55.08, start: "2025-07-15", n: 4 },
      { key: "salary", name: "Gehalt TechCorp GmbH", amt: -4200, start: "2025-07-28", n: 12 },
    ];

    const txns: ContractInputTransaction[] = [];
    for (const tc of trueContracts) {
      const stepMonths = tc.key === "rundfunk" ? 3 : 1;
      const anchor = parseIsoDate(tc.start)!;
      for (let i = 0; i < tc.n; i++) {
        const dt = addDays(addMonthsClamped(anchor, i * stepMonths), i % 3 === 0 ? 1 : 0);
        txns.push(
          makeTxn({
            date: formatIsoDate(dt),
            signedOutflowAmount: tc.amt,
            name: tc.name,
          }),
        );
      }
    }

    // Add 300 deterministic random-ish retail & one-off noise transactions
    const noiseMerchants = [
      "REWE Markt 44",
      "EDEKA Center",
      "Aldi Sued",
      "Starbucks Coffee",
      "Shell Station 12",
      "Baeckerei Schmidt",
      "DM Drogerie",
    ];
    let seed = 42;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };
    const startEpoch = parseIsoDate("2025-07-01")!;
    for (let i = 0; i < 300; i++) {
      const dayOffset = Math.floor(nextRand() * 360);
      const merchant = noiseMerchants[i % noiseMerchants.length];
      const amount = Number((4 + nextRand() * 95).toFixed(2));
      txns.push(
        makeTxn({
          date: formatIsoDate(addDays(startEpoch, dayOffset)),
          signedOutflowAmount: amount,
          name: merchant,
          paymentChannel: "in store",
          pfcPrimary: "FOOD_AND_DRINK",
        }),
      );
    }

    const t0 = performance.now();
    const res = detectContracts({ transactions: txns, asOfIso: "2026-06-30" });
    const elapsedMs = performance.now() - t0;

    const highTier = res.contracts.filter((c) => c.confidenceTier === "high");
    const trueNames = new Set(trueContracts.map((c) => c.name.toLowerCase()));
    const tp = highTier.filter((c) =>
      [...trueNames].some((tn) => tn.includes(c.displayName.toLowerCase().split(" ")[0])),
    ).length;

    const precision = highTier.length === 0 ? 0 : tp / highTier.length;
    const recall = tp / trueContracts.length;

    expect(precision).toBeGreaterThanOrEqual(0.95);
    expect(recall).toBeGreaterThanOrEqual(0.85);
    expect(elapsedMs).toBeLessThan(200);
  });
});

describe("Phase 2 — EU, UK & US bank holiday calendars", () => {
  it("computes Easter and rolls EU TARGET2, UK BACS, and US ACH holidays to next business day", () => {
    expect(easterSunday(2026)).toEqual({ year: 2026, month: 4, day: 5 });

    // EU TARGET2: Good Friday (2026-04-03) -> Easter Monday (2026-04-06) -> rolls to Tue 2026-04-07
    const goodFriday = parseIsoDate("2026-04-03")!;
    expect(isBankHoliday(goodFriday, "EU")).toBe(true);
    expect(isBankHoliday(goodFriday, "UK")).toBe(true);
    expect(formatIsoDate(rollToBusinessDay(goodFriday, "EU"))).toBe("2026-04-07");
    expect(
      businessDayDistance(parseIsoDate("2026-04-07")!, goodFriday, "EU"),
    ).toBe(0);

    // UK Early May Bank Holiday (1st Monday of May 2026 = 2026-05-04)
    expect(isBankHoliday(parseIsoDate("2026-05-04")!, "UK")).toBe(true);
    expect(holidayRegionForCurrency("GBP")).toBe("UK");
    expect(holidayRegionForCurrency("EUR")).toBe("EU");
    expect(holidayRegionForCurrency("USD")).toBe("US");

    // US Thanksgiving (4th Thursday of Nov 2026 = 2026-11-26)
    expect(isBankHoliday(parseIsoDate("2026-11-26")!, "US")).toBe(true);
    expect(bankHolidaysForYear(2026, "US").size).toBe(11);
  });
});

describe("Phase 2 — Merge & Loan-link suggestions, deadlines & LLM parser", () => {
  it("suggests merging sequential descriptor-drifted contracts", () => {
    const merges = suggestContractMerges([
      {
        id: "c1",
        direction: "expense",
        displayName: "Spotify",
        merchantKey: "tok:spotify",
        cadence: "monthly",
        expectedAmount: 10.99,
        currency: "EUR",
        firstChargeDate: "2025-07-10",
        lastChargeDate: "2025-12-10",
        userStatus: "confirmed",
        lifecycleState: "ended",
      },
      {
        id: "c2",
        direction: "expense",
        displayName: "Spotify AB Stockholm",
        merchantKey: "tok:spotify ab stockholm",
        cadence: "monthly",
        expectedAmount: 10.99,
        currency: "EUR",
        firstChargeDate: "2026-01-10",
        lastChargeDate: "2026-06-10",
        userStatus: "unreviewed",
        lifecycleState: "active",
      },
    ]);
    expect(merges).toHaveLength(1);
    expect(merges[0].primaryId).toBe("c2");
    expect(merges[0].secondaryId).toBe("c1");
    expect(merges[0].reason).toBe("descriptor_drift");
  });

  it("suggests linking a detected mortgage debit to an active loan", () => {
    const links = suggestLoanLinks(
      [
        {
          id: "c-loan",
          direction: "expense",
          displayName: "ING DiBa Baufinanzierung",
          merchantKey: "tok:ing diba baufinanzierung",
          cadence: "monthly",
          expectedAmount: 1250,
          currency: "EUR",
          firstChargeDate: "2026-01-01",
          lastChargeDate: "2026-06-01",
          userStatus: "confirmed",
          lifecycleState: "active",
        },
      ],
      [
        {
          id: "loan-1",
          name: "Home Mortgage",
          lender: "ING DiBa",
          scheduledPayment: 1250,
          currency: "EUR",
          status: "active",
        },
      ],
    );
    expect(links).toHaveLength(1);
    expect(links[0].loanId).toBe("loan-1");
    expect(links[0].reason).toBe("lender_and_amount");
  });

  it("computes Kündigungsfrist deadlines and triggers 14d/3d notifications", () => {
    const info = computeCancellationDeadline("2026-12-31", 90, "2026-09-25");
    expect(info?.deadlineIso).toBe("2026-10-02");
    expect(info?.daysUntilDeadline).toBe(7);

    const notif = contractCancellationDeadlineNotification({
      contractId: "c1",
      displayName: "Telekom DSL",
      contractEndDate: "2026-12-31",
      noticePeriodDays: 90,
      asOfIso: "2026-09-25",
    });
    expect(notif?.message).toBe("contractCancellationDeadline");
    expect(notif?.dedupeKey).toContain("14d");
  });

  it("flags messy bank descriptors for LLM cleanup while leaving clean brand names alone", () => {
    expect(needsDisplayNameCleanup("Anthropic..claude.sub Dublin.")).toBe(true);
    expect(needsDisplayNameCleanup("Openai..chatgpt.subscr Dublin")).toBe(true);
    expect(needsDisplayNameCleanup("OpenAI Ireland Limited")).toBe(true);
    expect(needsDisplayNameCleanup("NETFLIX.COM")).toBe(true);
    expect(needsDisplayNameCleanup("Vercel")).toBe(false);
    expect(needsDisplayNameCleanup("Spotify")).toBe(false);
    expect(needsDisplayNameCleanup("Anthropic Claude")).toBe(false);
  });

  it("redacts PII from merchant labels, uses opaque IDs, and parses strict LLM JSON output", () => {
    expect(
      redactMerchantLabel("allianz user@test.de DE89370400440532013000 987654"),
    ).toBe("allianz");
    const rawKey = "tok:hetzner user@test.de DE89370400440532013000";
    const { messages, keyById } = buildMerchantEnrichmentMessages([rawKey]);
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("user");
    // Raw key / PII must never appear in the outbound LLM payload
    expect(messages[0].content).not.toContain("user@test.de");
    expect(messages[0].content).not.toContain("DE89370400440532013000");
    expect(keyById).toEqual({ m0: rawKey });

    const parsed = parseMerchantEnrichmentResponse(
      '```json\n[{"id":"m0","canonicalName":"Hetzner","category":"software","isLikelyContract":true,"typicalCadence":"monthly","confidence":0.95}]\n```',
      keyById,
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0].normalizedKey).toBe(rawKey);
    expect(parsed[0].canonicalName).toBe("Hetzner");
    expect(parsed[0].category).toBe("software");
  });
});
