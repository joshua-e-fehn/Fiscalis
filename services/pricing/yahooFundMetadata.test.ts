import { describe, expect, it } from "vitest";
import fixtures from "./fixtures/yahooQuoteSummary.json";
import {
  annualDividendRate,
  cookieHeader,
  fundDistribution,
  hasFundDetail,
  heldSecurity,
  metadataCandidates,
  parseCrumb,
  parseFundMetadata,
  securityMetadataKey,
  storedFundMetadata,
  uniqueSecurities,
  yahooQuoteSummaryUrl,
} from "./yahooFundMetadata";

/** Recorded quoteSummary responses (2026-12-08), trimmed to the modules read. */
const payload = (symbol: keyof typeof fixtures) => fixtures[symbol];

describe("parseFundMetadata (recorded payloads)", () => {
  it("reads an accumulating ETF with a TER, top holdings and sectors", () => {
    const m = parseFundMetadata(payload("IWDA.AS"))!;
    expect(m.ter).toBe(0.002);
    expect(m.distribution).toBe("accumulating");
    expect(m.navPrice).toBe(142.217);
    expect(m.navDate).toBe(1_796_661_320_000);
    expect(m.currency).toBe("EUR");
    expect(m.family).toBe("BlackRock Asset Management Ireland - ETF");
    expect(m.quoteType).toBe("ETF");
    expect(m.sector).toBeNull();
    expect(m.topHoldings).toHaveLength(10);
    expect(m.topHoldings[0]).toEqual({ symbol: "AAPL", name: "Apple Inc", weight: 0.056238998 });
    expect(m.sectorWeights.technology).toBe(0.306);
    expect(Object.keys(m.sectorWeights)).toHaveLength(11);
  });

  it("leaves a missing TER unknown, never 0", () => {
    const m = parseFundMetadata(payload("VWCE.DE"))!;
    expect(m.ter).toBeNull();
    expect(m.distribution).toBe("accumulating");
    expect(m.topHoldings.map((h) => h.symbol)).toContain("2330.TW");
    expect(hasFundDetail(m)).toBe(true);
  });

  it("reads a fund with a positive yield as distributing", () => {
    expect(parseFundMetadata(payload("VWRL.AS"))!.distribution).toBe("distributing");
  });

  it("reads a stock's sector, industry and country, and no distribution", () => {
    const m = parseFundMetadata(payload("AAPL"))!;
    expect(m).toMatchObject({
      quoteType: "EQUITY",
      sector: "Technology",
      industry: "Consumer Electronics",
      country: "United States",
      ter: null,
      distribution: null,
      currency: "USD",
    });
    expect(m.topHoldings).toEqual([]);
    expect(m.sectorWeights).toEqual({});
  });

  it("is null for a symbol Yahoo does not know", () => {
    expect(parseFundMetadata(payload("0P0000YXJO.F"))).toBeNull();
  });

  it("is null-safe on unexpected shapes", () => {
    expect(parseFundMetadata(null)).toBeNull();
    expect(parseFundMetadata({ quoteSummary: { result: "x" } })).toBeNull();
    const empty = parseFundMetadata({ quoteSummary: { result: [{}] } })!;
    expect(empty.ter).toBeNull();
    expect(empty.topHoldings).toEqual([]);
    expect(hasFundDetail(empty)).toBe(false);
  });

  it("drops an implausible TER and malformed holdings", () => {
    const m = parseFundMetadata({
      quoteSummary: {
        result: [
          {
            fundProfile: { feesExpensesInvestment: { annualReportExpenseRatio: { raw: 2 } } },
            price: { quoteType: "ETF" },
            topHoldings: {
              holdings: [
                { symbol: "", holdingName: "Cash", holdingPercent: { raw: 0.01 } },
                { symbol: "X", holdingPercent: {} },
                { symbol: "B", holdingName: "Bee", holdingPercent: { raw: 0.02 } },
                "junk",
              ],
              sectorWeightings: [{ tech: { raw: 0.5 } }, { none: {} }, 3],
            },
          },
        ],
      },
    })!;
    expect(m.ter).toBeNull();
    // A holding without a symbol is named by its name; largest first
    expect(m.topHoldings).toEqual([
      { symbol: "B", name: "Bee", weight: 0.02 },
      { symbol: "Cash", name: "Cash", weight: 0.01 },
    ]);
    expect(m.sectorWeights).toEqual({ tech: 0.5 });
  });
});

describe("fundDistribution", () => {
  it("prefers the share class in the name over the yield", () => {
    expect(fundDistribution("ETF", "iShares Core S&P 500 UCITS ETF B USD Distributing", 0)).toBe(
      "distributing",
    );
    expect(fundDistribution("ETF", "Foo UCITS ETF (Acc)", 0.02)).toBe("accumulating");
  });

  it("falls back to the yield, and is null when neither says", () => {
    expect(fundDistribution("MUTUALFUND", "Some Fund", 0.01)).toBe("distributing");
    expect(fundDistribution("ETF", "Some ETF", 0)).toBe("accumulating");
    expect(fundDistribution("ETF", "Some ETF", null)).toBeNull();
  });

  it("is null for a stock, even with a dividend", () => {
    expect(fundDistribution("EQUITY", "Apple Inc.", 0.003)).toBeNull();
    expect(fundDistribution(null, null, 0.01)).toBeNull();
  });
});

describe("session handshake", () => {
  it("reads a crumb and rejects an error page", () => {
    expect(parseCrumb("Y6FYnP.ZAgl\n")).toBe("Y6FYnP.ZAgl");
    expect(parseCrumb("<html>Too Many Requests</html>")).toBeNull();
    expect(parseCrumb("")).toBeNull();
  });

  it("joins the Set-Cookie headers' name=value pairs", () => {
    expect(
      cookieHeader([
        "A3=d=AQAB&S=AQAA; Expires=Thu, 08 Dec 2027 00:00:00 GMT; Domain=.yahoo.com; Secure",
        "B=xyz; Path=/",
        "garbage",
      ]),
    ).toBe("A3=d=AQAB&S=AQAA; B=xyz");
    expect(cookieHeader([])).toBe("");
  });

  it("sends the modules and the crumb", () => {
    const url = yahooQuoteSummaryUrl("IWDA.AS", "a/b.c");
    expect(url).toBe(
      "https://query2.finance.yahoo.com/v10/finance/quoteSummary/IWDA.AS?modules=fundProfile,summaryDetail,price,assetProfile,topHoldings,calendarEvents,defaultKeyStatistics&crumb=a%2Fb.c",
    );
  });
});

describe("securityMetadataKey", () => {
  it("keys by ISIN when the holding has one, else by symbol", () => {
    expect(securityMetadataKey({ isin: "ie00b4l5y983", symbol: "IWDA" })).toBe("IE00B4L5Y983");
    expect(securityMetadataKey({ isin: "not-an-isin", symbol: "vwce" })).toBe("VWCE");
    expect(securityMetadataKey({ symbol: " " })).toBeNull();
  });
});

describe("metadataCandidates", () => {
  it("tries known symbols first, then describable search hits", () => {
    expect(
      metadataCandidates(
        ["IWDA.AS"],
        [
          { symbol: "IWDA.AS", quoteType: "ETF" },
          { symbol: "IE00B4L5Y983.SG", quoteType: "MUTUALFUND" },
          { symbol: "0P0000YXJO.F", quoteType: "MUTUALFUND" },
          { symbol: "IWDA.L", quoteType: "ETF" },
          { symbol: "IWDA-OPT", quoteType: "OPTION" },
          { symbol: "SWDA.MI", quoteType: "ETF" },
          { symbol: "EUNL.DE", quoteType: "ETF" },
        ],
      ),
    ).toEqual(["IWDA.AS", "IWDA.L", "SWDA.MI"]);
  });
});

describe("heldSecurity", () => {
  it("keys a broker position by ISIN and searches for it", () => {
    expect(
      heldSecurity({ source: "brokerPosition", symbol: "IWDA", isin: "IE00B4L5Y983" }),
    ).toEqual({ key: "IE00B4L5Y983", isin: "IE00B4L5Y983", query: "IE00B4L5Y983", known: [] });
  });

  it("reads a Bitpanda ETF from its Xetra listing first", () => {
    expect(heldSecurity({ source: "bitpanda", symbol: "is3n", assetType: "etf" })).toEqual({
      key: "IS3N",
      query: "IS3N",
      known: ["IS3N.DE"],
    });
    expect(heldSecurity({ source: "bitpanda", symbol: "TSLA", assetType: "stock" })?.known).toEqual(
      [],
    );
  });

  it("tries a bank depot's stored listing first, and needs an identifier", () => {
    expect(
      heldSecurity({ source: "bankDepot", isin: "DE000A2N8127", listing: "HJ35.F" })?.known,
    ).toEqual(["HJ35.F"]);
    expect(heldSecurity({ source: "brokerPosition", symbol: "" })).toBeNull();
  });

  it("merges the same security held twice", () => {
    expect(
      uniqueSecurities([
        heldSecurity({ source: "brokerPosition", symbol: "VWCE" }),
        heldSecurity({ source: "bitpanda", symbol: "VWCE", assetType: "etf" }),
        null,
      ]),
    ).toEqual([{ key: "VWCE", query: "VWCE", known: ["VWCE.DE"] }]);
  });
});

describe("storedFundMetadata", () => {
  it("leaves unknown fields out instead of storing 0", () => {
    const stored = storedFundMetadata(parseFundMetadata(payload("VWCE.DE"))!);
    expect("ter" in stored).toBe(false);
    expect("sector" in stored).toBe(false);
    expect(stored.distribution).toBe("accumulating");
    expect(stored.topHoldings).toHaveLength(10);
  });
});

describe("dividends (ENG-378)", () => {
  it("reads a stock's forward rate, calendar and last dividend", () => {
    const m = parseFundMetadata(payload("KO"))!;
    expect(m).toMatchObject({
      dividendRate: 2.12,
      exDividendDate: "2026-12-01",
      dividendPayDate: "2026-12-15",
      lastDividendValue: 0.53,
      currency: "USD",
    });
  });

  it("gives a distributing fund its yield × market price, an accumulating one 0", () => {
    // Not × NAV: VWRL.AS's NAV (176.19) is in USD, its quote (160.38) in EUR
    expect(parseFundMetadata(payload("VWRL.AS"))!.dividendRate).toBeCloseTo(0.0135 * 160.38, 10);
    expect(parseFundMetadata(payload("IWDA.AS"))!.dividendRate).toBe(0);
    expect(parseFundMetadata(payload("VWRL.AS"))!.exDividendDate).toBeNull();
  });

  it("falls back to the trailing rate and leaves an unknown rate null", () => {
    expect(
      annualDividendRate({ forwardRate: null, trailingRate: 1.06, yieldRate: null, marketPrice: null, distribution: null }),
    ).toBe(1.06);
    expect(
      annualDividendRate({ forwardRate: null, trailingRate: null, yieldRate: null, marketPrice: null, distribution: null }),
    ).toBeNull();
    expect(
      annualDividendRate({ forwardRate: 0, trailingRate: null, yieldRate: null, marketPrice: null, distribution: null }),
    ).toBe(0);
  });

  it("puts a minor-unit listing's per-share rates into its quote unit", () => {
    // ULVR.L, read 2026-12-08: price 5,132 GBp, dividendRate 1.56 (GBP),
    // lastDividendValue 0.3907 (GBP); stored under currency "GBp"
    const ulvr = {
      quoteSummary: {
        result: [
          {
            summaryDetail: {
              dividendRate: { raw: 1.56 },
              trailingAnnualDividendRate: { raw: 1.886 },
              currency: "GBp",
            },
            price: { quoteType: "EQUITY", currency: "GBp", regularMarketPrice: { raw: 5132 } },
            defaultKeyStatistics: { lastDividendValue: { raw: 0.3907 } },
          },
        ],
      },
    };
    const m = parseFundMetadata(ulvr)!;
    expect(m.currency).toBe("GBp");
    expect(m.dividendRate).toBeCloseTo(156, 10);
    expect(m.lastDividendValue).toBeCloseTo(39.07, 10);
    // A yield-derived rate is already in the quote unit
    expect(
      annualDividendRate({
        forwardRate: null,
        trailingRate: null,
        yieldRate: 0.0087,
        marketPrice: 5528.25,
        distribution: "distributing",
        quoteDivisor: 100,
      }),
    ).toBeCloseTo(0.0087 * 5528.25, 10);
  });
});
