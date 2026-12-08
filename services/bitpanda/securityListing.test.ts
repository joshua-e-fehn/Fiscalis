import { describe, expect, it } from "vitest";

import {
  applyBitpandaListings,
  bitpandaListing,
  bitpandaListingTicker,
  isBitpandaListing,
  isListable,
  needsListing,
  withListing,
} from "./securityListing";
import { normalizeHoldings, type BitpandaHolding } from "./normalize";
import { classifyBitpandaPosition } from "../classification/engine";
import type {
  BitpandaListing,
  BitpandaListingIo,
  StoredBitpandaListing,
} from "./securityListing";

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

describe("isListable", () => {
  it("is a security under a Xetra-like symbol, priced or not", () => {
    expect(isListable({ assetType: "stock", symbol: "OKTA" })).toBe(true);
    expect(isListable({ assetType: "etf", symbol: "is3n" })).toBe(true);
    expect(isListable({ assetType: "crypto", symbol: "BTC" })).toBe(false);
    expect(isListable({ assetType: "stock", symbol: "MSCI-EM" })).toBe(false);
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
    const [raw] = normalizeHoldings(is3nWallets, [], { OKTA: { EUR: "209.95" } }, {});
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
    const [raw] = normalizeHoldings(is3nWallets, [], {}, {});
    const etf = withListing(raw, { name: "iShares Core MSCI EM IMI" });
    expect(etf.assetType).toBe("etf");
    expect(etf.name).toBe("iShares Core MSCI EM IMI");
    expect(etf.currentPrice).toBeUndefined();
    expect(etf.marketValue).toBeUndefined();
  });
});

describe("applyBitpandaListings", () => {
  const IS3N_NAME = "iShares Core MSCI EM IMI UCITS ETF USD (Acc)";
  const is3nLive = bitpandaListing("IS3N", is3nChart(), NOW)!;
  const okta: BitpandaHolding = {
    assetType: "stock",
    symbol: "OKTA",
    quantity: 2,
    currentPrice: 209.95,
    marketValue: 419.9,
    currency: "EUR",
  };
  const btc: BitpandaHolding = {
    assetType: "crypto",
    symbol: "BTC",
    quantity: 0.1,
    currentPrice: 80_000,
    marketValue: 8_000,
    currency: "EUR",
  };
  const is3nOffTicker = () => normalizeHoldings(is3nWallets, [], {}, {})[0];
  /** IS3N once Bitpanda's ticker prices it, still under a stock key */
  const is3nOnTicker = () =>
    normalizeHoldings(is3nWallets, [], { IS3N: { EUR: "44.90" } }, {})[0];

  /** Injected reads and writes, recording each call */
  function io(options: {
    live?: () => Promise<BitpandaListing[]>;
    store?: () => Promise<void>;
    stored?: StoredBitpandaListing[] | (() => Promise<StoredBitpandaListing[]>);
  }) {
    const calls = {
      fetched: [] as string[][],
      stored: [] as BitpandaListing[][],
      looked: [] as string[][],
      warned: [] as string[],
    };
    const deps: BitpandaListingIo = {
      fetchListings: async (symbols) => {
        calls.fetched.push(symbols);
        return options.live ? options.live() : [];
      },
      storeListings: async (listings) => {
        calls.stored.push(listings);
        if (options.store) await options.store();
      },
      storedListings: async (symbols) => {
        calls.looked.push(symbols);
        const stored = options.stored ?? [];
        return typeof stored === "function" ? stored() : stored;
      },
      warn: (step) => {
        calls.warned.push(step);
      },
    };
    return { deps, calls };
  }

  it("reads, stores and applies the listing of an ETF off the ticker", async () => {
    const { deps, calls } = io({ live: async () => [is3nLive] });
    const [is3n, stock, coin] = await applyBitpandaListings(
      [is3nOffTicker(), okta, btc],
      deps,
    );
    expect(is3n).toMatchObject({
      assetType: "etf",
      name: IS3N_NAME,
      currentPrice: 44.883,
      marketValue: 50.13,
    });
    expect(stock).toBe(okta);
    expect(coin).toBe(btc);
    expect(calls.fetched).toEqual([["IS3N"]]);
    expect(calls.stored).toEqual([[is3nLive]]);
    // OKTA is ticker-priced: only the store is asked about it
    expect(calls.looked).toEqual([["OKTA"]]);
  });

  it("applies a live listing when storing it fails", async () => {
    const { deps, calls } = io({
      live: async () => [is3nLive],
      store: async () => {
        throw new Error("mutation failed");
      },
    });
    const [is3n] = await applyBitpandaListings([is3nOffTicker()], deps);
    expect(is3n).toMatchObject({ assetType: "etf", currentPrice: 44.883 });
    expect(calls.warned).toEqual(["store"]);
  });

  it("falls back to a stored listing when the read fails, keeping no price", async () => {
    const { deps, calls } = io({
      live: async () => {
        throw new Error("Yahoo 429");
      },
      stored: [{ symbol: "IS3N", name: IS3N_NAME, price: 44.1 }],
    });
    const [is3n] = await applyBitpandaListings([is3nOffTicker()], deps);
    expect(is3n.assetType).toBe("etf");
    expect(is3n.name).toBe(IS3N_NAME);
    // The sync keeps the last price (holdingPrice.ts)
    expect(is3n.currentPrice).toBeUndefined();
    expect(calls.warned).toEqual(["read"]);
    expect(calls.stored).toEqual([]);
  });

  it("keeps an ETF the ticker starts pricing filed as that ETF", async () => {
    const raw = is3nOnTicker();
    expect(raw).toMatchObject({ assetType: "stock", currentPrice: 44.9 });
    const { deps, calls } = io({
      stored: [{ symbol: "IS3N", name: IS3N_NAME, price: 44.883 }],
    });
    const [is3n] = await applyBitpandaListings([raw], deps);
    expect(is3n).toMatchObject({
      assetType: "etf",
      name: IS3N_NAME,
      // The ticker's price, not the listing's
      currentPrice: 44.9,
      marketValue: raw.marketValue,
    });
    expect(calls.fetched).toEqual([]);
  });

  it("leaves a ticker-priced stock alone when a stored ETF's price is far off", async () => {
    const { deps } = io({ stored: [{ symbol: "OKTA", name: "Some ETF", price: 12.5 }] });
    const [stock] = await applyBitpandaListings([okta], deps);
    expect(stock).toBe(okta);
  });

  it("never fails: a failing store lookup leaves the holdings as they are", async () => {
    const { deps, calls } = io({
      stored: async () => {
        throw new Error("query failed");
      },
    });
    const holdings = [is3nOffTicker(), okta];
    expect(await applyBitpandaListings(holdings, deps)).toEqual(holdings);
    expect(calls.warned).toEqual(["stored"]);
  });

  it("reads nothing without a listable security", async () => {
    const { deps, calls } = io({});
    expect(await applyBitpandaListings([btc], deps)).toEqual([btc]);
    expect(calls).toEqual({ fetched: [], stored: [], looked: [], warned: [] });
  });
});
