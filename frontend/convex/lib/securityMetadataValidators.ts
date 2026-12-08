import { v } from "convex/values";

/**
 * What Yahoo says about one security (services/pricing/yahooFundMetadata.ts
 * FundMetadata), as stored in `securityMetadata` and read back by the
 * metadata queries. Every field Yahoo can leave out is optional: a null in
 * FundMetadata is stored as an absent field, never as 0.
 */
export const securityMetadataFields = {
  ter: v.optional(v.number()),
  distribution: v.optional(
    v.union(v.literal("accumulating"), v.literal("distributing")),
  ),
  navPrice: v.optional(v.number()),
  navDate: v.optional(v.number()),
  currency: v.optional(v.string()),
  family: v.optional(v.string()),
  quoteType: v.optional(v.string()),
  name: v.optional(v.string()),
  sector: v.optional(v.string()),
  industry: v.optional(v.string()),
  country: v.optional(v.string()),
  topHoldings: v.array(
    v.object({ symbol: v.string(), name: v.string(), weight: v.number() }),
  ),
  sectorWeights: v.record(v.string(), v.number()),
  // Dividends (ENG-378): annual rate and last payment per unit in
  // `currency`, the next ex-dividend and payment dates (YYYY-MM-DD).
  // Absent on rows read before them, until the next refresh.
  dividendRate: v.optional(v.number()),
  exDividendDate: v.optional(v.string()),
  dividendPayDate: v.optional(v.string()),
  lastDividendValue: v.optional(v.number()),
};

/** One row to store: its key, the Yahoo symbol read, and the fields. */
export const securityMetadataRowValidator = v.object({
  key: v.string(),
  symbol: v.string(),
  isin: v.optional(v.string()),
  ...securityMetadataFields,
});
