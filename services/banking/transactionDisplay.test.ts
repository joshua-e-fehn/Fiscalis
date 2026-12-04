import { describe, expect, it } from "vitest";
import {
  bankTransactionRow,
  isPaypalPending,
  normalizeDateRange,
  paypalTransactionRow,
  rowDirection,
  signedTransactionAmount,
  transactionCurrency,
} from "./transactionDisplay";

describe("signedTransactionAmount / rowDirection", () => {
  it("reads a positive Plaid amount as money out", () => {
    expect(signedTransactionAmount(12.5)).toBe(-12.5);
    expect(rowDirection(signedTransactionAmount(12.5))).toBe("debit");
  });

  it("reads a negative Plaid amount as money in", () => {
    expect(signedTransactionAmount(-2000)).toBe(2000);
    expect(rowDirection(signedTransactionAmount(-2000))).toBe("credit");
  });

  it("keeps zero unsigned and reads it as money in", () => {
    expect(Object.is(signedTransactionAmount(0), 0)).toBe(true);
    expect(rowDirection(signedTransactionAmount(0))).toBe("credit");
  });
});

describe("transactionCurrency", () => {
  it("prefers the transaction, then the account, then XXX", () => {
    expect(transactionCurrency("USD", "EUR")).toBe("USD");
    expect(transactionCurrency(undefined, "EUR")).toBe("EUR");
    expect(transactionCurrency(undefined, undefined)).toBe("XXX");
  });
});

describe("normalizeDateRange", () => {
  it("drops empty or malformed bounds", () => {
    expect(normalizeDateRange("", "2026-13")).toEqual({
      startDate: undefined,
      endDate: undefined,
    });
  });

  it("swaps a reversed range", () => {
    expect(normalizeDateRange("2026-11-10", "2026-11-01")).toEqual({
      startDate: "2026-11-01",
      endDate: "2026-11-10",
    });
  });
});

describe("bankTransactionRow", () => {
  const plaid = {
    _id: "txn1",
    date: "2026-11-10",
    name: "SPOTIFY P1234 STOCKHOLM",
    amount: 10.99,
    currency: "EUR",
    pending: false,
    accountId: "acc1",
  };

  it("signs the amount from the user's side and keeps the bank's text", () => {
    expect(bankTransactionRow({ ...plaid, merchantName: "Spotify" })).toEqual({
      id: "txn1",
      source: "bank",
      date: "2026-11-10",
      title: "Spotify",
      detail: "SPOTIFY P1234 STOCKHOLM",
      amount: -10.99,
      currency: "EUR",
      pending: false,
      accountId: "acc1",
    });
  });

  it("shows the bank's text alone when there is no merchant", () => {
    const row = bankTransactionRow(plaid);
    expect(row.title).toBe("SPOTIFY P1234 STOCKHOLM");
    expect(row.detail).toBeUndefined();
  });
});

describe("paypalTransactionRow", () => {
  const paypal = {
    _id: "pp1",
    connectionId: "conn1",
    date: "2026-11-11",
    gross: 250,
    fee: -0.35,
    net: 249.65,
    currency: "EUR",
    counterpartyName: "Max Müller",
    type: "Zahlung von Privatkonto",
    status: "Abgeschlossen",
  };

  it("lists the net amount, the counterparty and the fee", () => {
    expect(paypalTransactionRow(paypal)).toEqual({
      id: "pp1",
      source: "paypal",
      date: "2026-11-11",
      title: "Max Müller",
      detail: "Zahlung von Privatkonto",
      amount: 249.65,
      currency: "EUR",
      pending: false,
      connectionId: "conn1",
      fee: -0.35,
    });
  });

  it("prefers the item title as detail and leaves out a zero fee", () => {
    const row = paypalTransactionRow({ ...paypal, fee: 0, net: 250, description: "Concert ticket" });
    expect(row.detail).toBe("Concert ticket");
    expect(row.fee).toBeUndefined();
  });

  it("names a row without counterparty by its description or type", () => {
    const row = paypalTransactionRow({
      ...paypal,
      counterpartyName: undefined,
      type: "Allgemeine Währungsumrechnung",
    });
    expect(row.title).toBe("Allgemeine Währungsumrechnung");
    expect(row.detail).toBeUndefined();
  });

  it("reads pending in every source's vocabulary", () => {
    for (const status of ["Pending", "Ausstehend", "P", "PDNG", " en attente "]) {
      expect(isPaypalPending(status)).toBe(true);
    }
    for (const status of ["Completed", "Abgeschlossen", "S", "BOOK", undefined]) {
      expect(isPaypalPending(status)).toBe(false);
    }
  });
});
