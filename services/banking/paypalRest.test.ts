import { describe, expect, it } from "vitest";
import {
  PAYPAL_HISTORY_MS,
  PAYPAL_MAX_WINDOW_MS,
  PAYPAL_SYNC_OVERLAP_MS,
  PaypalHttpError,
  isPaypalResultTooLarge,
  mapPaypalBalances,
  mapPaypalTransaction,
  mapPaypalTransactions,
  parsePaypalApiCredentials,
  paypalApiFailure,
  paypalErrorName,
  paypalEventType,
  paypalSyncStart,
  paypalSyncWindows,
  splitPaypalWindow,
  type PaypalTransactionDetail,
} from "./paypalRest";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 4, 12, 30, 15, 250);

// Shaped like GET /v1/reporting/transactions (fields=all), values made up
const payment: PaypalTransactionDetail = {
  transaction_info: {
    transaction_id: "5TY05013RG002845M",
    transaction_event_code: "T0006",
    transaction_initiation_date: "2026-11-10T08:12:44+0000",
    transaction_updated_date: "2026-11-10T08:12:44+0000",
    transaction_amount: { currency_code: "EUR", value: "250.00" },
    fee_amount: { currency_code: "EUR", value: "-0.35" },
    transaction_status: "S",
    transaction_subject: "  Invoice   1001 ",
    paypal_reference_id: "8XK12345AB678901C",
    paypal_reference_id_type: "ODR",
  },
  payer_info: {
    payer_name: { alternate_full_name: "Max Müller" },
  },
};

describe("PayPal REST credentials", () => {
  it("reads the stored JSON and rejects anything else", () => {
    expect(parsePaypalApiCredentials('{"clientId":"id","clientSecret":"s"}')).toEqual({
      clientId: "id",
      clientSecret: "s",
      sandbox: false,
    });
    expect(
      parsePaypalApiCredentials('{"clientId":"id","clientSecret":"s","sandbox":true}')?.sandbox,
    ).toBe(true);
    expect(parsePaypalApiCredentials('{"clientId":"id"}')).toBeNull();
    expect(parsePaypalApiCredentials('{"clientId":"","clientSecret":"s"}')).toBeNull();
    expect(parsePaypalApiCredentials("not json")).toBeNull();
  });
});

describe("PayPal sync windows", () => {
  it("reads three years on the first sync, then from the last sync minus the overlap", () => {
    expect(paypalSyncStart(NOW)).toBe(NOW - PAYPAL_HISTORY_MS);
    const last = NOW - 2 * DAY;
    expect(paypalSyncStart(NOW, last)).toBe(last - PAYPAL_SYNC_OVERLAP_MS);
    // A connection not synced for years still stays inside PayPal's history
    expect(paypalSyncStart(NOW, NOW - 5 * 365 * DAY)).toBe(NOW - PAYPAL_HISTORY_MS);
    // A clock ahead of now never starts in the future
    expect(paypalSyncStart(NOW, NOW + 30 * DAY)).toBe(NOW);
    // A continued sync goes on at the cursor
    expect(paypalSyncStart(NOW, last, 0)).toBe(last);
  });

  it("splits a range into consecutive windows of at most 31 days, oldest first", () => {
    const windows = paypalSyncWindows(NOW - 70 * DAY, NOW);
    expect(windows).toHaveLength(3);
    expect(windows[0].start).toBe("2026-09-25T12:30:15Z");
    expect(windows[0].end).toBe(windows[1].start);
    expect(windows[2].end).toBe("2026-12-04T12:30:15Z");
    for (const w of windows) {
      expect(Date.parse(w.end) - Date.parse(w.start)).toBeLessThanOrEqual(PAYPAL_MAX_WINDOW_MS);
    }
  });

  it("covers three years in 36 windows and an empty range in none", () => {
    expect(paypalSyncWindows(paypalSyncStart(NOW), NOW)).toHaveLength(36);
    expect(paypalSyncWindows(NOW, NOW)).toEqual([]);
  });

  it("halves a window PayPal finds too large, down to an hour", () => {
    const [first, second] = splitPaypalWindow({
      start: "2026-11-01T00:00:00Z",
      end: "2026-11-03T00:00:00Z",
    })!;
    expect(first).toEqual({ start: "2026-11-01T00:00:00Z", end: "2026-11-02T00:00:00Z" });
    expect(second).toEqual({ start: "2026-11-02T00:00:00Z", end: "2026-11-03T00:00:00Z" });
    expect(
      splitPaypalWindow({ start: "2026-11-01T00:00:00Z", end: "2026-11-01T01:30:00Z" }),
    ).toBeNull();
  });
});

describe("PayPal REST balances", () => {
  it("maps each currency's total and available balance at PayPal's as_of_time", () => {
    const balances = mapPaypalBalances(
      {
        balances: [
          {
            currency: "EUR",
            primary: true,
            total_balance: { currency_code: "EUR", value: "646.16" },
            available_balance: { currency_code: "EUR", value: "600.00" },
            withheld_balance: { currency_code: "EUR", value: "46.16" },
          },
          {
            currency: "usd",
            total_balance: { currency_code: "USD", value: "-12.50" },
          },
          // Unreadable, and a second EUR entry: both left out
          { currency: "GBP", total_balance: { currency_code: "GBP", value: "n/a" } },
          { currency: "EUR", total_balance: { currency_code: "EUR", value: "1.00" } },
        ],
        as_of_time: "2026-12-04T10:00:00+0000",
        last_refresh_time: "2026-12-04T09:00:00Z",
      },
      "2026-12-04T12:30:15.000Z",
    );
    expect(balances).toEqual([
      { currency: "EUR", balance: 646.16, available: 600, asOf: "2026-12-04T10:00:00.000Z" },
      { currency: "USD", balance: -12.5, asOf: "2026-12-04T10:00:00.000Z" },
    ]);
  });

  it("falls back to the request time without an as_of_time", () => {
    const [eur] = mapPaypalBalances(
      { balances: [{ currency: "EUR", total_balance: { value: "1.00" } }] },
      "2026-12-04T12:30:15.000Z",
    );
    expect(eur.asOf).toBe("2026-12-04T12:30:15.000Z");
    expect(mapPaypalBalances({}, "2026-12-04T12:30:15.000Z")).toEqual([]);
  });
});

describe("PayPal REST transactions", () => {
  it("maps a payment with its fee, counterparty and subject", () => {
    expect(mapPaypalTransaction(payment)).toEqual({
      paypalTransactionId: "5TY05013RG002845M",
      date: "2026-11-10",
      time: "08:12:44",
      gross: 250,
      fee: -0.35,
      net: 249.65,
      currency: "EUR",
      counterpartyName: "Max Müller",
      type: "PayPal account-to-PayPal account payment",
      status: "S",
      balanceImpact: "credit",
      description: "Invoice 1001",
    });
  });

  it("stores the day and time in UTC, applying the offset PayPal writes", () => {
    const at = (date: string) =>
      mapPaypalTransaction({
        transaction_info: { ...payment.transaction_info, transaction_initiation_date: date },
      })!;
    // 00:30 in Berlin is the previous evening in UTC
    expect(at("2026-11-10T00:30:00+0100")).toMatchObject({ date: "2026-11-09", time: "23:30:00" });
    expect(at("2026-11-09T23:30:00+0000")).toMatchObject({ date: "2026-11-09", time: "23:30:00" });
    expect(at("2026-11-09T23:30:00Z")).toMatchObject({ date: "2026-11-09", time: "23:30:00" });
    expect(at("2026-11-09T18:30:00-0500")).toMatchObject({ date: "2026-11-09", time: "23:30:00" });
  });

  it("links a transaction reference, reads a pending debit and a memo authorization", () => {
    const refund = mapPaypalTransaction({
      transaction_info: {
        transaction_id: "9AB",
        transaction_event_code: "T1107",
        transaction_initiation_date: "2026-11-12T18:40:00+0000",
        transaction_amount: { currency_code: "EUR", value: "-10.99" },
        transaction_status: "P",
        paypal_reference_id: "5TY05013RG002845M",
        paypal_reference_id_type: "TXN",
      },
      payer_info: { payer_name: { given_name: "Ada", surname: "Lovelace" } },
    })!;
    expect(refund).toMatchObject({
      fee: 0,
      net: -10.99,
      type: "Reversal",
      status: "P",
      balanceImpact: "debit",
      referenceTransactionId: "5TY05013RG002845M",
      counterpartyName: "Ada Lovelace",
    });
    expect("description" in refund).toBe(false);

    const authorization = mapPaypalTransaction({
      transaction_info: {
        transaction_id: "AUTH1",
        transaction_event_code: "T1300",
        transaction_initiation_date: "2026-11-12T18:40:00+0000",
        transaction_amount: { currency_code: "EUR", value: "-50.00" },
      },
      cart_info: { item_details: [{ item_name: "Concert ticket" }] },
    })!;
    expect(authorization).toMatchObject({ balanceImpact: "memo", description: "Concert ticket" });
  });

  it("leaves out a detail without id, date, currency or readable amount", () => {
    const broken: PaypalTransactionDetail[] = [
      { transaction_info: { ...payment.transaction_info, transaction_id: "" } },
      { transaction_info: { ...payment.transaction_info, transaction_initiation_date: "yesterday" } },
      { transaction_info: { ...payment.transaction_info, transaction_amount: { value: "1.00" } } },
      { transaction_info: { ...payment.transaction_info, transaction_amount: { currency_code: "EUR", value: "1,00" } } },
      {},
    ];
    for (const detail of broken) expect(mapPaypalTransaction(detail)).toBeNull();
    expect(mapPaypalTransactions(broken)).toEqual({ transactions: [], skipped: 5 });
  });

  it("keeps the latest update of a transaction listed twice, oldest first", () => {
    const pending: PaypalTransactionDetail = {
      transaction_info: {
        ...payment.transaction_info,
        transaction_status: "P",
        transaction_updated_date: "2026-11-10T08:12:44+0000",
      },
    };
    const completed: PaypalTransactionDetail = {
      transaction_info: {
        ...payment.transaction_info,
        transaction_status: "S",
        transaction_updated_date: "2026-11-11T09:00:00+0000",
      },
    };
    const earlier: PaypalTransactionDetail = {
      transaction_info: {
        ...payment.transaction_info,
        transaction_id: "EARLIER",
        transaction_initiation_date: "2026-11-01T00:00:00+0000",
      },
    };
    const { transactions, skipped } = mapPaypalTransactions([completed, pending, earlier]);
    expect(skipped).toBe(0);
    expect(transactions.map((t) => [t.paypalTransactionId, t.status])).toEqual([
      ["EARLIER", "S"],
      ["5TY05013RG002845M", "S"],
    ]);
  });

  it("names an event code by its group, or keeps an unknown code", () => {
    expect(paypalEventType("T0200")).toBe("Currency conversion");
    expect(paypalEventType("t0400")).toBe("Bank withdrawal from PayPal account");
    expect(paypalEventType("T4242")).toBe("T4242");
    expect(paypalEventType(undefined)).toBeUndefined();
  });
});

describe("PayPal REST errors", () => {
  it("reads PayPal's error name, never the body text", () => {
    expect(paypalErrorName('{"name":"NOT_AUTHORIZED","message":"Authorization failed"}')).toBe(
      "NOT_AUTHORIZED",
    );
    expect(paypalErrorName('{"error":"invalid_client","error_description":"x"}')).toBe(
      "invalid_client",
    );
    expect(paypalErrorName('{"name":"has spaces in it"}')).toBeUndefined();
    expect(paypalErrorName("<html>")).toBeUndefined();
    const error = new PaypalHttpError(403, "NOT_AUTHORIZED", "/v1/reporting/transactions");
    expect(error.message).toBe("PayPal API 403 NOT_AUTHORIZED for /v1/reporting/transactions");
  });

  it("maps a failure to the connection's status and the user's message", () => {
    expect(paypalApiFailure(new PaypalHttpError(401, "invalid_client", "/v1/oauth2/token"))).toEqual({
      status: "needs_reauth",
      errorMessage: "paypalApiCredentialsRejected",
    });
    expect(paypalApiFailure(new PaypalHttpError(403, "NOT_AUTHORIZED", "/x"))).toEqual({
      status: "needs_reauth",
      errorMessage: "paypalApiTransactionSearchDisabled",
    });
    expect(paypalApiFailure(new PaypalHttpError(503, undefined, "/x"))).toEqual({
      status: "transient_error",
      errorMessage: "paypalApiUnavailable",
    });
    expect(paypalApiFailure(Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } })))
      .toMatchObject({ status: "transient_error" });
    expect(paypalApiFailure(new PaypalHttpError(400, "INVALID_REQUEST", "/x"))).toEqual({
      status: "error",
      errorMessage: "paypalApiSyncFailed",
    });
  });

  it("recognises a window with too many transactions", () => {
    expect(isPaypalResultTooLarge(new PaypalHttpError(400, "RESULTSET_TOO_LARGE", "/x"))).toBe(true);
    expect(isPaypalResultTooLarge(new PaypalHttpError(400, "INVALID_REQUEST", "/x"))).toBe(false);
  });
});
