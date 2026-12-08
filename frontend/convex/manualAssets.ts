/**
 * Manual assets: property, vehicles, private equity, collectibles and the
 * other holdings no provider reports, each a dated series of valuations in
 * its own currency. Every function derives the user from the auth token and
 * checks ownership (lib/auth.ts); a missing and a foreign asset read the
 * same. The rules (which subcategories, which attributes, valid input) and
 * the valuation live in services/portfolio/manualAssets.ts; net worth and
 * the snapshots read the assets through lib/netWorth.ts loadHoldings.
 *
 * Modelled on the loans vertical (loans.ts): each change registers the user
 * for the daily sync and schedules today's snapshot.
 */

import { v } from "convex/values";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getOwnedDoc, getUserId, requireUserId } from "./lib/auth";
import { userError } from "./lib/userError";
import { ensureSyncTarget } from "./lib/syncTargets";
import {
  capitalFlowInputValidator,
  manualAssetFields,
} from "./lib/manualAssetValidators";
import { loadToBaseOn } from "./lib/netWorth";
import { loadFxRates } from "./fxRates";
import { scheduleSnapshot } from "./portfolioSnapshots";
import { toBase } from "../../services/finance/currency";
import {
  cleanAttributes,
  latestValuation,
  manualAssetCurrency,
  normalizeValuations,
  validateManualAsset,
  valuationSteps,
  type ManualAssetInput,
} from "../../services/portfolio/manualAssets";
import {
  CAPITAL_FLOW_MAX,
  capitalAccountAtDatedRates,
  capitalAccountInBase,
  normalizeCapitalFlow,
  sortCapitalFlows,
  supportsCapitalAccount,
  validateCapitalFlow,
  type CapitalAccountFlow,
  type CapitalAccountInput,
  type CapitalFlow,
} from "../../services/portfolio/privateEquity";

/** The snapshot source of a manual asset change. */
const SNAPSHOT_SOURCE = "manualAsset";

// Missing and foreign docs get the same error, so IDs can't be probed
async function requireOwnedAsset(
  ctx: MutationCtx,
  assetId: Id<"manualAssets">,
) {
  const userId = await requireUserId(ctx);
  const asset = await getOwnedDoc(ctx, userId, assetId);
  if (!asset) userError("manualAssetNotFound");
  return { userId, asset };
}

/**
 * The fields to store from the form's input: validated, the currency upper
 * case, valuations oldest first (one per date), only the subcategory's own
 * attributes, and a commitment only where a capital account is recorded
 * (private equity; dropped on a move elsewhere). A linked loan must be the
 * user's own.
 */
async function toStoredFields(
  ctx: MutationCtx,
  userId: string,
  input: ManualAssetInput & { linkedLoanId?: Id<"loans"> },
) {
  const error = validateManualAsset(input, Date.now());
  if (error) userError(error);
  if (input.linkedLoanId && !(await getOwnedDoc(ctx, userId, input.linkedLoanId))) {
    userError("loanNotFound");
  }
  return {
    category: input.category,
    subcategory: input.subcategory,
    name: input.name.trim(),
    currency: manualAssetCurrency(input.currency)!,
    valuations: normalizeValuations(input.valuations),
    costBasis: input.costBasis,
    commitment: supportsCapitalAccount(input.category, input.subcategory)
      ? input.commitment
      : undefined,
    linkedLoanId: input.linkedLoanId,
    attributes: cleanAttributes(input.subcategory, input.attributes),
  };
}

/** One of the user's manual assets, for the edit form; null when not theirs. */
export const get = query({
  args: { assetId: v.id("manualAssets") },
  handler: async (ctx, { assetId }) => {
    const userId = await getUserId(ctx);
    if (!userId) return null;
    return await getOwnedDoc(ctx, userId, assetId);
  },
});

/**
 * The valuation history of a user's manual assets in one subcategory, for
 * the Activity tab of a manual subcategory page (ENG-349): per asset its
 * valuations newest first, each with the change since the previous one,
 * in the asset's currency and in EUR at the rate of the valuation's date
 * (lib/netWorth.ts loadToBaseOn). Read by valuationHistory and, per
 * sharing member, teamViews.getManualValuationHistory.
 */
export async function valuationHistoryView(
  ctx: QueryCtx,
  userId: string,
  category: string,
  subcategory: string,
) {
  const assets = await ctx.db
    .query("manualAssets")
    .withIndex("by_subcategory", (q) =>
      q.eq("userId", userId).eq("category", category).eq("subcategory", subcategory),
    )
    .collect();
  const toBaseOn = await loadToBaseOn(
    ctx,
    assets.flatMap((a) => a.valuations.map((v) => ({ date: v.date, currency: a.currency }))),
  );
  return assets.map((asset) => ({
    assetId: asset._id,
    name: asset.name,
    currency: asset.currency,
    valuations: valuationSteps(asset.valuations).map((step) => ({
      ...step,
      valueBase: toBaseOn(step.value, asset.currency, step.date),
      changeBase:
        step.change === null ? null : toBaseOn(step.change, asset.currency, step.date),
    })),
  }));
}

/** The user's valuationHistoryView of a subcategory; empty when signed out. */
export const valuationHistory = query({
  args: { category: v.string(), subcategory: v.string() },
  handler: async (ctx, { category, subcategory }) => {
    const userId = await getUserId(ctx);
    if (!userId) return [];
    return await valuationHistoryView(ctx, userId, category, subcategory);
  },
});

export const create = mutation({
  args: manualAssetFields,
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const fields = await toStoredFields(ctx, userId, args);
    const now = Date.now();
    await ensureSyncTarget(ctx, userId);
    const assetId = await ctx.db.insert("manualAssets", {
      userId,
      ...fields,
      createdAt: now,
      updatedAt: now,
    });
    await scheduleSnapshot(ctx, userId, SNAPSHOT_SOURCE);
    return assetId;
  },
});

/**
 * Replace an asset's editable fields with the form's: an optional field
 * left out (cost basis, commitment, linked loan, attributes) is cleared.
 * Its capital flows are not form fields and are kept.
 */
export const update = mutation({
  args: { assetId: v.id("manualAssets"), ...manualAssetFields },
  handler: async (ctx, { assetId, ...input }) => {
    const { userId } = await requireOwnedAsset(ctx, assetId);
    const fields = await toStoredFields(ctx, userId, input);
    await ctx.db.patch(assetId, { ...fields, updatedAt: Date.now() });
    await scheduleSnapshot(ctx, userId, SNAPSHOT_SOURCE);
  },
});

export const remove = mutation({
  args: { assetId: v.id("manualAssets") },
  handler: async (ctx, { assetId }) => {
    const { userId } = await requireOwnedAsset(ctx, assetId);
    await ctx.db.delete(assetId);
    await scheduleSnapshot(ctx, userId, SNAPSHOT_SOURCE);
  },
});

// ═══════════════════════════════════════════════════════════════
// Private equity capital account (ENG-352)
// ═══════════════════════════════════════════════════════════════

/**
 * The user's private-equity asset: owned, and in a subcategory that
 * records a capital account (services/portfolio/privateEquity.ts).
 */
async function requireCapitalAccount(
  ctx: MutationCtx,
  assetId: Id<"manualAssets">,
) {
  const owned = await requireOwnedAsset(ctx, assetId);
  if (!supportsCapitalAccount(owned.asset.category, owned.asset.subcategory)) {
    userError("capitalAccountNotSupported");
  }
  return owned;
}

/** The flow to store from the input: validated, its currency normalized. */
function toStoredFlow(asset: Doc<"manualAssets">, flow: CapitalFlow): CapitalFlow {
  const error = validateCapitalFlow(flow, Date.now());
  if (error) userError(error);
  return normalizeCapitalFlow(flow, asset.currency);
}

/** Record a capital call or a distribution; returns the new flow's id. */
export const addCapitalFlow = mutation({
  args: { assetId: v.id("manualAssets"), flow: capitalFlowInputValidator },
  handler: async (ctx, { assetId, flow }) => {
    const { userId, asset } = await requireCapitalAccount(ctx, assetId);
    const flows = asset.capitalFlows ?? [];
    if (flows.length >= CAPITAL_FLOW_MAX) userError("capitalFlowTooMany");
    const id = crypto.randomUUID();
    await ctx.db.patch(assetId, {
      capitalFlows: sortCapitalFlows([...flows, { id, ...toStoredFlow(asset, flow) }]),
      updatedAt: Date.now(),
    });
    // A call or distribution is a snapshot flow (lib/netWorth.ts, ENG-406)
    await scheduleSnapshot(ctx, userId, SNAPSHOT_SOURCE);
    return id;
  },
});

/** Replace one recorded flow (by its id) with the input. */
export const updateCapitalFlow = mutation({
  args: {
    assetId: v.id("manualAssets"),
    flowId: v.string(),
    flow: capitalFlowInputValidator,
  },
  handler: async (ctx, { assetId, flowId, flow }) => {
    const { userId, asset } = await requireCapitalAccount(ctx, assetId);
    const flows = asset.capitalFlows ?? [];
    if (!flows.some((f) => f.id === flowId)) userError("capitalFlowNotFound");
    const stored = toStoredFlow(asset, flow);
    await ctx.db.patch(assetId, {
      capitalFlows: sortCapitalFlows(
        flows.map((f) => (f.id === flowId ? { id: flowId, ...stored } : f)),
      ),
      updatedAt: Date.now(),
    });
    await scheduleSnapshot(ctx, userId, SNAPSHOT_SOURCE);
  },
});

export const removeCapitalFlow = mutation({
  args: { assetId: v.id("manualAssets"), flowId: v.string() },
  handler: async (ctx, { assetId, flowId }) => {
    const { userId, asset } = await requireCapitalAccount(ctx, assetId);
    const flows = asset.capitalFlows ?? [];
    if (!flows.some((f) => f.id === flowId)) userError("capitalFlowNotFound");
    await ctx.db.patch(assetId, {
      capitalFlows: flows.filter((f) => f.id !== flowId),
      updatedAt: Date.now(),
    });
    await scheduleSnapshot(ctx, userId, SNAPSHOT_SOURCE);
  },
});

/**
 * A private-equity asset's capital account, as the Capital tab reads it.
 * `account` is in the asset's own currency (a flow in another currency
 * converted at its date's rate; one without a rate is left out and
 * counted in `unconvertedFlows`), so its multiples and IRR are the fund's
 * own, unmoved by exchange rates. `eurPerUnit` is today's rate of that
 * currency, the one net worth values it at; null without a rate.
 * `accountInBase` is the same account in EUR with every flow at the rate
 * of its own date (privateEquity.ts capitalAccountInBase), what a total
 * across currencies pools (ENG-407); null when a rate is missing.
 */
export interface CapitalAccountRow {
  assetId: Id<"manualAssets">;
  userId: string;
  name: string;
  currency: string;
  eurPerUnit: number | null;
  account: {
    valuations: Doc<"manualAssets">["valuations"];
    flows: CapitalAccountFlow[];
    commitment: number | null;
    costBasis: number | null;
  };
  /**
   * `account` in EUR, each amount at its own date's rate
   * (capitalAccountAtDatedRates): what the PME compares with the EUR
   * benchmark closes (ENG-379). Null when an amount has no rate.
   */
  accountEur: CapitalAccountInput | null;
  /**
   * `account` in EUR with every flow at the rate of its own date and the
   * valuations at today's (capitalAccountInBase): what a total across
   * currencies pools (ENG-407). Null when a rate is missing.
   */
  accountInBase: CapitalAccountInput | null;
  /** The flows as recorded, each with its amount in the asset's currency */
  flows: (NonNullable<Doc<"manualAssets">["capitalFlows"]>[number] & {
    amountInAssetCurrency: number | null;
  })[];
  unconvertedFlows: number;
}

/**
 * The capital accounts of the private-equity assets of `userIds` (one
 * user, or a team's sharing members in teamViews.ts), largest NAV first.
 */
export async function capitalAccountsView(
  ctx: QueryCtx,
  userIds: readonly string[],
): Promise<CapitalAccountRow[]> {
  const assets = (
    await Promise.all(
      userIds.map((userId) =>
        ctx.db
          .query("manualAssets")
          .withIndex("by_user", (q) => q.eq("userId", userId))
          .collect(),
      ),
    )
  )
    .flat()
    .filter((a) => supportsCapitalAccount(a.category, a.subcategory));
  if (assets.length === 0) return [];

  const rates = await loadFxRates(ctx);
  const toBaseAmount = (amount: number, currency: string) => {
    const converted = toBase(amount, currency, rates);
    return converted.ok ? converted.value : null;
  };
  // A superset of loadCapitalAccountToBaseOn's dates (for accountInBase):
  // a flow in another currency, both currencies on its date
  const foreign = assets.flatMap((a) =>
    (a.capitalFlows ?? [])
      .filter((f) => f.currency !== undefined && f.currency !== a.currency)
      .flatMap((f) => [
        { date: f.date, currency: f.currency! },
        { date: f.date, currency: a.currency },
      ]),
  );
  // The asset's currency on every date of its account, for accountEur
  // (and the first valuation's, where accountInBase dates the cost basis)
  const dated = assets.flatMap((a) =>
    [...(a.capitalFlows ?? []), ...a.valuations].map((x) => ({
      date: x.date,
      currency: a.currency,
    })),
  );
  const toBaseOn = await loadToBaseOn(ctx, [...foreign, ...dated]);

  const rows = assets.map((asset): CapitalAccountRow => {
    const toEur = toBase(1, asset.currency, rates);
    const flows = (asset.capitalFlows ?? []).map((f) => {
      if (f.currency === undefined || f.currency === asset.currency) {
        return { ...f, amountInAssetCurrency: f.amount };
      }
      const base = toBaseOn(f.amount, f.currency, f.date);
      const unit = toBaseOn(1, asset.currency, f.date);
      return {
        ...f,
        amountInAssetCurrency: base !== null && unit ? base / unit : null,
      };
    });
    const account = {
      valuations: asset.valuations,
      flows: flows.flatMap((f) =>
        f.amountInAssetCurrency === null
          ? []
          : [{ date: f.date, type: f.type, amount: f.amountInAssetCurrency }],
      ),
      commitment: asset.commitment ?? null,
      costBasis: asset.costBasis ?? null,
    };
    return {
      assetId: asset._id,
      userId: asset.userId,
      name: asset.name,
      currency: asset.currency,
      eurPerUnit: toEur.ok ? toEur.value : null,
      account,
      accountEur: capitalAccountAtDatedRates(account, (amount, date) =>
        toBaseOn(amount, asset.currency, date),
      ),
      accountInBase: capitalAccountInBase(asset, toBaseOn, toBaseAmount),
      flows,
      unconvertedFlows: flows.filter((f) => f.amountInAssetCurrency === null).length,
    };
  });
  const navEur = (r: CapitalAccountRow) =>
    (latestValuation(r.account.valuations)?.value ?? 0) * (r.eurPerUnit ?? 0);
  return rows.sort((a, b) => navEur(b) - navEur(a));
}

/** The user's private-equity capital accounts (the Capital tab). */
export const getCapitalAccounts = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getUserId(ctx);
    if (!userId) return [];
    return await capitalAccountsView(ctx, [userId]);
  },
});

/**
 * Unlink a deleted loan from the assets it financed (loans.ts deleteLoan),
 * so no asset points at a loan that no longer exists.
 */
export async function unlinkLoan(
  ctx: MutationCtx,
  userId: string,
  loanId: Id<"loans">,
): Promise<void> {
  const assets = await ctx.db
    .query("manualAssets")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  for (const asset of assets) {
    if (asset.linkedLoanId === loanId) {
      await ctx.db.patch(asset._id, { linkedLoanId: undefined });
    }
  }
}
