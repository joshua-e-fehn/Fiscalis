/**
 * PayPal (ENG-328): a CSV import stores transactions and per-currency
 * balances through the one upsert, importing the same file again changes
 * nothing, the balances count as cash in net worth in the base currency,
 * and the transactions list merges them with the bank ones.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { computeNetWorth } from "../lib/netWorth";
import { MAX_PAYPAL_TRANSACTIONS_PER_WRITE } from "../../../services/banking/paypal";
import { parsePaypalCsv } from "../../../services/banking/paypalCsv";
import { INTRUDER, NOW, OWNER, newTest, type TestConvex } from "./setup.helpers";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

// A German activity export: two EUR payments, a conversion into USD
const EXPORT = [
  '"Datum";"Uhrzeit";"Zeitzone";"Name";"Typ";"Status";"Währung";"Brutto";"Entgelt";"Netto";"Absender E-Mail-Adresse";"Transaktionscode";"Zugehöriger Transaktionscode";"Guthaben";"Auswirkung auf Guthaben"',
  '"10.11.2026";"09:12:44";"MEZ";"Spotify AB";"Zahlung im Einzugsverfahren";"Abgeschlossen";"EUR";"-10,99";"0,00";"-10,99";"ich@example.org";"1AB23456CD789012E";"";"489,01";"Soll"',
  '"11.11.2026";"14:03:10";"MEZ";"Max Müller";"Zahlung von Privatkonto";"Abgeschlossen";"EUR";"250,00";"-0,35";"249,65";"max@example.org";"2BC34567DE890123F";"";"738,66";"Haben"',
  '"12.11.2026";"18:40:00";"MEZ";"";"Allgemeine Währungsumrechnung";"Abgeschlossen";"EUR";"-92,50";"0,00";"-92,50";"";"3CD45678EF901234G";"4DE56789FG012345H";"646,16";"Soll"',
  '"12.11.2026";"18:40:00";"MEZ";"";"Allgemeine Währungsumrechnung";"Abgeschlossen";"USD";"100,00";"0,00";"100,00";"";"5EF67890GH123456I";"4DE56789FG012345H";"100,00";"Haben"',
].join("\r\n");

const parsed = parsePaypalCsv(EXPORT)!;
const records = { transactions: parsed.transactions, balances: parsed.balances };

/** 1 EUR = 1.25 USD on the test day. */
async function seedUsdRate(t: TestConvex, unitsPerEur = 1.25, date = "2026-11-15") {
  await t.run((ctx) =>
    ctx.db.insert("fxRates", { date, currency: "USD", unitsPerEur, fetchedAt: NOW }),
  );
}

async function connect(t: TestConvex, userId = OWNER) {
  return await t
    .withIdentity({ subject: userId })
    .mutation(api.paypal.createCsvConnection, { label: "Privat", accountType: "personal" });
}

const rowsOf = (t: TestConvex, connectionId: Id<"paypalConnections">) =>
  t.run(async (ctx) => ({
    transactions: await ctx.db
      .query("paypalTransactions")
      .withIndex("by_connection_date", (q) => q.eq("connectionId", connectionId))
      .collect(),
    balances: await ctx.db
      .query("paypalBalances")
      .withIndex("by_connection", (q) => q.eq("connectionId", connectionId))
      .collect(),
  }));

describe("PayPal CSV import", () => {
  it("stores transactions and balances, and a re-import changes nothing", async () => {
    const t = newTest();
    await seedUsdRate(t);
    const connectionId = await connect(t);
    const owner = t.withIdentity({ subject: OWNER });

    const first = await owner.mutation(api.paypal.importCsv, { connectionId, ...records });
    expect(first).toEqual({ added: 4, updated: 0, unchanged: 0, balancesChanged: 2 });
    const stored = await rowsOf(t, connectionId);
    expect(stored.transactions).toHaveLength(4);
    expect(stored.transactions.find((r) => r.paypalTransactionId === "2BC34567DE890123F"))
      .toMatchObject({ gross: 250, fee: -0.35, net: 249.65, counterpartyName: "Max Müller", source: "csv" });
    expect(stored.balances.map((b) => [b.currency, b.currentBalance, b.valueInBaseCurrency])).toEqual(
      expect.arrayContaining([
        ["EUR", 646.16, 646.16],
        ["USD", 100, 80],
      ]),
    );

    const again = await owner.mutation(api.paypal.importCsv, { connectionId, ...records });
    expect(again).toEqual({ added: 0, updated: 0, unchanged: 4, balancesChanged: 0 });
    const after = await rowsOf(t, connectionId);
    expect(after.transactions).toEqual(stored.transactions);
    expect(after.balances).toEqual(stored.balances);
  });

  it("updates a changed transaction and never rolls a balance back to an older export", async () => {
    const t = newTest();
    const connectionId = await connect(t);
    const owner = t.withIdentity({ subject: OWNER });
    await owner.mutation(api.paypal.importCsv, { connectionId, ...records });

    const older = parsePaypalCsv(EXPORT.split("\r\n").slice(0, 2).join("\r\n"))!;
    const refunded = { ...older.transactions[0], status: "Erstattet" };
    const result = await owner.mutation(api.paypal.importCsv, {
      connectionId,
      transactions: [refunded],
      balances: older.balances,
    });
    expect(result).toMatchObject({ added: 0, updated: 1, balancesChanged: 0 });
    const { transactions, balances } = await rowsOf(t, connectionId);
    expect(transactions.find((r) => r.paypalTransactionId === refunded.paypalTransactionId)?.status)
      .toBe("Erstattet");
    expect(balances.find((b) => b.currency === "EUR")?.currentBalance).toBe(646.16);
  });

  it("rejects malformed records and other users' connections", async () => {
    const t = newTest();
    const connectionId = await connect(t);
    const owner = t.withIdentity({ subject: OWNER });
    await expect(
      owner.mutation(api.paypal.importCsv, {
        connectionId,
        transactions: [{ ...records.transactions[0], currency: "euro" }],
        balances: [],
      }),
    ).rejects.toThrow(/paypalCsvUnreadable/);
    await expect(
      owner.mutation(api.paypal.importCsv, {
        connectionId,
        transactions: [],
        balances: [records.balances[0], records.balances[0]],
      }),
    ).rejects.toThrow(/paypalCsvUnreadable/);
    await expect(
      t.withIdentity({ subject: INTRUDER }).mutation(api.paypal.importCsv, { connectionId, ...records }),
    ).rejects.toThrow(/connectionNotFound/);
    expect((await rowsOf(t, connectionId)).transactions).toEqual([]);
  });

  it("never returns the connection's secrets", async () => {
    const t = newTest();
    const connectionId = await connect(t);
    await t.run((ctx) => ctx.db.patch(connectionId, { credentials: "enc:secret", session: "enc:session" }));
    const owner = t.withIdentity({ subject: OWNER });
    const [listed] = await owner.query(api.paypal.listConnections, {});
    expect(listed).not.toHaveProperty("credentials");
    expect(listed).not.toHaveProperty("session");
    expect(await owner.query(api.paypal.getConnection, { connectionId })).not.toHaveProperty("credentials");
    expect(await t.withIdentity({ subject: INTRUDER }).query(api.paypal.listConnections, {})).toEqual([]);
  });
});

describe("PayPal balances in net worth", () => {
  it("count as cash, in the base currency at today's rate", async () => {
    const t = newTest();
    await seedUsdRate(t);
    const connectionId = await connect(t);
    await t.withIdentity({ subject: OWNER }).mutation(api.paypal.importCsv, { connectionId, ...records });

    const worth = await t.run((ctx) => computeNetWorth(ctx, OWNER));
    expect(worth.netWorth).toBeCloseTo(646.16 + 80, 2);
    expect(worth.byCategory.cash.bySource.paypal).toBeCloseTo(726.16, 2);
    // A CSV balance is the user's own upload: it does not age the figure
    expect(worth.asOf).toBeNull();

    // The dollar weakens: the stored balance is revalued, not re-imported
    await seedUsdRate(t, 2, "2026-11-16");
    expect((await t.run((ctx) => computeNetWorth(ctx, OWNER))).netWorth).toBeCloseTo(696.16, 2);

    const positions = (
      await t.withIdentity({ subject: OWNER }).query(api.portfolio.getUnifiedPositions, {
        provider: "paypal",
      })
    ).map((p) => [p.name, p.category, p.marketValue, p.currency]);
    expect(positions).toEqual([
      ["Privat (EUR)", "cash", 646.16, "EUR"],
      ["Privat (USD)", "cash", 100, "USD"],
    ]);
    expect(
      (await t.run((ctx) => computeNetWorth(ctx, INTRUDER))).netWorth,
    ).toBe(0);
  });

  it("stop counting when the connection is deleted, its rows purged", async () => {
    const t = newTest();
    const connectionId = await connect(t);
    const owner = t.withIdentity({ subject: OWNER });
    await owner.mutation(api.paypal.importCsv, { connectionId, ...records });
    await owner.mutation(api.paypal.deleteConnection, { connectionId });

    expect(await rowsOf(t, connectionId)).toEqual({ transactions: [], balances: [] });
    expect(await owner.query(api.paypal.listConnections, {})).toEqual([]);
    expect((await t.run((ctx) => computeNetWorth(ctx, OWNER))).netWorth).toBe(0);
  });
});

describe("the shared upsert", () => {
  it("writes the largest accepted call within Convex's real limits", async () => {
    // Each transaction is looked up by its own index range; Convex allows
    // 4,096 per function, which only transactionLimits enforces here
    const t = newTest({ transactionLimits: true });
    const connectionId = await connect(t);
    const owner = t.withIdentity({ subject: OWNER });
    const full = Array.from({ length: MAX_PAYPAL_TRANSACTIONS_PER_WRITE }, (_, i) => ({
      ...records.transactions[0],
      paypalTransactionId: `T${String(i).padStart(8, "0")}`,
    }));
    const write = { connectionId, transactions: full, balances: records.balances };
    expect(await owner.mutation(api.paypal.importCsv, write)).toMatchObject({ added: full.length });
    expect(await owner.mutation(api.paypal.importCsv, write)).toMatchObject({ unchanged: full.length });
    const refunded = full.map((tx) => ({ ...tx, status: "Refunded" }));
    expect(
      await t.mutation(internal.paypal.upsertPaypalData, { connectionId, transactions: refunded, balances: [] }),
    ).toMatchObject({ updated: full.length });
    await expect(
      owner.mutation(api.paypal.importCsv, {
        ...write,
        transactions: [...full, { ...full[0], paypalTransactionId: "ONE-TOO-MANY" }],
      }),
    ).rejects.toThrow(/paypalCsvTooManyRows/);
  }, 120_000);

  it("replaces the balance list when a synced source says it is complete", async () => {
    const t = newTest();
    const connectionId = await connect(t);
    await t.withIdentity({ subject: OWNER }).mutation(api.paypal.importCsv, { connectionId, ...records });
    const result = await t.mutation(internal.paypal.upsertPaypalData, {
      connectionId,
      transactions: [],
      balances: [{ currency: "EUR", balance: 700, asOf: "2026-11-15T12:00:00Z" }],
      replaceBalances: true,
    });
    expect(result.balancesChanged).toBe(2);
    expect((await rowsOf(t, connectionId)).balances.map((b) => [b.currency, b.currentBalance]))
      .toEqual([["EUR", 700]]);
  });
});

describe("the transactions list (banking.listTransactions)", () => {
  /** Bank rows on both sides of the PayPal ones (10–12 Nov). */
  async function seedBank(t: TestConvex) {
    await t.run(async (ctx) => {
      for (const [i, [date, name, amount]] of (
        [
          ["2026-11-09", "Miete", 1150],
          ["2026-11-11", "Supermarkt", 86.35],
          ["2026-11-13", "Gehalt", -3400],
        ] as const
      ).entries()) {
        await ctx.db.insert("plaidTransactions", {
          userId: OWNER,
          accountId: "acc-owner",
          plaidTransactionId: `bank-${i}`,
          amount,
          currency: "EUR",
          date,
          name,
          pending: false,
          syncedAt: NOW,
        });
      }
    });
  }

  const firstPage = (numItems: number) => ({ paginationOpts: { numItems, cursor: null } });

  it("merges bank and PayPal rows by date, page after page", async () => {
    const t = newTest();
    await seedBank(t);
    const connectionId = await connect(t);
    const owner = t.withIdentity({ subject: OWNER });
    await owner.mutation(api.paypal.importCsv, { connectionId, ...records });

    const all = await owner.query(api.banking.listTransactions, firstPage(20));
    expect(all.page.map((r) => [r.date, r.source, r.title])).toEqual([
      ["2026-11-13", "bank", "Gehalt"],
      ["2026-11-12", "paypal", "Allgemeine Währungsumrechnung"],
      ["2026-11-12", "paypal", "Allgemeine Währungsumrechnung"],
      ["2026-11-11", "paypal", "Max Müller"],
      ["2026-11-11", "bank", "Supermarkt"],
      ["2026-11-10", "paypal", "Spotify AB"],
      ["2026-11-09", "bank", "Miete"],
    ]);
    expect(all.page.find((r) => r.title === "Max Müller")).toMatchObject({
      amount: 249.65,
      fee: -0.35,
      currency: "EUR",
      connectionId,
    });
    expect(all.page.find((r) => r.title === "Gehalt")?.amount).toBe(3400);

    // Pages of three cover the list once, in the same order
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const page: { page: { id: string }[]; isDone: boolean; continueCursor: string } =
        await owner.query(api.banking.listTransactions, {
          paginationOpts: { numItems: 3, cursor },
        });
      seen.push(...page.page.map((r) => r.id));
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    expect(seen).toEqual(all.page.map((r) => r.id));

    const ranged = await owner.query(api.banking.listTransactions, {
      ...firstPage(20),
      startDate: "2026-11-11",
      endDate: "2026-11-11",
    });
    expect(ranged.page.map((r) => r.title).sort()).toEqual(["Max Müller", "Supermarkt"]);
  });

  it("filters to one PayPal connection and searches it", async () => {
    const t = newTest();
    await seedBank(t);
    const connectionId = await connect(t);
    const owner = t.withIdentity({ subject: OWNER });
    await owner.mutation(api.paypal.importCsv, { connectionId, ...records });

    const paypal = await owner.query(api.banking.listTransactions, {
      ...firstPage(20),
      paypalConnectionId: connectionId,
    });
    expect(paypal.page).toHaveLength(4);
    expect(paypal.page.every((r) => r.source === "paypal")).toBe(true);

    const found = await owner.query(api.banking.listTransactions, {
      ...firstPage(20),
      paypalConnectionId: connectionId,
      search: "spotify",
    });
    expect(found.page.map((r) => r.title)).toEqual(["Spotify AB"]);

    const intruder = await t
      .withIdentity({ subject: INTRUDER })
      .query(api.banking.listTransactions, { ...firstPage(20), paypalConnectionId: connectionId });
    expect(intruder.page).toEqual([]);
  });
});
