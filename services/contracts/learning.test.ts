import { describe, expect, it } from "vitest";
import {
  aggregateGlobalMerchantPriors,
  computeLearnedAdjustment,
  detectContracts,
  evidenceShift,
  globalKeyFor,
  LEARNING_CONSTANTS,
  type ContractInputTransaction,
  type FeedbackEvent,
} from "./index";

const AS_OF_ISO = "2026-06-15";
const AS_OF_MS = Date.parse(`${AS_OF_ISO}T23:59:59Z`);
const DAY_MS = 86_400_000;

function makeTxn(
  id: string,
  date: string,
  amount: number,
  name: string,
  extra: Partial<ContractInputTransaction> = {},
): ContractInputTransaction {
  return {
    txnKey: `plaid:${id}`,
    source: "plaid",
    sourceConnectionId: "item-1",
    accountId: "acc-1",
    signedOutflowAmount: amount,
    currency: "EUR",
    date,
    pending: false,
    name,
    ...extra,
  };
}

describe("Closed-loop learning — Zero-PII gate (globalKeyFor)", () => {
  it("strips #suffixes and allows clean institutional/merchant keys", () => {
    expect(
      globalKeyFor({
        merchantKey: "tok:hetzner cloud#mref:1234",
        source: "detected",
        direction: "expense",
      }),
    ).toBe("tok:hetzner cloud");
    expect(
      globalKeyFor({
        merchantKey: "sepa:DE98ZZZ09999999999#amt:19.99",
        source: "detected",
        direction: "expense",
      }),
    ).toBe("sepa:DE98ZZZ09999999999");
  });

  it("blocks P2P rent (landlord names), income, manual, fac:*, split, and PII strings", () => {
    expect(
      globalKeyFor({
        merchantKey: "tok:max mustermann",
        source: "detected",
        direction: "expense",
        reasons: ["p2p_rent_candidate"],
      }),
    ).toBeNull();
    expect(
      globalKeyFor({
        merchantKey: "tok:acme salary",
        source: "detected",
        direction: "income",
      }),
    ).toBeNull();
    expect(
      globalKeyFor({
        merchantKey: "manual:gym:123",
        source: "manual",
        direction: "expense",
      }),
    ).toBeNull();
    expect(
      globalKeyFor({
        merchantKey: "fac:apple",
        source: "detected",
        direction: "expense",
      }),
    ).toBeNull();
    expect(
      globalKeyFor({
        merchantKey: "tok:spotify#split:1700000",
        source: "detected",
        direction: "expense",
      }),
    ).toBeNull();
    expect(
      globalKeyFor({
        merchantKey: "tok:landlord user@example.com",
        source: "detected",
        direction: "expense",
      }),
    ).toBeNull();
    expect(
      globalKeyFor({
        merchantKey: "tok:DE89370400440532013000",
        source: "detected",
        direction: "expense",
      }),
    ).toBeNull();
  });
});

describe("Closed-loop learning — k-anonymity, Sybil resistance & GDPR reversibility", () => {
  it("publishes nothing at 4 distinct users, publishes at 5, and caps 100 events from 1 user to 1 vote", () => {
    const fourUsers: FeedbackEvent[] = ["u1", "u2", "u3", "u4"].map((u) => ({
      userId: u,
      contractId: `c-${u}`,
      outcome: "confirm",
      globalKey: "tok:acme saas",
      direction: "expense",
      confidence: 0.6,
      baseConfidence: 0.6,
      createdAt: AS_OF_MS - 5 * DAY_MS,
    }));
    expect(aggregateGlobalMerchantPriors(fourUsers, AS_OF_MS)).toHaveLength(0);

    // 100 confirms from one user still counts as 1 distinct user -> unpublished
    const sybilFlood: FeedbackEvent[] = Array.from({ length: 100 }, (_, i) => ({
      userId: "attacker",
      contractId: `c-${i}`,
      outcome: "confirm",
      globalKey: "tok:acme saas",
      direction: "expense",
      confidence: 0.5,
      baseConfidence: 0.5,
      createdAt: AS_OF_MS - i * 1000,
    }));
    expect(aggregateGlobalMerchantPriors(sybilFlood, AS_OF_MS)).toHaveLength(0);

    // Adding a 5th distinct user crosses k=5 and publishes
    const fiveUsers: FeedbackEvent[] = [
      ...fourUsers,
      {
        userId: "u5",
        contractId: "c-u5",
        outcome: "confirm",
        globalKey: "tok:acme saas",
        direction: "expense",
        confidence: 0.6,
        baseConfidence: 0.6,
        createdAt: AS_OF_MS - 2 * DAY_MS,
      },
    ];
    const priors = aggregateGlobalMerchantPriors(fiveUsers, AS_OF_MS);
    expect(priors).toHaveLength(1);
    expect(priors[0].distinctUsers).toBe(5);
    expect(priors[0].confirm).toBeGreaterThan(4.9);
  });

  it("retracts dismissals cleanly on restore and removes erased user on refold", () => {
    const baseEvents: FeedbackEvent[] = ["u1", "u2", "u3", "u4", "u5"].map((u) => ({
      userId: u,
      contractId: `c-${u}`,
      outcome: "dismiss",
      globalKey: "tok:noisy shop",
      direction: "expense",
      confidence: 0.7,
      baseConfidence: 0.7,
      createdAt: AS_OF_MS - 10 * DAY_MS,
    }));

    // u5 restores -> drops active votes from 5 to 4 -> unpublished
    const withRestore: FeedbackEvent[] = [
      ...baseEvents,
      {
        userId: "u5",
        contractId: "c-u5",
        outcome: "restore",
        globalKey: "tok:noisy shop",
        direction: "expense",
        confidence: 0.7,
        baseConfidence: 0.7,
        createdAt: AS_OF_MS - 1 * DAY_MS,
      },
    ];
    expect(aggregateGlobalMerchantPriors(withRestore, AS_OF_MS)).toHaveLength(0);

    // GDPR erasure of u5 -> drops from 5 to 4 -> unpublished
    const afterGdpr = baseEvents.filter((e) => e.userId !== "u5");
    expect(aggregateGlobalMerchantPriors(afterGdpr, AS_OF_MS)).toHaveLength(0);
  });

  it("halves time-decayed weight at the global 365-day half-life", () => {
    const fresh = ["u1", "u2", "u3", "u4", "u5"].map((u) => ({
      userId: u,
      contractId: `c-${u}`,
      outcome: "confirm" as const,
      globalKey: "tok:decay test",
      direction: "expense" as const,
      confidence: 0.6,
      baseConfidence: 0.6,
      createdAt: AS_OF_MS,
    }));
    const aged = fresh.map((e) => ({
      ...e,
      createdAt: AS_OF_MS - LEARNING_CONSTANTS.GLOBAL_HALF_LIFE_DAYS * DAY_MS,
    }));
    const pFresh = aggregateGlobalMerchantPriors(fresh, AS_OF_MS)[0];
    const pAged = aggregateGlobalMerchantPriors(aged, AS_OF_MS)[0];
    expect(pAged.n).toBeCloseTo(pFresh.n / 2, 2);
  });
});

describe("Closed-loop learning — Bounds, anti-overfitting, review floor & split durability", () => {
  it("produces zero personal shift below N=3, excludes self-voting, and obeys strict bounds", () => {
    const twoClicks: FeedbackEvent[] = ["c1", "c2"].map((id) => ({
      contractId: id,
      outcome: "confirm",
      merchantKey: "tok:unknown saas",
      direction: "expense",
      category: "other",
      amountModel: "fixed",
      confidence: 0.6,
      baseConfidence: 0.6,
      createdAt: AS_OF_MS,
    }));

    const res2 = computeLearnedAdjustment({
      learning: { userFeedback: twoClicks, globalPriors: [] },
      merchantKey: "tok:unknown saas",
      direction: "expense",
      category: "other",
      amountModel: "fixed",
      sSem: 0.45,
      reasons: [],
      asOfMs: AS_OF_MS,
    });
    expect(res2.deltaUser).toBe(0);

    // With 3 clicks, if one is the current contractId, remaining N=2 -> still 0!
    const threeClicks: FeedbackEvent[] = [
      ...twoClicks,
      {
        contractId: "c3",
        outcome: "confirm",
        merchantKey: "tok:unknown saas",
        direction: "expense",
        category: "other",
        amountModel: "fixed",
        confidence: 0.6,
        baseConfidence: 0.6,
        createdAt: AS_OF_MS,
      },
    ];
    const selfExcluded = computeLearnedAdjustment({
      learning: { userFeedback: threeClicks, globalPriors: [] },
      merchantKey: "tok:unknown saas",
      direction: "expense",
      category: "other",
      amountModel: "fixed",
      sSem: 0.45,
      reasons: [],
      existingContractId: "c3",
      asOfMs: AS_OF_MS,
    });
    expect(selfExcluded.deltaUser).toBe(0);

    // Curated merchant (sSem >= 0.92) gets zero positive double-counting
    const curated = computeLearnedAdjustment({
      learning: { userFeedback: threeClicks, globalPriors: [] },
      merchantKey: "tok:unknown saas",
      direction: "expense",
      category: "other",
      amountModel: "fixed",
      sSem: 0.95,
      reasons: [],
      asOfMs: AS_OF_MS,
    });
    expect(curated.delta).toBeLessThanOrEqual(0);

    // Extreme evidence still strictly obeys bounds
    expect(evidenceShift(10000, 10000, 5000, 20)).toBeGreaterThan(0);
    const extreme = computeLearnedAdjustment({
      learning: {
        userFeedback: threeClicks,
        globalPriors: [
          {
            globalKey: "tok:unknown saas",
            direction: "expense",
            distinctUsers: 500,
            n: 500,
            confirm: 500,
            expected: 250,
            computedAt: AS_OF_MS,
          },
        ],
      },
      merchantKey: "tok:unknown saas",
      direction: "expense",
      category: "other",
      amountModel: "fixed",
      sSem: 0.45,
      reasons: [],
      asOfMs: AS_OF_MS,
    });
    expect(extreme.delta).toBeLessThanOrEqual(1.25 * (0.92 - 0.45) + 1e-6);
    expect(extreme.delta).toBeGreaterThan(0);
  });

  it("maintains exact baseline parity when learning is omitted and enforces review floor", () => {
    // 3 charges with slight amount variance -> near-threshold high/review stream
    const txns = [
      makeTxn("1", "2026-04-10", 29.0, "ObscureLocalTool"),
      makeTxn("2", "2026-05-12", 34.0, "ObscureLocalTool"),
      makeTxn("3", "2026-06-09", 26.0, "ObscureLocalTool"),
    ];

    const baseline = detectContracts({ transactions: txns, asOfIso: AS_OF_ISO });
    const withEmpty = detectContracts({
      transactions: txns,
      asOfIso: AS_OF_ISO,
      learning: { userFeedback: [], globalPriors: [] },
    });
    expect(withEmpty.contracts).toEqual(baseline.contracts);

    // Maximally negative community prior lowers confidence and enforces the review floor (never hidden to low)
    const baseKey = baseline.contracts[0].merchantKey.split("#")[0];
    const demoted = detectContracts({
      transactions: txns,
      asOfIso: AS_OF_ISO,
      learning: {
        userFeedback: [],
        globalPriors: [
          {
            globalKey: baseKey,
            direction: "expense",
            distinctUsers: 50,
            n: 50,
            confirm: 0,
            expected: 45,
            computedAt: AS_OF_MS,
          },
        ],
      },
    });
    expect(demoted.contracts).toHaveLength(1);
    expect(demoted.contracts[0].confidence).toBeLessThan(
      baseline.contracts[0].confidence,
    );
    expect(demoted.contracts[0].confidenceTier).toBe("review");
    expect(demoted.contracts[0].confidenceReasons).toContain(
      "learned_community_penalty",
    );
  });

  it("keeps split transactions durable across re-detection via pinnedTxnKeys", () => {
    const txns = [
      makeTxn("a1", "2026-03-05", 19.99, "Acme Cloud"),
      makeTxn("a2", "2026-04-05", 19.99, "Acme Cloud"),
      makeTxn("a3", "2026-05-05", 19.99, "Acme Cloud"),
      makeTxn("a4", "2026-06-05", 19.99, "Acme Cloud"),
    ];

    const afterSplit = detectContracts({
      transactions: txns,
      asOfIso: AS_OF_ISO,
      rules: [
        {
          kind: "split",
          merchantKeys: ["tok:acme cloud"],
          pinnedTxnKeys: ["plaid:a1", "plaid:a2"],
        },
      ],
    });
    expect(afterSplit.contracts).toHaveLength(1);
    const remainingKeys = afterSplit.contracts[0].transactions.map((t) => t.txnKey);
    expect(remainingKeys).not.toContain("plaid:a1");
    expect(remainingKeys).not.toContain("plaid:a2");
    expect(remainingKeys).toContain("plaid:a3");
    expect(remainingKeys).toContain("plaid:a4");
  });
});
