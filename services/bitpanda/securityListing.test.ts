import { describe, expect, it } from "vitest";

import {
  bitpandaListing,
  bitpandaListingTicker,
  isBitpandaListing,
  needsListing,
  withListing,
} from "./securityListing";
import { normalizeHoldings } from "./normalize";
import { classifyBitpandaPosition } from "../classification/engine";

/** 2026-12-04, the last Xetra close before the ENG-341 report */
const MARKET_TIME_S = 1_796_402_159;
const NOW = MARKET_TIME_S * 1000 + 86_400_000;

/** Yahoo's chart response for IS3N.DE, as read on 2026-12-05 (trimmed). */
const is3nChart = (meta: Record<string, unknown> = {}) => ({
  chart: {
    result: [
      {
        meta: {
          symbol: "IS3N.DE",
          currency: "EUR",
          regularMarketPrice: 44.883,
          regularMarketTime: MARKET_TIME_S,
          instrumentType: "ETF",
          longName: "iShares Core MSCI EM IMI UCITS ETF USD (Acc)",
          shortName: "iShs Core MSCI EM IMI U.ETF   R",
          exchangeName: "GER",
          ...meta,
        },
      },
    ],
  },
});

/** IS3N as the sync normalizes it: under a stock key, off the ticker. */
const is3nWallets = {
  data: {
    attributes: {
      security: {
        attributes: {
          wallets: [
            {
              attributes: {
                cryptocoin_symbol: "IS3N",
                balance: "1.11694404",
                name: "IS3N Wallet",
              },
            },
          ],
        },
      },
    },
  },
};

describe("bitpandaListing", () => {
  it("reads the Xetra ETF listing of a symbol", () => {
    expect(bitpandaListingTicker("is3n")).toBe("IS3N.DE");
    expect(bitpandaListing("IS3N", is3nChart(), NOW)).toEqual({
      symbol: "IS3N",
      ticker: "IS3N.DE",
      price: 44.883,
      currency: "EUR",
      quoteType: "ETF",
      name: "iShares Core MSCI EM IMI UCITS ETF USD (Acc)",
    });
  });

  it("rejects anything but that symbol's ETF listing, in EUR, priced recently", () => {
    // Another listing than the one asked for
    expect(bitpandaListing("IS3N", is3nChart({ symbol: "IS3N.SG" }), NOW)).toBeNull();
    // A Xetra code that is a stock or a fund: may be another security
    expect(
      bitpandaListing("IS3N", is3nChart({ instrumentType: "EQUITY" }), NOW),
    ).toBeNull();
    expect(
      bitpandaListing("IS3N", is3nChart({ instrumentType: "MUTUALFUND" }), NOW),
    ).toBeNull();
    expect(bitpandaListing("IS3N", is3nChart({ currency: "USD" }), NOW)).toBeNull();
    expect(
      bitpandaListing("IS3N", is3nChart(), NOW + 8 * 86_400_000),
    ).toBeNull();
    expect(bitpandaListing("IS3N", { chart: { error: "Not Found" } }, NOW)).toBeNull();
  });

  it("accepts a stored listing only as a EUR ETF", () => {
    expect(isBitpandaListing({ quoteType: "ETF", currency: "EUR" })).toBe(true);
    expect(isBitpandaListing({ quoteType: "MUTUALFUND", currency: "EUR" })).toBe(false);
    expect(isBitpandaListing({ currency: "EUR" })).toBe(false);
  });
});

describe("needsListing", () => {
  it("is a security the ticker left unpriced", () => {
    expect(needsListing({ assetType: "stock", symbol: "IS3N" })).toBe(true);
    expect(needsListing({ assetType: "etf", symbol: "IS3N" })).toBe(true);
    expect(
      needsListing({ assetType: "stock", symbol: "OKTA", currentPrice: 209.95 }),
    ).toBe(false);
    expect(needsListing({ assetType: "crypto", symbol: "HYPE" })).toBe(false);
    expect(needsListing({ assetType: "stock", symbol: "MSCI-EM" })).toBe(false);
  });
});

describe("withListing", () => {
  it("files IS3N as a priced, named ETF in equities/etfs", () => {
    const [raw] = normalizeHoldings(is3nWallets, [], { OKTA: { EUR: "209.95" } });
    expect(raw).toMatchObject({ assetType: "stock", symbol: "IS3N", name: undefined });
    expect(raw.currentPrice).toBeUndefined();
    expect(needsListing(raw)).toBe(true);

    const listing = bitpandaListing("IS3N", is3nChart(), NOW)!;
    const etf = withListing(raw, listing);
    expect(etf).toEqual({
      assetType: "etf",
      symbol: "IS3N",
      name: "iShares Core MSCI EM IMI UCITS ETF USD (Acc)",
      quantity: 1.11694404,
      currentPrice: 44.883,
      marketValue: 50.13,
      currency: "EUR",
    });
    expect(
      classifyBitpandaPosition({ assetType: etf.assetType, symbol: etf.symbol, name: etf.name }),
    ).toMatchObject({ category: "equities", subcategory: "etfs" });
  });

  it("changes only type and name without a price", () => {
    const [raw] = normalizeHoldings(is3nWallets, [], {});
    const etf = withListing(raw, { name: "iShares Core MSCI EM IMI" });
    expect(etf.assetType).toBe("etf");
    expect(etf.name).toBe("iShares Core MSCI EM IMI");
    expect(etf.currentPrice).toBeUndefined();
    expect(etf.marketValue).toBeUndefined();
  });
});
