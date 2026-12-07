import { describe, expect, it } from "vitest";
import { bankCashLabel, brokerPositionCashLabel } from "./cashHoldingLabels";

describe("cash holding labels", () => {
  it("keeps a useful savings account nickname", () => {
    expect(bankCashLabel({ name: "Emergency fund", officialName: "Savings", currency: "EUR" }, "Bank account")).toBe("Emergency fund");
  });

  it("uses a useful official name in preference to a currency-only provider label", () => {
    expect(bankCashLabel({ name: "EUR", officialName: "Instant Access Saver", currency: "EUR" }, "Bank account")).toBe("Instant Access Saver (EUR)");
  });

  it("falls back to the localized account type, masked identifier and currency", () => {
    expect(bankCashLabel({ name: " EUR ", officialName: "eur", currency: "EUR", mask: "1234" }, "Savings account")).toBe("Savings account ••••1234 (EUR)");
  });

  it("distinguishes matching currency positions using their source account", () => {
    const position = { name: "USD", symbol: "USD" };
    expect(brokerPositionCashLabel({ ...position, accountName: "Trading" }, "Cash position")).toBe("Trading (USD)");
    expect(brokerPositionCashLabel({ ...position, accountName: "Reserve" }, "Cash position")).toBe("Reserve (USD)");
  });

  it("keeps distinct wallet names when two currency positions share the same provider account", () => {
    const wallet = { symbol: "USD", accountName: "Personal" };
    expect(brokerPositionCashLabel({ ...wallet, name: "USD Wallet" }, "Currency balance")).toBe("Personal • USD Wallet");
    expect(brokerPositionCashLabel({ ...wallet, name: "Cash Plus" }, "Currency balance")).toBe("Personal • Cash Plus (USD)");
  });

  it("uses a useful provider position name or localized fallback when no account label is known", () => {
    expect(brokerPositionCashLabel({ name: "US Dollar Wallet", symbol: "USD" }, "Cash position")).toBe("US Dollar Wallet (USD)");
    expect(brokerPositionCashLabel({ name: "USD", symbol: "USD" }, "Cash position")).toBe("Cash position (USD)");
  });
});
