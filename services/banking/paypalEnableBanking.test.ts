import { createSign, createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ENABLE_BANKING_CONSENT_MS,
  EnableBankingHttpError,
  enableBankingAllowedUserIds,
  enableBankingAuthRequest,
  enableBankingAuthUrl,
  enableBankingConfig,
  enableBankingDateFrom,
  enableBankingErrorCode,
  enableBankingFailure,
  enableBankingJwt,
  enableBankingPrivateKey,
  isEnableBankingCountry,
  mapEnableBankingBalances,
  mapEnableBankingSession,
  mapEnableBankingTransactions,
  parseEnableBankingSession,
  type EnableBankingTransaction,
} from "./paypalEnableBanking";

const NOW = Date.UTC(2026, 11, 4, 12);
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const fromBase64Url = (part: string) =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;

describe("Enable Banking gate", () => {
  const env = {
    ENABLE_BANKING_ALLOWED_USER_IDS: " user_a, ,user_b ",
    ENABLE_BANKING_APP_ID: "cf589be3-3755-465b-a8df-a90a16a31403",
    ENABLE_BANKING_PRIVATE_KEY: privateKey,
  };

  it("reads the allowlist as a comma list", () => {
    expect(enableBankingAllowedUserIds(env.ENABLE_BANKING_ALLOWED_USER_IDS)).toEqual([
      "user_a",
      "user_b",
    ]);
    expect(enableBankingAllowedUserIds(undefined)).toEqual([]);
  });

  it("opens only for listed users with an app id and a key", () => {
    expect(enableBankingConfig(env, "user_b")).toEqual({
      appId: env.ENABLE_BANKING_APP_ID,
      privateKey: `${privateKey.trim()}\n`,
    });
    expect(enableBankingConfig(env, "user_c")).toBeNull();
    expect(enableBankingConfig(env, null)).toBeNull();
    expect(enableBankingConfig({ ...env, ENABLE_BANKING_APP_ID: "" }, "user_a")).toBeNull();
    expect(enableBankingConfig({ ...env, ENABLE_BANKING_PRIVATE_KEY: "nope" }, "user_a")).toBeNull();
  });

  it("accepts the key as PEM, PEM with escaped line breaks, or base64 PEM", () => {
    const expected = `${privateKey.trim()}\n`;
    expect(enableBankingPrivateKey(privateKey)).toBe(expected);
    expect(enableBankingPrivateKey(privateKey.trim().replace(/\n/g, "\\n"))).toBe(expected);
    expect(enableBankingPrivateKey(Buffer.from(privateKey).toString("base64"))).toBe(expected);
    expect(enableBankingPrivateKey("-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----")).toBeNull();
    expect(enableBankingPrivateKey(undefined)).toBeNull();
  });

  it("knows the EEA countries PayPal is listed in, not the UK or the US", () => {
    expect(isEnableBankingCountry("DE")).toBe(true);
    expect(isEnableBankingCountry("NO")).toBe(true);
    expect(isEnableBankingCountry("GB")).toBe(false);
    expect(isEnableBankingCountry("US")).toBe(false);
  });
});

describe("enableBankingJwt", () => {
  it("signs the documented header and body with RS256", () => {
    const sign = (input: string) => createSign("RSA-SHA256").update(input).sign(privateKey);
    const jwt = enableBankingJwt("app-1", NOW, sign);
    const [header, body, signature] = jwt.split(".");
    expect(fromBase64Url(header)).toEqual({ typ: "JWT", alg: "RS256", kid: "app-1" });
    expect(fromBase64Url(body)).toEqual({
      iss: "enablebanking.com",
      aud: "api.enablebanking.com",
      iat: NOW / 1000,
      exp: NOW / 1000 + 3600,
    });
    expect(signature).not.toMatch(/[+/=]/);
    const valid = createVerify("RSA-SHA256")
      .update(`${header}.${body}`)
      .verify(publicKey, Buffer.from(signature, "base64url"));
    expect(valid).toBe(true);
  });

  it("never asks for more than 24 hours", () => {
    const jwt = enableBankingJwt("app-1", NOW, () => new Uint8Array([1]), 3 * 86400);
    const body = fromBase64Url(jwt.split(".")[1]);
    expect(Number(body.exp) - Number(body.iat)).toBe(86400);
  });
});

describe("authorization and session", () => {
  it("asks PayPal in the chosen country for 180 days", () => {
    const body = enableBankingAuthRequest({
      country: "AT",
      psuType: "personal",
      state: "s-1",
      redirectUrl: "https://fiscalis.dev/integrations/paypal/callback",
      nowMs: NOW,
      language: "de",
    });
    expect(body).toEqual({
      access: { valid_until: new Date(NOW + ENABLE_BANKING_CONSENT_MS).toISOString().replace("Z", "+00:00") },
      aspsp: { name: "PayPal", country: "AT" },
      state: "s-1",
      redirect_url: "https://fiscalis.dev/integrations/paypal/callback",
      psu_type: "personal",
      language: "de",
    });
    expect(Date.parse(body.access.valid_until) - NOW).toBeLessThanOrEqual(180 * 86400_000);
  });

  it("only follows an https redirect", () => {
    expect(enableBankingAuthUrl({ url: "https://auth.enablebanking.com/ais/start?sessionid=1" })).toBe(
      "https://auth.enablebanking.com/ais/start?sessionid=1",
    );
    expect(enableBankingAuthUrl({ url: "javascript:alert(1)" })).toBeNull();
    expect(enableBankingAuthUrl({})).toBeNull();
  });

  it("keeps the session id, the account uids and the end of consent only", () => {
    const mapped = mapEnableBankingSession(
      {
        session_id: "sess-1",
        accounts: [
          { uid: "acc-1", account_id: { iban: "DE00123" }, name: "Max" },
          { uid: "acc-1" },
          { uid: "acc-2" },
        ],
        access: { valid_until: "2027-06-02T12:00:00.000000+00:00" },
      },
      0,
    );
    expect(mapped).toEqual({
      session: { sessionId: "sess-1", accounts: ["acc-1", "acc-2"] },
      consentExpiresAt: Date.parse("2027-06-02T12:00:00Z"),
    });
    expect(mapEnableBankingSession({ session_id: "s", accounts: [] }, 42)?.consentExpiresAt).toBe(42);
    expect(mapEnableBankingSession({ accounts: [] }, 42)).toBeNull();
  });

  it("reads a stored session back", () => {
    expect(parseEnableBankingSession('{"sessionId":"s","accounts":["a",1]}')).toEqual({
      sessionId: "s",
      accounts: ["a"],
    });
    expect(parseEnableBankingSession("{}")).toBeNull();
    expect(parseEnableBankingSession("not json")).toBeNull();
  });

  it("reads the last 90 days, today included", () => {
    expect(enableBankingDateFrom(NOW)).toBe("2026-09-06");
  });
});

describe("mapEnableBankingBalances", () => {
  const AS_OF = "2026-12-04T12:00:00.000Z";

  it("prefers the booked balance and keeps the available part", () => {
    const records = mapEnableBankingBalances(
      [
        {
          balances: [
            { balance_type: "ITAV", balance_amount: { currency: "EUR", amount: "90.00" } },
            { balance_type: "CLBD", balance_amount: { currency: "eur", amount: "100.50" } },
            { balance_type: "XPCD", balance_amount: { currency: "EUR", amount: "95.00" } },
          ],
        },
      ],
      AS_OF,
    );
    expect(records).toEqual([{ currency: "EUR", balance: 100.5, available: 90, asOf: AS_OF }]);
  });

  it("takes another type when none is preferred, and adds accounts in one currency", () => {
    const records = mapEnableBankingBalances(
      [
        { balances: [{ balance_type: "OTHR", balance_amount: { currency: "USD", amount: "10.10" } }] },
        { balances: [{ balance_type: "ITBD", balance_amount: { currency: "USD", amount: "-0.10" } }] },
        { balances: [{ balance_type: "CLBD", balance_amount: { currency: "EUR", amount: "1" } }] },
        { balances: [{ balance_type: "CLBD", balance_amount: { currency: "EUR", amount: "n/a" } }] },
      ],
      AS_OF,
    );
    expect(records).toEqual([
      { currency: "EUR", balance: 1, asOf: AS_OF },
      { currency: "USD", balance: 10, asOf: AS_OF },
    ]);
  });

  it("adds the available part the same way whatever the order of the accounts", () => {
    const withoutAvailable = {
      balances: [{ balance_type: "CLBD", balance_amount: { currency: "EUR", amount: "100" } }],
    };
    const withAvailable = {
      balances: [
        { balance_type: "CLBD", balance_amount: { currency: "EUR", amount: "50" } },
        { balance_type: "ITAV", balance_amount: { currency: "EUR", amount: "40" } },
      ],
    };
    const expected = [{ currency: "EUR", balance: 150, available: 140, asOf: AS_OF }];
    expect(mapEnableBankingBalances([withoutAvailable, withAvailable], AS_OF)).toEqual(expected);
    expect(mapEnableBankingBalances([withAvailable, withoutAvailable], AS_OF)).toEqual(expected);
  });
});

describe("mapEnableBankingTransactions", () => {
  const payment: EnableBankingTransaction = {
    entry_reference: "1AB23456CD789012E",
    transaction_amount: { currency: "EUR", amount: "25.99" },
    creditor: { name: "Coffee Shop" },
    debtor: { name: "Max Müller" },
    bank_transaction_code: { description: "Express Checkout Payment" },
    credit_debit_indicator: "DBIT",
    status: "BOOK",
    booking_date: "2026-11-20",
    value_date: "2026-11-21",
    remittance_information: ["Order", " 1001 "],
  };

  it("signs by the indicator and names the other side", () => {
    const { transactions, skipped } = mapEnableBankingTransactions([
      payment,
      {
        entry_reference: "9ZZ",
        transaction_amount: { currency: "EUR", amount: "10" },
        creditor: { name: "Max Müller" },
        debtor: { name: "Erika" },
        credit_debit_indicator: "CRDT",
        status: "PDNG",
        transaction_date: "2026-11-01",
        note: "Thanks",
      },
    ]);
    expect(skipped).toBe(0);
    expect(transactions).toEqual([
      {
        paypalTransactionId: "9ZZ",
        date: "2026-11-01",
        gross: 10,
        fee: 0,
        net: 10,
        currency: "EUR",
        counterpartyName: "Erika",
        status: "PDNG",
        balanceImpact: "credit",
        description: "Thanks",
      },
      {
        paypalTransactionId: "1AB23456CD789012E",
        date: "2026-11-20",
        gross: -25.99,
        fee: 0,
        net: -25.99,
        currency: "EUR",
        counterpartyName: "Coffee Shop",
        type: "Express Checkout Payment",
        status: "BOOK",
        balanceImpact: "debit",
        description: "Order 1001",
      },
    ]);
  });

  it("keeps the amount's own sign when the indicator is missing", () => {
    const { transactions } = mapEnableBankingTransactions([
      {
        ...payment,
        credit_debit_indicator: undefined,
        transaction_amount: { currency: "EUR", amount: "-5.00" },
      },
    ]);
    expect(transactions[0]).toMatchObject({
      net: -5,
      balanceImpact: "debit",
      counterpartyName: "Coffee Shop",
    });
  });

  it("treats cancelled and rejected transactions as memo", () => {
    const { transactions } = mapEnableBankingTransactions([{ ...payment, status: "RJCT" }]);
    expect(transactions[0].balanceImpact).toBe("memo");
  });

  it("gives a booked transaction without a reference a stable id, numbered when repeated", () => {
    const { entry_reference: _ref, ...bare } = payment;
    const first = mapEnableBankingTransactions([bare, bare]);
    const again = mapEnableBankingTransactions([bare, bare]);
    expect(first.transactions.map((t) => t.paypalTransactionId)).toEqual(
      again.transactions.map((t) => t.paypalTransactionId),
    );
    const [a, b] = first.transactions.map((t) => t.paypalTransactionId);
    expect(a).toMatch(/^EB-[0-9a-f]{14}$/);
    expect(b).toBe(`${a}-2`);
  });

  it("leaves out unreadable rows and pending ones without a reference", () => {
    const { entry_reference: _ref, ...bare } = payment;
    const { transactions, skipped } = mapEnableBankingTransactions([
      { ...bare, status: "PDNG" },
      { ...payment, booking_date: null, value_date: "bad", transaction_date: undefined },
      { ...payment, transaction_amount: { currency: "EUR", amount: "" } },
      { ...payment, transaction_amount: { currency: "EURO", amount: "1" } },
    ]);
    expect(transactions).toEqual([]);
    expect(skipped).toBe(4);
  });

  it("keeps the last occurrence of an id", () => {
    const { transactions } = mapEnableBankingTransactions([
      { ...payment, status: "PDNG" },
      payment,
    ]);
    expect(transactions.map((t) => t.status)).toEqual(["BOOK"]);
  });
});

describe("enableBankingFailure", () => {
  it("asks to reconnect on 401 and an ended session", () => {
    expect(enableBankingFailure(new EnableBankingHttpError(401, undefined, "/x"))).toEqual({
      status: "needs_reauth",
      errorMessage: "paypalConsentExpired",
    });
    expect(enableBankingFailure(new EnableBankingHttpError(422, "EXPIRED_SESSION", "/x")).status).toBe(
      "needs_reauth",
    );
  });

  it("retries a busy bank or a network failure", () => {
    for (const error of [
      new EnableBankingHttpError(400, "ASPSP_TIMEOUT", "/x"),
      new EnableBankingHttpError(503, undefined, "/x"),
      Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } }),
    ]) {
      expect(enableBankingFailure(error)).toEqual({
        status: "transient_error",
        errorMessage: "enableBankingUnavailable",
      });
    }
  });

  it("reports anything else as a failed sync", () => {
    expect(enableBankingFailure(new EnableBankingHttpError(400, "WRONG_REQUEST_PARAMETERS", "/x"))).toEqual({
      status: "error",
      errorMessage: "enableBankingSyncFailed",
    });
  });

  it("reads only the error code of a body, never its text", () => {
    expect(enableBankingErrorCode('{"message":"Session is expired","error":"EXPIRED_SESSION"}')).toBe(
      "EXPIRED_SESSION",
    );
    expect(enableBankingErrorCode('{"error":"secret text here"}')).toBeUndefined();
    expect(enableBankingErrorCode("<html>")).toBeUndefined();
    const error = new EnableBankingHttpError(401, "EXPIRED_SESSION", "/accounts/x/balances");
    expect(error.message).toBe("Enable Banking API 401 EXPIRED_SESSION for /accounts/x/balances");
  });
});
