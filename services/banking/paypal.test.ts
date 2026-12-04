import { describe, expect, it } from "vitest";
import {
  MAX_PAYPAL_TRANSACTIONS_PER_WRITE,
  PAYPAL_SYNC_STALE_MS,
  chunkPaypalWrite,
  isPaypalSyncRunning,
  isValidPaypalBalance,
  isValidPaypalTransaction,
  paypalBalanceChanged,
  paypalLabel,
  paypalTransactionPatch,
  samePaypalTransaction,
  type PaypalTransactionRecord,
} from "./paypal";

const record: PaypalTransactionRecord = {
  paypalTransactionId: "1AB23456CD789012E",
  date: "2026-11-28",
  time: "09:12:44",
  gross: -10.99,
  fee: 0,
  net: -10.99,
  currency: "EUR",
  counterpartyName: "Spotify AB",
  status: "Completed",
};

describe("PayPal records", () => {
  it("accepts a well-formed record and rejects broken ones", () => {
    expect(isValidPaypalTransaction(record)).toBe(true);
    expect(isValidPaypalTransaction({ ...record, paypalTransactionId: "" })).toBe(false);
    expect(isValidPaypalTransaction({ ...record, date: "2026-13-01" })).toBe(false);
    expect(isValidPaypalTransaction({ ...record, currency: "eur" })).toBe(false);
    expect(isValidPaypalTransaction({ ...record, net: Number.NaN })).toBe(false);
    expect(isValidPaypalTransaction({ ...record, description: "x".repeat(301) })).toBe(false);
    expect(isValidPaypalBalance({ currency: "USD", balance: 1, asOf: "2026-12-01T10:00:00Z" })).toBe(true);
    expect(isValidPaypalBalance({ currency: "USD", balance: 1, asOf: "yesterday" })).toBe(false);
  });

  it("compares a stored row field by field, and patches dropped fields away", () => {
    const stored = { ...record, _id: "x", userId: "u" };
    expect(samePaypalTransaction(stored, record)).toBe(true);
    expect(samePaypalTransaction(stored, { ...record, status: "Refunded" })).toBe(false);
    const { counterpartyName: _dropped, ...withoutName } = record;
    expect(samePaypalTransaction(stored, withoutName)).toBe(false);
    const patch = paypalTransactionPatch(withoutName);
    expect("counterpartyName" in patch && patch.counterpartyName === undefined).toBe(true);
  });

  it("replaces a balance only with one at least as recent that differs", () => {
    const stored = { currentBalance: 100, asOf: "2026-12-01" };
    expect(paypalBalanceChanged(stored, { currency: "EUR", balance: 100, asOf: "2026-12-01" })).toBe(false);
    expect(paypalBalanceChanged(stored, { currency: "EUR", balance: 90, asOf: "2026-11-30" })).toBe(false);
    expect(paypalBalanceChanged(stored, { currency: "EUR", balance: 90, asOf: "2026-12-01" })).toBe(true);
    expect(paypalBalanceChanged(stored, { currency: "EUR", balance: 100, asOf: "2026-12-02" })).toBe(true);
  });

  it("stores a trimmed label, none when blank", () => {
    expect(paypalLabel("  Business  ")).toBe("Business");
    expect(paypalLabel("   ")).toBeUndefined();
    expect(paypalLabel("x".repeat(100))).toHaveLength(80);
  });

  it("splits a long write into calls the store accepts, balances last", () => {
    const many = Array.from({ length: 5 }, (_, i) => ({
      ...record,
      paypalTransactionId: `T${i}`,
    }));
    const balances = [{ currency: "EUR", balance: 10, asOf: "2026-11-28" }];
    const chunks = chunkPaypalWrite({ transactions: many, balances, replaceBalances: true }, 2);
    expect(chunks.map((c) => c.transactions.map((t) => t.paypalTransactionId))).toEqual([
      ["T0", "T1"],
      ["T2", "T3"],
      ["T4"],
    ]);
    // A complete balance list deletes nothing before the history is stored
    expect(chunks.slice(0, 2)).toEqual([
      { transactions: many.slice(0, 2), balances: [] },
      { transactions: many.slice(2, 4), balances: [] },
    ]);
    expect(chunks[2]).toEqual({ transactions: [many[4]], balances, replaceBalances: true });

    // Within the cap, or only balances: one call, unchanged
    const small = { transactions: many, balances };
    expect(chunkPaypalWrite(small)).toEqual([small]);
    expect(chunkPaypalWrite({ transactions: [], balances })).toEqual([{ transactions: [], balances }]);
    expect(MAX_PAYPAL_TRANSACTIONS_PER_WRITE).toBeLessThan(4096);
  });
});

describe("PayPal sync state", () => {
  it("counts a sync as running only while it keeps writing", () => {
    const now = Date.UTC(2026, 11, 4, 12, 0, 0);
    const syncing = (msAgo: number) => ({ status: "syncing", updatedAt: now - msAgo });
    expect(isPaypalSyncRunning(syncing(60_000), now)).toBe(true);
    // Left behind by an action Convex stopped: the connection may sync again
    expect(isPaypalSyncRunning(syncing(PAYPAL_SYNC_STALE_MS), now)).toBe(false);
    expect(isPaypalSyncRunning({ status: "active", updatedAt: now }, now)).toBe(false);
    expect(PAYPAL_SYNC_STALE_MS).toBeGreaterThan(10 * 60 * 1000);
  });
});
