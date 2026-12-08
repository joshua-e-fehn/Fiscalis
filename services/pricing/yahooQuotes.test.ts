import { describe, expect, it } from "vitest";
import {
  chartDailyCloses,
  chartListing,
  searchHits,
  yahooChartUrl,
  yahooSearchUrl,
} from "./yahooQuotes";

describe("searchHits", () => {
  it("reads the listings of a search response", () => {
    expect(
      searchHits({
        quotes: [
          { symbol: "HJ35.F", quoteType: "ETF", exchange: "FRA" },
          { symbol: "DE000A2N8127.SG", quoteType: "MUTUALFUND" },
          { name: "no symbol" },
        ],
      }),
    ).toEqual([
      { symbol: "HJ35.F", quoteType: "ETF" },
      { symbol: "DE000A2N8127.SG", quoteType: "MUTUALFUND" },
    ]);
  });

  it("is empty for an unexpected payload", () => {
    expect(searchHits(null)).toEqual([]);
    expect(searchHits({ quotes: "x" })).toEqual([]);
  });
});

describe("chartListing", () => {
  it("reads the last price from the chart meta", () => {
    expect(
      chartListing(
        {
          chart: {
            result: [
              {
                meta: {
                  symbol: "HJ35.F",
                  currency: "EUR",
                  regularMarketPrice: 849.546,
                  regularMarketTime: 1_794_830_000,
                },
              },
            ],
          },
        },
        "ETF",
      ),
    ).toEqual({
      symbol: "HJ35.F",
      price: 849.546,
      currency: "EUR",
      marketTime: 1_794_830_000_000,
      quoteType: "ETF",
    });
  });

  it("falls back to the chart's instrument type and reads its long name", () => {
    expect(
      chartListing({
        chart: {
          result: [
            {
              meta: {
                symbol: "IS3N.DE",
                currency: "EUR",
                regularMarketPrice: 44.883,
                regularMarketTime: 1_796_402_159,
                instrumentType: "ETF",
                longName: "iShares Core MSCI EM IMI UCITS ETF USD (Acc)",
              },
            },
          ],
        },
      }),
    ).toMatchObject({
      quoteType: "ETF",
      name: "iShares Core MSCI EM IMI UCITS ETF USD (Acc)",
    });
  });

  it("is null without a price", () => {
    expect(chartListing({ chart: { result: [{ meta: { symbol: "X" } }] } })).toBeNull();
    expect(chartListing({ chart: { error: "Not Found" } })).toBeNull();
  });
});

it("encodes the ISIN in the search URL", () => {
  expect(yahooSearchUrl("DE000A2N8127")).toContain("q=DE000A2N8127");
});

describe("yahooChartUrl", () => {
  it("asks for daily bars over the range", () => {
    expect(yahooChartUrl("EUNL.DE")).toBe(
      "https://query2.finance.yahoo.com/v8/finance/chart/EUNL.DE?range=5d&interval=1d",
    );
    expect(yahooChartUrl("EUNL.DE", "5y")).toContain("range=5y&interval=1d");
  });
});

describe("chartDailyCloses", () => {
  // Xetra sessions open 08:00 UTC (09:00 CET); gmtoffset 3600
  const day = (iso: string) => Date.parse(`${iso}T08:00:00Z`) / 1000;

  it("reads the adjusted closes per exchange day, oldest first", () => {
    expect(
      chartDailyCloses({
        chart: {
          result: [
            {
              meta: { gmtoffset: 3600 },
              timestamp: [day("2026-12-07"), day("2026-12-04")],
              indicators: {
                quote: [{ close: [101, 99] }],
                adjclose: [{ adjclose: [101.5, 99.5] }],
              },
            },
          ],
        },
      }),
    ).toEqual([
      { date: "2026-12-04", close: 99.5 },
      { date: "2026-12-07", close: 101.5 },
    ]);
  });

  it("falls back to the close, skips empty bars and keeps a day's last bar", () => {
    expect(
      chartDailyCloses({
        chart: {
          result: [
            {
              meta: {},
              timestamp: [
                Date.parse("2026-12-04T08:00:00Z") / 1000,
                Date.parse("2026-12-05T08:00:00Z") / 1000,
                Date.parse("2026-12-07T08:00:00Z") / 1000,
                Date.parse("2026-12-07T15:00:00Z") / 1000,
              ],
              indicators: { quote: [{ close: [99, null, 100, 100.4] }] },
            },
          ],
        },
      }),
    ).toEqual([
      { date: "2026-12-04", close: 99 },
      { date: "2026-12-07", close: 100.4 },
    ]);
  });

  it("is empty for an unexpected payload", () => {
    expect(chartDailyCloses(null)).toEqual([]);
    expect(chartDailyCloses({ chart: { result: [{ timestamp: "x" }] } })).toEqual([]);
  });
});
