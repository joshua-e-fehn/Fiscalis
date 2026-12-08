import { v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  query,
  type QueryCtx,
} from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { getUserId } from "./lib/auth";
import { loadHoldings, type LoadedHolding } from "./lib/netWorth";
import { securityMetadataRowValidator } from "./lib/securityMetadataValidators";
import { depotSecurityIsins } from "./assetPrices";
import { loadFxRates } from "./fxRates";
import { placeHolding } from "../../services/portfolio/aggregate";
import { holdingDividends } from "../../services/portfolio/dividends";
import {
  METADATA_SUBCATEGORIES,
  heldSecurity,
  securityMetadataKey,
  uniqueSecurities,
  type HeldSecurity,
} from "../../services/pricing/yahooFundMetadata";

/**
 * Fund and security metadata (ENG-351, services/pricing/yahooFundMetadata.ts):
 * TER, accumulating/distributing, NAV, family, a stock's sector, a fund's
 * top-10 holdings and sector weights, its dividend rate and calendar
 * (ENG-378), one `securityMetadata` row per
 * security. actions/securityMetadata.ts reads them from Yahoo, weekly for
 * every held security and after a user's sync for theirs; the queries
 * here say which securities are held and serve the rows a user's (or a
 * team's, teamViews.ts) positions point at, with the owner's own TER
 * (terOverrides.ts, ENG-375).
 *
 * Only identifiers (ISINs, tickers) leave the deployment, never who holds
 * them; the table holds no user data.
 */

/** A security to refresh, with when its row was last fetched. */
export type MetadataTarget = HeldSecurity & { fetchedAt?: number };

/** Whether a stored equities holding is in a subcategory with metadata. */
function wantsMetadata(doc: {
  investmentCategory?: string;
  investmentSubcategory?: string;
}): boolean {
  return (
    doc.investmentCategory === "equities" &&
    METADATA_SUBCATEGORIES.has(doc.investmentSubcategory ?? "")
  );
}

/** The stored Yahoo listing of a bank depot ISIN (actions/securityPrices.ts). */
async function depotListing(ctx: { db: QueryCtx["db"] }, isin: string) {
  const stored = await ctx.db
    .query("assetPrices")
    .withIndex("by_provider_symbol", (q) => q.eq("provider", "yahoo").eq("symbol", isin))
    .unique();
  return stored?.ticker ?? null;
}

/**
 * The ETFs, funds and stocks held through a broker, Bitpanda or a bank
 * depot, by every user or by one, each once, with the time its row was
 * last fetched. A bank depot ISIN counts whatever its type: its
 * subcategory is only known from Yahoo.
 */
export const heldSecurities = internalQuery({
  args: { userId: v.optional(v.string()) },
  handler: async (ctx, { userId }): Promise<MetadataTarget[]> => {
    const found: (HeldSecurity | null)[] = [];
    const positions = userId
      ? ctx.db.query("brokerPositions").withIndex("by_user", (q) => q.eq("userId", userId))
      : ctx.db.query("brokerPositions");
    for await (const p of positions) {
      if (wantsMetadata(p)) {
        found.push(heldSecurity({ source: "brokerPosition", symbol: p.symbol, isin: p.isin }));
      }
    }
    const holdings = userId
      ? ctx.db.query("bitpandaHoldings").withIndex("by_user", (q) => q.eq("userId", userId))
      : ctx.db.query("bitpandaHoldings");
    for await (const h of holdings) {
      if (wantsMetadata(h)) {
        found.push(
          heldSecurity({ source: "bitpanda", symbol: h.symbol, assetType: h.assetType }),
        );
      }
    }
    for (const isin of await depotSecurityIsins(ctx, userId)) {
      found.push(
        heldSecurity({ source: "bankDepot", isin, listing: await depotListing(ctx, isin) }),
      );
    }
    const targets: MetadataTarget[] = [];
    for (const security of uniqueSecurities(found)) {
      const stored = await storedRow(ctx, security.key);
      targets.push(stored ? { ...security, fetchedAt: stored.fetchedAt } : security);
    }
    return targets;
  },
});

function storedRow(
  ctx: { db: QueryCtx["db"] },
  key: string,
): Promise<Doc<"securityMetadata"> | null> {
  return ctx.db
    .query("securityMetadata")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();
}

/** Upsert one row per security read; rows not in `rows` are kept. */
export const storeSecurityMetadata = internalMutation({
  args: { rows: v.array(securityMetadataRowValidator) },
  handler: async (ctx, { rows }) => {
    const fetchedAt = Date.now();
    for (const row of rows) {
      const doc = { ...row, source: "yahoo" as const, fetchedAt };
      const existing = await storedRow(ctx, row.key);
      // replace, not patch: a field Yahoo no longer reports is dropped
      if (existing) await ctx.db.replace(existing._id, doc);
      else await ctx.db.insert("securityMetadata", doc);
    }
    return { stored: rows.length };
  },
});

// ═══════════════════════════════════════════════════════════════
// Reads for the app
// ═══════════════════════════════════════════════════════════════

/**
 * A position's metadata: the unified position's `_id`, Yahoo's row, the
 * owner's own TER (`userTer`, convex/terOverrides.ts, ENG-375) and the
 * position's expected dividends in EUR (ENG-378,
 * services/portfolio/dividends.ts holdingDividends): units × the annual
 * rate, and units × the last dividend for the next payment. A holding
 * with a TER but no Yahoo row (Yahoo does not know the fund) has only its
 * key, the TER and empty holdings and sectors.
 */
export type PositionMetadata = Omit<
  Doc<"securityMetadata">,
  "_id" | "_creationTime" | "source" | "symbol" | "fetchedAt"
> & {
  holdingId: string;
  /** The Yahoo listing read; absent without a Yahoo row */
  symbol?: string;
  fetchedAt?: number;
  /** The owner's TER for the security, used instead of `ter` */
  userTer?: number;
  annualDividendBase?: number;
  nextDividendBase?: number;
};

/** The metadata key of a loaded holding; null for anything but a security. */
export function holdingMetadataKey(h: LoadedHolding): string | null {
  const placed = placeHolding(h);
  if (placed.category !== "equities" || !METADATA_SUBCATEGORIES.has(placed.subcategory)) {
    return null;
  }
  switch (h.source) {
    case "brokerPosition":
      return securityMetadataKey({ isin: h.doc.isin, symbol: h.doc.symbol });
    case "bitpanda":
      return securityMetadataKey({ symbol: h.doc.symbol });
    case "bankDepot":
      return securityMetadataKey({ isin: h.doc.isin });
    default:
      return null;
  }
}

/** The units a security holding holds; 0 for anything else. */
function holdingUnits(h: LoadedHolding): number {
  switch (h.source) {
    case "brokerPosition":
    case "bitpanda":
    case "bankDepot":
      return h.doc.quantity;
    default:
      return 0;
  }
}

/** The user's TER overrides (terOverrides.ts) by security key. */
async function terOverridesByKey(
  ctx: QueryCtx,
  userId: string,
): Promise<Map<string, number>> {
  const rows = await ctx.db
    .query("terOverrides")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  return new Map(rows.map((r) => [r.key, r.ter]));
}

/**
 * The stored metadata of these holdings' securities, per holding id (the
 * unified position's `_id`), with each owner's TER overrides and each
 * position's expected dividends in EUR at today's rates. Holdings with
 * neither a Yahoo row nor a TER are left out.
 */
export async function positionMetadataView(
  ctx: QueryCtx,
  owners: readonly { userId: string; holdings: readonly LoadedHolding[] }[],
): Promise<PositionMetadata[]> {
  const rows = new Map<string, Doc<"securityMetadata"> | null>();
  const out: PositionMetadata[] = [];
  const rates = await loadFxRates(ctx);
  for (const { userId, holdings } of owners) {
    const userTers = await terOverridesByKey(ctx, userId);
    for (const h of holdings) {
      const key = holdingMetadataKey(h);
      if (!key) continue;
      if (!rows.has(key)) rows.set(key, await storedRow(ctx, key));
      const row = rows.get(key);
      const userTer = userTers.get(key);
      if (row) {
        const { _id, _creationTime, source, ...fields } = row;
        const dividends = holdingDividends(holdingUnits(h), fields, rates);
        out.push({
          ...fields,
          holdingId: h.id,
          ...(userTer !== undefined ? { userTer } : {}),
          ...(dividends.annualBase !== undefined
            ? { annualDividendBase: dividends.annualBase }
            : {}),
          ...(dividends.nextBase !== undefined
            ? { nextDividendBase: dividends.nextBase }
            : {}),
        });
      } else if (userTer !== undefined) {
        out.push({ key, holdingId: h.id, topHoldings: [], sectorWeights: {}, userTer });
      }
    }
  }
  return out;
}

/** The metadata of the signed-in user's ETFs, funds and stocks. */
export const getPositionMetadata = query({
  args: {},
  handler: async (ctx): Promise<PositionMetadata[]> => {
    const userId = await getUserId(ctx);
    if (!userId) return [];
    return await positionMetadataView(ctx, [
      { userId, holdings: await loadHoldings(ctx, userId) },
    ]);
  },
});
