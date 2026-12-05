import { describe, expect, it } from "vitest";
import {
  PAYPAL_MATCH_REACH_DAYS,
  addDays,
  isPaypalBankTransaction,
  matchPaypalTransactions,
  paypalMatchReadWindow,
  paypalRematchSpan,
  type BankLeg,
  type PaypalLeg,
} from "./paypalMatch";
import { bankTransactionRow } from "./transactionDisplay";

const bank = (over: Partial<BankLeg> = {}): BankLeg => ({
  id: "b1",
  date: "2026-11-10",
  amount: 10.99, // Plaid sign: money out
  currency: "EUR",
  name: "PayPal Europe S.a.r.l. et Cie S.C.A.",
  ...over,
});

const paypal = (over: Partial<PaypalLeg> = {}): PaypalLeg => ({
  id: "p1",
  connectionId: "c1",
  paypalTransactionId: "1AB23456CD789012E",
  date: "2026-11-10",
  net: -10.99,
  currency: "EUR",
  balanceImpact: "debit",
  ...over,
});

const match = (b: BankLeg[], p: PaypalLeg[]) =>
  Object.fromEntries(matchPaypalTransactions(b, p));

describe("isPaypalBankTransaction", () => {
  it("reads PayPal in the name or merchant, or its SEPA creditor id", () => {
    expect(isPaypalBankTransaction({ name: "PayPal Europe S.a.r.l." })).toBe(true);
    expect(isPaypalBankTransaction({ name: "Lastschrift", merchantName: "PAYPAL" })).toBe(true);
    expect(
      isPaypalBankTransaction({ name: "SEPA-Lastschrift Gläubiger-ID LU96 ZZZ0 0000 0000 0000 0000 58" }),
    ).toBe(true);
    expect(isPaypalBankTransaction({ name: "Gläubiger-ID lu96zzz0000000000000000058" })).toBe(true);
    expect(isPaypalBankTransaction({ name: "Supermarkt", merchantName: "REWE" })).toBe(false);
  });
});

describe("matchPaypalTransactions", () => {
  it("links a bank debit to the PayPal payment it funded, within three days", () => {
    expect(match([bank()], [paypal()])).toEqual({ b1: "p1" });
    expect(match([bank({ date: "2026-11-13" })], [paypal()])).toEqual({ b1: "p1" });
    expect(match([bank({ date: "2026-11-07" })], [paypal()])).toEqual({ b1: "p1" });
    expect(match([bank({ date: "2026-11-14" })], [paypal()])).toEqual({});
  });

  it("links a withdrawal to the bank, money in on the bank and out of PayPal", () => {
    expect(
      match([bank({ amount: -250 })], [paypal({ net: -250, balanceImpact: "debit" })]),
    ).toEqual({ b1: "p1" });
    // and a top-up from the bank, money out of the bank and into PayPal
    expect(match([bank({ amount: 50 })], [paypal({ net: 50, balanceImpact: "credit" })])).toEqual({
      b1: "p1",
    });
  });

  it("needs the same amount and currency, and skips memo rows", () => {
    expect(match([bank()], [paypal({ net: -11 })])).toEqual({});
    expect(match([bank()], [paypal({ currency: "USD" })])).toEqual({});
    expect(match([bank({ currency: "eur" })], [paypal()])).toEqual({ b1: "p1" });
    expect(match([bank()], [paypal({ balanceImpact: "memo" })])).toEqual({});
    expect(match([bank({ currency: undefined })], [paypal()])).toEqual({});
  });

  it("only links bank rows that name PayPal", () => {
    expect(match([bank({ name: "Spotify" })], [paypal()])).toEqual({});
  });

  it("prefers the payment over its funding deposit", () => {
    const payment = paypal();
    const deposit = paypal({
      id: "p2",
      paypalTransactionId: "9ZZ",
      net: 10.99,
      balanceImpact: "credit",
      referenceTransactionId: payment.paypalTransactionId,
    });
    expect(match([bank()], [deposit, payment])).toEqual({ b1: "p1" });
    // linked by reference only, a day apart
    expect(match([bank()], [{ ...deposit, date: "2026-11-11" }, payment])).toEqual({ b1: "p1" });
    // on the same day without a reference
    expect(
      match([bank()], [{ ...deposit, referenceTransactionId: undefined }, payment]),
    ).toEqual({ b1: "p1" });
    // a deposit in another connection is another candidate
    expect(
      match([bank()], [{ ...deposit, connectionId: "c2", referenceTransactionId: undefined }, payment]),
    ).toEqual({});
    // the deposit alone is the bank leg's counterpart
    expect(match([bank()], [deposit])).toEqual({ b1: "p2" });
  });

  describe("a purchase in another currency paid from the bank", () => {
    // PayPal books a deposit from the bank, a conversion EUR -> USD and the payment
    const deposit = paypal({
      id: "deposit",
      paypalTransactionId: "D",
      net: 18.5,
      balanceImpact: "credit",
      referenceTransactionId: "P",
      type: "Bank deposit into PayPal account",
    });
    const convEUR = paypal({
      id: "convEUR",
      paypalTransactionId: "CE",
      net: -18.5,
      referenceTransactionId: "P",
      type: "Currency conversion",
    });
    const convUSD = paypal({
      id: "convUSD",
      paypalTransactionId: "CU",
      net: 20,
      currency: "USD",
      balanceImpact: "credit",
      referenceTransactionId: "P",
      type: "Currency conversion",
    });
    const payment = paypal({
      id: "payment",
      paypalTransactionId: "P",
      net: -20,
      currency: "USD",
      type: "Express checkout payment",
    });
    const leg = bank({ amount: 18.5 });

    it("never links the bank leg to the conversion, but to the payment it funded", () => {
      expect(match([leg], [deposit, convEUR, convUSD, payment])).toEqual({ b1: "payment" });
    });

    it("knows the conversion by its CSV type, in English or German", () => {
      for (const type of ["General Currency Conversion", "Allgemeine Währungsumrechnung"]) {
        expect(
          match([leg], [deposit, { ...convEUR, type }, { ...convUSD, type }, payment]),
        ).toEqual({ b1: "payment" });
      }
    });

    it("knows the conversion by its other side under any other type", () => {
      const type = "Conversion de devise générale";
      expect(
        match([leg], [deposit, { ...convEUR, type }, { ...convUSD, type }, payment]),
      ).toEqual({ b1: "payment" });
      // a lone row of the bank leg's amount is still a candidate
      expect(match([leg], [{ ...convEUR, type }])).toEqual({ b1: "convEUR" });
    });

    it("keeps the deposit when the payment is not stored", () => {
      expect(match([leg], [deposit, convEUR, convUSD])).toEqual({ b1: "deposit" });
    });
  });

  it("leaves ambiguous rows unmatched", () => {
    // two PayPal payments of the amount
    expect(match([bank()], [paypal(), paypal({ id: "p2", paypalTransactionId: "X", date: "2026-11-12" })]))
      .toEqual({});
    // two bank legs for one PayPal payment
    expect(match([bank(), bank({ id: "b2", date: "2026-11-11" })], [paypal()])).toEqual({});
    // a bank leg whose only candidate another one also claims
    expect(
      match(
        [bank(), bank({ id: "b2", date: "2026-11-12" })],
        [paypal(), paypal({ id: "p2", paypalTransactionId: "X", date: "2026-11-15" })],
      ),
    ).toEqual({});
  });

  it("matches each pair once the amounts tell them apart", () => {
    expect(
      match(
        [bank(), bank({ id: "b2", amount: 25 })],
        [paypal(), paypal({ id: "p2", paypalTransactionId: "X", net: -25 })],
      ),
    ).toEqual({ b1: "p1", b2: "p2" });
  });
});

describe("recomputation windows", () => {
  it("spans the changed days plus the reach", () => {
    expect(paypalRematchSpan([])).toBeUndefined();
    expect(paypalRematchSpan(["2026-11-20", "2026-11-10", "bad"])).toEqual({
      from: addDays("2026-11-10", -PAYPAL_MATCH_REACH_DAYS),
      to: addDays("2026-11-20", PAYPAL_MATCH_REACH_DAYS),
    });
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("gives the same matches inside a window as over the whole history", () => {
    const day = (i: number) => addDays("2026-10-01", i);
    let matched = 0;
    // Deterministic mixes of competing rows over two months
    for (let mix = 1; mix <= 60; mix++) {
      let seed = mix;
      const rand = (n: number) => {
        seed = (seed * 1103515245 + 12345) % 2 ** 31;
        return seed % n;
      };
      const banks: BankLeg[] = Array.from({ length: 40 }, (_, i) => ({
        id: `b${i}`,
        date: day(rand(60)),
        amount: [10, 20][rand(2)] * (rand(4) === 0 ? -1 : 1),
        currency: "EUR",
        name: "PAYPAL",
      }));
      const paypals: PaypalLeg[] = Array.from({ length: 40 }, (_, i) => ({
        id: `p${i}`,
        connectionId: `c${rand(2)}`,
        paypalTransactionId: `t${i}`,
        date: day(rand(60)),
        net: [10, 20][rand(2)] * (rand(3) === 0 ? 1 : -1),
        currency: "EUR",
      }));
      const full = matchPaypalTransactions(banks, paypals);
      matched += full.size;

      for (const [from, to] of [
        [day(20), day(30)],
        [day(0), day(5)],
        [day(44), day(44)],
      ]) {
        const w = paypalMatchReadWindow(from, to);
        const local = matchPaypalTransactions(
          banks.filter((b) => b.date >= w.bankFrom && b.date <= w.bankTo),
          paypals.filter((p) => p.date >= w.paypalFrom && p.date <= w.paypalTo),
        );
        for (const b of banks.filter((b) => b.date >= from && b.date <= to)) {
          expect(local.get(b.id)).toBe(full.get(b.id));
        }
      }
    }
    expect(matched).toBeGreaterThan(0);
  });
});

describe("the bank leg as a row (bankTransactionRow)", () => {
  const leg = {
    _id: "txn1",
    date: "2026-11-10",
    name: "PayPal Europe S.a.r.l.",
    merchantName: "PayPal",
    amount: 10.99,
    currency: "EUR",
    pending: false,
    accountId: "acc1",
  };

  it("is a transfer named by the PayPal counterparty, the bank's name below", () => {
    expect(bankTransactionRow(leg, { counterpartyName: "Spotify AB", type: "Payment" })).toMatchObject({
      title: "Spotify AB",
      detail: "PayPal",
      amount: -10.99,
      paypalTransfer: true,
    });
    // a PayPal row without a name keeps the bank's
    expect(bankTransactionRow(leg, {})).toMatchObject({
      title: "PayPal",
      detail: "PayPal Europe S.a.r.l.",
      paypalTransfer: true,
    });
    // an unmatched bank row is no transfer
    expect(bankTransactionRow(leg).paypalTransfer).toBeUndefined();
  });
});
