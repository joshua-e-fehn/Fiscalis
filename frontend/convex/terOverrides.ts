/**
 * The user's own TER for an ETF or fund (ENG-375): for a security Yahoo
 * reports no TER for, or one the user wants to correct. Stored per
 * security (securityMetadataKey: the ISIN, else the provider's ticker), so
 * it survives re-syncs, which replace the holding rows, and applies to the
 * same security at every broker. securityMetadata.ts positionMetadataView
 * hands it to the Costs tab as `userTer`, which uses it instead of
 * Yahoo's (services/portfolio/fundCosts.ts resolveTer).
 *
 * The holding is named by its unified position `_id` and must be one of
 * the signed-in user's ETFs or funds; a missing and a foreign holding read
 * the same. A TER is a display input only: no net-worth figure reads it,
 * so no snapshot is scheduled.
 */

import { v } from "convex/values";
import { mutation, type MutationCtx } from "./_generated/server";
import { requireUserId } from "./lib/auth";
import { loadHoldings } from "./lib/netWorth";
import { userError } from "./lib/userError";
import { holdingMetadataKey } from "./securityMetadata";
import { placeHolding } from "../../services/portfolio/aggregate";
import { TER_SUBCATEGORIES, validateTer } from "../../services/portfolio/fundCosts";

/** The security key and name of the user's ETF or fund `holdingId`. */
async function requireTerHolding(ctx: MutationCtx, holdingId: string) {
  const userId = await requireUserId(ctx);
  const holding = (await loadHoldings(ctx, userId)).find((h) => h.id === holdingId);
  if (!holding) userError("holdingNotFound");
  const key = holdingMetadataKey(holding);
  if (!key || !TER_SUBCATEGORIES.has(placeHolding(holding).subcategory)) {
    userError("terNotSupported");
  }
  return { userId, key, name: holding.name };
}

function findOverride(ctx: MutationCtx, userId: string, key: string) {
  return ctx.db
    .query("terOverrides")
    .withIndex("by_user_key", (q) => q.eq("userId", userId).eq("key", key))
    .unique();
}

/** Set the TER (a fraction per year) of a holding's security. */
export const set = mutation({
  args: { holdingId: v.string(), ter: v.number() },
  handler: async (ctx, { holdingId, ter }) => {
    const { userId, key, name } = await requireTerHolding(ctx, holdingId);
    const error = validateTer(ter);
    if (error) userError(error);
    const now = Date.now();
    const existing = await findOverride(ctx, userId, key);
    if (existing) {
      await ctx.db.patch(existing._id, { ter, name, updatedAt: now });
    } else {
      await ctx.db.insert("terOverrides", {
        userId,
        key,
        name,
        ter,
        createdAt: now,
        updatedAt: now,
      });
    }
  },
});

/** Remove a holding's TER: Yahoo's applies again, or it is unknown. */
export const clear = mutation({
  args: { holdingId: v.string() },
  handler: async (ctx, { holdingId }) => {
    const { userId, key } = await requireTerHolding(ctx, holdingId);
    const existing = await findOverride(ctx, userId, key);
    if (existing) await ctx.db.delete(existing._id);
  },
});
