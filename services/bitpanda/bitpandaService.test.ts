import { describe, expect, it } from "vitest";

import {
  assetWalletName,
  normalizeHoldings,
  normalizeTransactions,
  resolveUnknownAssetTypes,
} from "./normalize";
import {
  bitpandaAliasHoldingKeys,
  getBitpandaHoldingIdentityKeys,
} from "./identity";
import { classifyBitpandaPosition } from "../classification/engine";

describe("normalizeHoldings", () => {
  it("normalizes Bitpanda fiat earn wallets with live ticker FX", () => {
    const assetWallets = {
      data: {
        type: "asset_wallets",
        attributes: {
          security: {
            type: "wallet_collection",
            attributes: {
              fiat_earn: {
                type: "wallet_collection",
                attributes: {
                  wallets: [
                    {
                      type: "wallet",
                      attributes: {
                        cryptocoin_symbol: "BCPEUR",
                        balance: "125.50000000",
                        name: "BCPEUR Wallet",
                      },
                    },
                    {
                      type: "wallet",
                      attributes: {
                        cryptocoin_symbol: "BCPUSD",
                        balance: "240.00000000",
                        name: "BCPUSD Wallet",
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      },
    };
    const ticker = {
      BTC: { EUR: "72000", USD: "80000" },
    };

    expect(normalizeHoldings(assetWallets, [], ticker, {})).toEqual([
      {
        assetType: "fiat",
        symbol: "EUR",
        name: "BCPEUR Wallet",
        quantity: 125.5,
        currentPrice: 1,
        marketValue: 125.5,
        currency: "EUR",
      },
      {
        assetType: "fiat",
        symbol: "USD",
        name: "BCPUSD Wallet",
        quantity: 240,
        currentPrice: 0.9,
        marketValue: 216,
        currency: "EUR",
      },
    ]);
  });

  it("values a fiat wallet off the ticker at the stored rate, not the 2025 table (ENG-380)", () => {
    const wallets = {
      data: {
        attributes: {
          fiat_earn: {
            attributes: {
              wallets: [{ attributes: { cryptocoin_symbol: "BCPUSD", balance: "100" } }],
            },
          },
        },
      },
    };
    const [usd] = normalizeHoldings(wallets, [], {}, {
      USD: { eurPerUnit: 0.8, date: "2026-11-10", source: "market" },
    });
    expect(usd).toMatchObject({ symbol: "USD", currentPrice: 0.8, marketValue: 80 });
    // No live and no stored rate: unvalued, never 0.92 or 1:1
    const [unvalued] = normalizeHoldings(wallets, [], {}, {});
    expect(unvalued.marketValue).toBeUndefined();
  });

  it("deduplicates a wallet returned in more than one collection", () => {
    const wallet = {
      id: "same-wallet-id",
      attributes: {
        cryptocoin_symbol: "BTC",
        balance: "0.25",
        name: "Bitcoin Wallet",
      },
    };
    const assetWallets = {
      data: {
        attributes: {
          cryptocoin: { attributes: { wallets: [wallet] } },
          duplicate: { attributes: { wallets: [wallet] } },
        },
      },
    };

    expect(
      normalizeHoldings(assetWallets, [], { BTC: { EUR: "60000" } }, {}),
    ).toHaveLength(1);
  });

  it("files an equity_stock wallet as a stock, priced by the v2 ticker", () => {
    const assetWallets = {
      data: {
        attributes: {
          equity_stock: {
            attributes: {
              wallets: [
                {
                  attributes: {
                    cryptocoin_symbol: "OKTA",
                    balance: "9.99336606",
                    name: "OKTA Wallet",
                  },
                },
              ],
            },
          },
        },
      },
    };
    const [okta] = normalizeHoldings(
      assetWallets,
      [],
      { OKTA: { EUR: "162.63" } },
      {},
    );
    expect(okta.assetType).toBe("stock");
    expect(okta.currentPrice).toBe(162.63);
    expect(
      classifyBitpandaPosition({
        assetType: okta.assetType,
        symbol: okta.symbol,
        name: okta.name,
      }),
    ).toMatchObject({ category: "equities", subcategory: "stocks" });
  });

  it.each([
    [["etf"]],
    [["etfs"]],
    [["equity_etf"]],
    [["security", "etf"]],
    [["security", "etfs"]],
  ])("files a wallet under %j as an ETF, not a stock", (path) => {
    // Nest the wallets array under the key path
    let node: Record<string, unknown> = {
      attributes: {
        wallets: [
          { attributes: { cryptocoin_symbol: "SXR8", balance: "2", name: "SXR8 Wallet" } },
        ],
      },
    };
    for (const key of [...path].reverse()) node = { attributes: { [key]: node } };
    const [etf] = normalizeHoldings({ data: node }, [], { SXR8: { EUR: "600" } }, {});
    expect(etf.assetType).toBe("etf");
    expect(
      classifyBitpandaPosition({ assetType: etf.assetType, symbol: etf.symbol, name: null }),
    ).toMatchObject({ category: "equities", subcategory: "etfs" });
  });

  it("drops Bitpanda's '<SYMBOL> Wallet' label as an asset name", () => {
    expect(assetWalletName("IS3N Wallet", "IS3N")).toBeUndefined();
    expect(assetWalletName("okta wallet", "OKTA")).toBeUndefined();
    expect(assetWalletName("Bitcoin Wallet", "BTC")).toBe("Bitcoin Wallet");
    expect(assetWalletName(" Okta ", "OKTA")).toBe("Okta");
    expect(assetWalletName(undefined, "OKTA")).toBeUndefined();
  });
});

describe("Bitpanda fiat earn metadata", () => {
  it("routes native and foreign fiat to their cash subcategories", () => {
    expect(
      classifyBitpandaPosition({
        assetType: "fiat",
        symbol: "EUR",
        name: null,
      }),
    ).toMatchObject({ category: "cash", subcategory: "savings-accounts" });
    expect(
      classifyBitpandaPosition({
        assetType: "fiat",
        symbol: "USD",
        name: null,
      }),
    ).toMatchObject({ category: "cash", subcategory: "forex" });
  });

  it("keeps legacy stock identities as override aliases", () => {
    expect(getBitpandaHoldingIdentityKeys("stock", "BCPUSD")).toEqual([
      "stock:BCPUSD",
      "fiat:USD",
    ]);
    expect(getBitpandaHoldingIdentityKeys("fiat", "USD")).toEqual([
      "fiat:USD",
      "stock:BCPUSD",
    ]);
  });

  it("keeps a stock identity as an alias of the ETF it is corrected to", () => {
    expect(getBitpandaHoldingIdentityKeys("stock", "IS3N")).toEqual([
      "stock:IS3N",
      "etf:IS3N",
    ]);
    expect(getBitpandaHoldingIdentityKeys("etf", "is3n")).toEqual([
      "etf:IS3N",
      "stock:IS3N",
    ]);
  });

  it("names the holding keys a holding had under its aliases", () => {
    expect(bitpandaAliasHoldingKeys("con1", "etf", "is3n")).toEqual([
      "bitpanda:con1:stock:IS3N",
    ]);
    expect(bitpandaAliasHoldingKeys("con1", "crypto", "BTC")).toEqual([]);
  });
});

describe("normalizeTransactions dedup", () => {
  const trade = (id: string, extra = {}) => ({
    id,
    type: "trade",
    attributes: {
      type: "buy",
      cryptocoin_symbol: "BTC",
      amount_cryptocoin: "0.001",
      amount_fiat: "50.00",
      fiat_symbol: "EUR",
      time: { date_iso8601: "2026-11-02T09:00:00+01:00" },
      ...extra,
    },
  });
  const walletTx = (id: string, extra = {}) => ({
    id,
    type: "wallet_transaction",
    attributes: {
      type: "buy",
      cryptocoin_symbol: "BTC",
      amount: "0.001",
      amount_eur: "50.00",
      time: { date_iso8601: "2026-11-02T09:00:05+01:00" },
      ...extra,
    },
  });
  const run = (trades: unknown[], crypto: unknown[]) =>
    normalizeTransactions({
      trades,
      cryptoTransactions: crypto,
      fiatTransactions: [],
      commodityTransactions: [],
    });

  it("keeps two identical savings-plan buys on the same day", () => {
    const out = run([trade("t1"), trade("t2")], []);
    expect(out.map((t) => t.bitpandaTransactionId)).toEqual(["t1", "t2"]);
  });

  it("drops the wallet copy that references a trade", () => {
    const out = run(
      [trade("t1"), trade("t2")],
      [walletTx("w1", { trade: { type: "trade", id: "t2" } })],
    );
    expect(out.map((t) => t.bitpandaTransactionId)).toEqual(["t1", "t2"]);
  });

  it("matches an unreferenced wallet copy to at most one trade", () => {
    const out = run([trade("t1")], [walletTx("w1"), walletTx("w2")]);
    expect(out.map((t) => t.bitpandaTransactionId)).toEqual(["t1", "w2"]);
  });

  it("never collapses records within one endpoint", () => {
    const out = run([], [walletTx("w1"), walletTx("w2")]);
    expect(out).toHaveLength(2);
  });
});

describe("Bitpanda classification by symbol", () => {
  it("refines crypto wallets by ticker", () => {
    expect(
      classifyBitpandaPosition({ assetType: "crypto", symbol: "BTC", name: null }),
    ).toMatchObject({ category: "crypto", subcategory: "bitcoin" });
    expect(
      classifyBitpandaPosition({ assetType: "crypto", symbol: "USDT", name: null }),
    ).toMatchObject({ category: "crypto", subcategory: "stablecoins" });
  });

  it("leaves a stock with a crypto-like ticker a stock", () => {
    expect(
      classifyBitpandaPosition({ assetType: "stock", symbol: "DAI", name: null }),
    ).toMatchObject({ category: "equities" });
  });
});

describe("resolveUnknownAssetTypes (ENG-400)", () => {
  it("types an untyped trade from the symbol's known type, any case", () => {
    const known = new Map([
      ["OKTA", "stock"],
      ["IS3N", "etf"],
      ["EUR", "fiat"],
    ]);
    const out = resolveUnknownAssetTypes(
      [
        { symbol: "okta", assetType: "unknown" },
        { symbol: "IS3N" },
        { symbol: "BTC", assetType: "crypto" },
        { symbol: "BCPEUR", assetType: "unknown" },
        { symbol: "EUR", assetType: "unknown" },
      ],
      known,
    );
    expect(out.map((t) => t.assetType)).toEqual(["stock", "etf", "crypto", "unknown", "unknown"]);
  });
});
