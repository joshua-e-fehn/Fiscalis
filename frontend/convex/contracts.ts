import { v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
} from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { getOwnedDoc, getUserId } from "./lib/auth";
import { notify } from "./lib/notifications";
import { loadFxRates } from "./fxRates";
import { toBase, type FxRates } from "../../services/finance/currency";
import {
  aggregateGlobalMerchantPriors,
  cadenceMonthlyMultiplier,
  contractCancellationDeadlineNotification,
  contractOverdueNotification,
  contractPriceChangeNotification,
  detectContracts,
  globalKeyFor,
  needsDisplayNameCleanup,
  stripMerchantSuffix,
  suggestContractMerges,
  suggestLoanLinks,
  type ContractCadence,
  type ContractCategory,
  type ContractFeedbackOutcome,
  type ContractInputTransaction,
  type ContractSourceHealth,
  type ExistingContractSnapshot,
} from "../../services/contracts";
import {
  contractCadenceValidator,
  contractCategoryValidator,
  contractDirectionValidator,
  contractOverridesValidator,
} from "./schema";

const ENGINE_VERSION = 2;
const HISTORY_WINDOW_DAYS = 735;

/** Append a structured closed-loop learning event to `contractFeedback`. */
async function recordContractFeedback(
  ctx: MutationCtx,
  userId: string,
  contract: Doc<"contracts">,
  outcome: ContractFeedbackOutcome,
  extra?: {
    overrideCategory?: ContractCategory;
    overrideCadence?: ContractCadence;
    now?: number;
  },
) {
  const now = extra?.now ?? Date.now();
  const baseKey = stripMerchantSuffix(contract.merchantKey);
  const gKey =
    contract.occurrenceCount >= 2
      ? globalKeyFor({
          merchantKey: contract.merchantKey,
          source: contract.source,
          direction: contract.direction,
          reasons: contract.confidenceReasons,
        })
      : null;

  await ctx.db.insert("contractFeedback", {
    userId,
    contractId: contract._id,
    outcome,
    merchantKey: baseKey,
    ...(gKey ? { globalKey: gKey } : {}),
    direction: contract.direction,
    category: contract.category,
    confidence: contract.confidence,
    baseConfidence: contract.baseConfidence ?? contract.confidence,
    confidenceTier: contract.confidenceTier,
    occurrenceCount: contract.occurrenceCount,
    cadence: contract.cadence,
    amountModel: contract.amountModel,
    reasons: contract.confidenceReasons,
    ...(extra?.overrideCategory
      ? { overrideCategory: extra.overrideCategory }
      : {}),
    ...(extra?.overrideCadence
      ? { overrideCadence: extra.overrideCadence }
      : {}),
    createdAt: now,
  });
}

function isoDateDaysAgo(nowMs: number, days: number): string {
  return new Date(nowMs - days * 86_400_000).toISOString().slice(0, 10);
}

function resolveContract(c: Doc<"contracts">, rates: FxRates) {
  const ov = c.overrides;
  const displayName = ov?.displayName ?? c.displayName;
  const category = ov?.category ?? c.category;
  const cadence = ov?.cadence ?? c.cadence;
  const expectedAmount = ov?.expectedAmount ?? c.expectedAmount;
  const nextExpectedDate = ov?.nextExpectedDate ?? c.nextExpectedDate;
  const lifecycleState = ov?.endedOn ? "ended" : c.lifecycleState;
  const monthlyEquivalent = Number(
    (expectedAmount * cadenceMonthlyMultiplier(cadence)).toFixed(2),
  );
  const annualEquivalent = Number((monthlyEquivalent * 12).toFixed(2));
  const eurConv = toBase(monthlyEquivalent, c.currency, rates);
  const monthlyEquivalentEur = eurConv.ok ? eurConv.value : undefined;

  return {
    ...c,
    resolvedDisplayName: displayName,
    resolvedCategory: category,
    resolvedCadence: cadence,
    resolvedExpectedAmount: expectedAmount,
    resolvedNextExpectedDate: nextExpectedDate,
    resolvedLifecycleState: lifecycleState,
    resolvedMonthlyEquivalent: monthlyEquivalent,
    resolvedAnnualEquivalent: annualEquivalent,
    monthlyEquivalentEur,
  };
}

/**
 * List all contracts for the signed-in user (resolved with user overrides and
 * EUR monthly equivalents for display-currency conversion on the frontend).
 */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getUserId(ctx);
    if (!userId) return null;

    const [rows, rates] = await Promise.all([
      ctx.db
        .query("contracts")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
      loadFxRates(ctx),
    ]);

    return rows
      .map((c) => resolveContract(c, rates))
      .sort(
        (a, b) =>
          (b.monthlyEquivalentEur ?? b.resolvedMonthlyEquivalent) -
          (a.monthlyEquivalentEur ?? a.resolvedMonthlyEquivalent),
      );
  },
});

/**
 * KPI summary + coverage metadata for the /contracts header & empty states.
 * Strict auto-display rule: Needs Review items are excluded from KPI totals
 * until confirmed (or high-confidence).
 */
export const summary = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getUserId(ctx);
    if (!userId) return null;

    const [rows, rates, plaidItems, paypalConns, state] = await Promise.all([
      ctx.db
        .query("contracts")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
      loadFxRates(ctx),
      ctx.db
        .query("plaidItems")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
      ctx.db
        .query("paypalConnections")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
      ctx.db
        .query("contractDetectionState")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .first(),
    ]);

    const todayIso = new Date().toISOString().slice(0, 10);
    const in30DaysIso = new Date(Date.now() + 30 * 86_400_000)
      .toISOString()
      .slice(0, 10);

    let monthlyOutgoingEur = 0;
    let monthlyIncomeEur = 0;
    let activeExpenseCount = 0;
    let activeIncomeCount = 0;
    let reviewCount = 0;
    let upcoming30DaysCount = 0;

    for (const raw of rows) {
      if (raw.userStatus === "dismissed") continue;
      const c = resolveContract(raw, rates);
      const isActiveLifecycle =
        c.resolvedLifecycleState === "active" ||
        c.resolvedLifecycleState === "candidate" ||
        c.resolvedLifecycleState === "overdue" ||
        c.resolvedLifecycleState === "stale";
      const isCommitted =
        c.userStatus === "confirmed" ||
        (c.userStatus === "unreviewed" && c.confidenceTier === "high");

      if (c.userStatus === "unreviewed" && c.confidenceTier === "review") {
        reviewCount++;
        continue;
      }

      if (isCommitted && isActiveLifecycle) {
        const eur = c.monthlyEquivalentEur ?? 0;
        if (c.direction === "expense") {
          monthlyOutgoingEur += eur;
          activeExpenseCount++;
        } else {
          monthlyIncomeEur += eur;
          activeIncomeCount++;
        }
        if (
          c.resolvedNextExpectedDate &&
          c.resolvedNextExpectedDate >= todayIso &&
          c.resolvedNextExpectedDate <= in30DaysIso
        ) {
          upcoming30DaysCount++;
        }
      }
    }

    const hasBankOrPaypal = plaidItems.length > 0 || paypalConns.length > 0;
    const itemsNeedingReauth = plaidItems.filter(
      (i) => i.status === "error" || i.status === "pending_reauth",
    ).length;

    return {
      monthlyOutgoingEur: Number(monthlyOutgoingEur.toFixed(2)),
      monthlyIncomeEur: Number(monthlyIncomeEur.toFixed(2)),
      netMonthlyEur: Number((monthlyIncomeEur - monthlyOutgoingEur).toFixed(2)),
      activeCount: activeExpenseCount + activeIncomeCount,
      activeExpenseCount,
      activeIncomeCount,
      reviewCount,
      upcoming30DaysCount,
      hasBankOrPaypal,
      itemsNeedingReauth,
      historyDays: state?.historyDays ?? 0,
      lastRunAt: state?.lastRunAt ?? null,
    };
  },
});

/**
 * Detail view for one contract + its matched transactions (newest first).
 */
export const detail = query({
  args: { contractId: v.id("contracts") },
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) return null;

    const contract = await getOwnedDoc(ctx, userId, args.contractId);
    if (!contract) return null;

    const [txns, rates] = await Promise.all([
      ctx.db
        .query("contractTransactions")
        .withIndex("by_contract", (q) => q.eq("contractId", args.contractId))
        .order("desc")
        .collect(),
      loadFxRates(ctx),
    ]);

    return {
      contract: resolveContract(contract, rates),
      transactions: txns,
    };
  },
});

/** Confirm a detected contract (promotes from Needs Review to Active). */
export const confirm = mutation({
  args: { contractId: v.id("contracts") },
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const contract = await getOwnedDoc(ctx, userId, args.contractId);
    if (!contract) throw new Error("Contract not found");

    const now = Date.now();
    await ctx.db.patch(contract._id, {
      userStatus: "confirmed",
      lifecycleState:
        contract.lifecycleState === "candidate"
          ? "active"
          : contract.lifecycleState,
      updatedAt: now,
    });

    await recordContractFeedback(ctx, userId, contract, "confirm", { now });
  },
});

/** Dismiss a detected contract and record a tombstone rule so re-detection stays quiet. */
export const dismiss = mutation({
  args: { contractId: v.id("contracts") },
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const contract = await getOwnedDoc(ctx, userId, args.contractId);
    if (!contract) throw new Error("Contract not found");

    const now = Date.now();
    await ctx.db.patch(contract._id, {
      userStatus: "dismissed",
      updatedAt: now,
    });

    await ctx.db.insert("contractRules", {
      userId,
      kind: "dismiss",
      merchantKeys: [contract.merchantKey],
      targetContractId: contract._id,
      createdAt: now,
    });

    await recordContractFeedback(ctx, userId, contract, "dismiss", { now });
  },
});

/** Restore a dismissed or cancelled contract back to active/unreviewed. */
export const restore = mutation({
  args: { contractId: v.id("contracts") },
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const contract = await getOwnedDoc(ctx, userId, args.contractId);
    if (!contract) throw new Error("Contract not found");

    const now = Date.now();
    const cleanedOverrides = contract.overrides
      ? { ...contract.overrides, endedOn: undefined }
      : undefined;

    await ctx.db.patch(contract._id, {
      userStatus: "confirmed",
      lifecycleState:
        contract.lifecycleState === "ended" || contract.lifecycleState === "candidate"
          ? "active"
          : contract.lifecycleState,
      overrides: cleanedOverrides,
      updatedAt: now,
    });

    // Remove any dismiss rules targeting this contract
    const rules = await ctx.db
      .query("contractRules")
      .withIndex("by_user_target", (q) =>
        q.eq("userId", userId).eq("targetContractId", contract._id),
      )
      .collect();
    for (const r of rules) {
      if (r.kind === "dismiss") await ctx.db.delete(r._id);
    }

    await recordContractFeedback(ctx, userId, contract, "restore", { now });
  },
});

/** Edit user overrides (displayName, category, cadence, amount, noticePeriodDays, contractEndDate, notes). */
export const updateOverrides = mutation({
  args: {
    contractId: v.id("contracts"),
    overrides: contractOverridesValidator,
  },
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const contract = await getOwnedDoc(ctx, userId, args.contractId);
    if (!contract) throw new Error("Contract not found");

    const merged = {
      ...(contract.overrides ?? {}),
      ...args.overrides,
    };
    const now = Date.now();
    await ctx.db.patch(contract._id, {
      overrides: merged,
      userStatus:
        contract.userStatus === "unreviewed" ? "confirmed" : contract.userStatus,
      updatedAt: now,
    });

    if (args.overrides.category || args.overrides.cadence) {
      await recordContractFeedback(ctx, userId, contract, "override", {
        overrideCategory: args.overrides.category,
        overrideCadence: args.overrides.cadence,
        now,
      });
    }
  },
});

/** Mark a contract as cancelled/ended without losing its history. */
export const markCancelled = mutation({
  args: {
    contractId: v.id("contracts"),
    endedOn: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const contract = await getOwnedDoc(ctx, userId, args.contractId);
    if (!contract) throw new Error("Contract not found");

    const now = Date.now();
    const endedOn = args.endedOn ?? new Date(now).toISOString().slice(0, 10);
    await ctx.db.patch(contract._id, {
      lifecycleState: "ended",
      overrides: {
        ...(contract.overrides ?? {}),
        endedOn,
      },
      updatedAt: now,
    });

    await recordContractFeedback(ctx, userId, contract, "cancel", { now });
  },
});

/** Create a manual contract (expense or recurring income). */
export const createManual = mutation({
  args: {
    direction: contractDirectionValidator,
    displayName: v.string(),
    category: contractCategoryValidator,
    cadence: contractCadenceValidator,
    expectedAmount: v.number(),
    currency: v.string(),
    nextExpectedDate: v.optional(v.string()),
    noticePeriodDays: v.optional(v.number()),
    contractEndDate: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    const amount = Math.abs(args.expectedAmount);
    const monthlyEquivalent = Number(
      (amount * cadenceMonthlyMultiplier(args.cadence)).toFixed(2),
    );
    const annualEquivalent = Number((monthlyEquivalent * 12).toFixed(2));
    const slug = args.displayName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");

    return await ctx.db.insert("contracts", {
      userId,
      source: "manual",
      direction: args.direction,
      merchantKey: `manual:${slug || "contract"}:${now}`,
      displayName: args.displayName.trim(),
      category: args.category,
      cadence: args.cadence,
      amountModel: "fixed",
      expectedAmount: amount,
      currency: args.currency.toUpperCase(),
      monthlyEquivalent,
      annualEquivalent,
      firstChargeDate: today,
      lastChargeDate: today,
      nextExpectedDate: args.nextExpectedDate,
      occurrenceCount: 0,
      lifecycleState: "active",
      confidence: 1,
      confidenceTier: "high",
      confidenceReasons: ["manual"],
      userStatus: "confirmed",
      overrides:
        args.noticePeriodDays !== undefined ||
        args.contractEndDate !== undefined ||
        args.notes !== undefined
          ? {
              noticePeriodDays: args.noticePeriodDays,
              contractEndDate: args.contractEndDate,
              notes: args.notes,
            }
          : undefined,
      sourceConnectionIds: [],
      engineVersion: ENGINE_VERSION,
      createdAt: now,
      updatedAt: now,
    });
  },
});

/** Delete a manual contract (auto-detected contracts should be dismissed instead). */
export const deleteManual = mutation({
  args: { contractId: v.id("contracts") },
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const contract = await getOwnedDoc(ctx, userId, args.contractId);
    if (!contract) throw new Error("Contract not found");

    const txns = await ctx.db
      .query("contractTransactions")
      .withIndex("by_contract", (q) => q.eq("contractId", contract._id))
      .collect();
    for (const t of txns) {
      await ctx.db.delete(t._id);
    }
    await ctx.db.delete(contract._id);
  },
});

/** User-triggered re-scan of their Plaid + PayPal transactions. */
export const requestRedetect = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await getUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    await ctx.scheduler.runAfter(0, internal.contracts.detectForUser, {
      userId,
    });
    return { scheduled: true };
  },
});

/**
 * 1-click Merge and Loan-Link suggestions for the /contracts page, plus the
 * user's active loans for the detail dialog's loan picker.
 */
export const suggestions = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getUserId(ctx);
    if (!userId) return null;

    const [rows, loans, rates] = await Promise.all([
      ctx.db
        .query("contracts")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
      ctx.db
        .query("loans")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
      loadFxRates(ctx),
    ]);

    const contractInputs = rows.map((raw) => {
      const c = resolveContract(raw, rates);
      return {
        id: String(c._id),
        direction: c.direction,
        displayName: c.resolvedDisplayName,
        merchantKey: c.merchantKey,
        cadence: c.resolvedCadence,
        expectedAmount: c.resolvedExpectedAmount,
        currency: c.currency,
        firstChargeDate: c.firstChargeDate,
        lastChargeDate: c.lastChargeDate,
        userStatus: c.userStatus,
        lifecycleState: c.resolvedLifecycleState,
        linkedLoanId: c.linkedLoanId ? String(c.linkedLoanId) : undefined,
      };
    });

    const loanInputs = loans.map((l) => ({
      id: String(l._id),
      name: l.name,
      lender: l.lender,
      scheduledPayment: l.scheduledPayment,
      currency: l.currency,
      status: l.status,
    }));

    return {
      mergeSuggestions: suggestContractMerges(contractInputs),
      loanLinkSuggestions: suggestLoanLinks(contractInputs, loanInputs),
      activeLoans: loans
        .filter((l) => l.status === "active")
        .map((l) => ({
          _id: l._id,
          name: l.name,
          lender: l.lender,
          scheduledPayment: l.scheduledPayment,
          currency: l.currency,
        })),
    };
  },
});

/**
 * Merge two contracts into `primaryId`: moves all transaction links, saves a
 * durable must-link `merge` rule in `contractRules`, and deletes `secondaryId`.
 */
export const merge = mutation({
  args: {
    primaryId: v.id("contracts"),
    secondaryId: v.id("contracts"),
  },
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    if (args.primaryId === args.secondaryId) {
      throw new Error("Cannot merge a contract with itself");
    }

    const [primary, secondary] = await Promise.all([
      getOwnedDoc(ctx, userId, args.primaryId),
      getOwnedDoc(ctx, userId, args.secondaryId),
    ]);
    if (!primary || !secondary) throw new Error("Contract not found");
    if (
      primary.direction !== secondary.direction ||
      primary.currency.toUpperCase() !== secondary.currency.toUpperCase()
    ) {
      throw new Error(
        "Only contracts with the same direction and currency can be merged",
      );
    }

    const now = Date.now();
    const [primaryLinks, secondaryLinks] = await Promise.all([
      ctx.db
        .query("contractTransactions")
        .withIndex("by_contract", (q) => q.eq("contractId", primary._id))
        .collect(),
      ctx.db
        .query("contractTransactions")
        .withIndex("by_contract", (q) => q.eq("contractId", secondary._id))
        .collect(),
    ]);

    const primaryTxnKeys = new Set(primaryLinks.map((l) => l.txnKey));
    let movedCount = 0;
    for (const link of secondaryLinks) {
      if (primaryTxnKeys.has(link.txnKey)) {
        await ctx.db.delete(link._id);
      } else {
        await ctx.db.patch(link._id, { contractId: primary._id, pinned: true });
        movedCount++;
      }
    }

    const earliest =
      secondary.firstChargeDate < primary.firstChargeDate
        ? secondary.firstChargeDate
        : primary.firstChargeDate;
    const latest =
      secondary.lastChargeDate > primary.lastChargeDate
        ? secondary.lastChargeDate
        : primary.lastChargeDate;

    const mergedOverrides =
      primary.overrides || secondary.overrides
        ? {
            ...(secondary.overrides ?? {}),
            ...(primary.overrides ?? {}),
            ...(primary.overrides?.notes &&
            secondary.overrides?.notes &&
            primary.overrides.notes !== secondary.overrides.notes
              ? {
                  notes: `${primary.overrides.notes}\n${secondary.overrides.notes}`,
                }
              : {}),
          }
        : undefined;

    await ctx.db.patch(primary._id, {
      firstChargeDate: earliest,
      lastChargeDate: latest,
      occurrenceCount: primaryLinks.length + movedCount,
      userStatus: "confirmed",
      linkedLoanId: primary.linkedLoanId ?? secondary.linkedLoanId,
      ...(mergedOverrides ? { overrides: mergedOverrides } : {}),
      updatedAt: now,
    });

    await ctx.db.insert("contractRules", {
      userId,
      kind: "merge",
      merchantKeys: [
        primary.merchantKey.split("#")[0],
        secondary.merchantKey.split("#")[0],
      ],
      targetContractId: primary._id,
      createdAt: now,
    });

    await recordContractFeedback(ctx, userId, primary, "merge", { now });
    await ctx.db.delete(secondary._id);
    return { mergedInto: primary._id };
  },
});

/**
 * Split selected transactions out of `sourceContractId` into a new pinned
 * contract so misgrouped charges stay separated across re-detections.
 */
export const splitTransactions = mutation({
  args: {
    sourceContractId: v.id("contracts"),
    txnIds: v.array(v.id("contractTransactions")),
    newDisplayName: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    if (args.txnIds.length === 0) throw new Error("Select at least one transaction");

    const source = await getOwnedDoc(ctx, userId, args.sourceContractId);
    if (!source) throw new Error("Contract not found");

    const selected: Doc<"contractTransactions">[] = [];
    for (const id of args.txnIds) {
      const link = await getOwnedDoc(ctx, userId, id);
      if (link && link.contractId === source._id) {
        selected.push(link);
      }
    }
    if (selected.length === 0) throw new Error("No matching transactions found");

    selected.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const avgAmount =
      selected.reduce((s, t) => s + t.amount, 0) / selected.length;
    const roundedAmt = Number(avgAmount.toFixed(2));
    const monthlyEq = Number(
      (roundedAmt * cadenceMonthlyMultiplier(source.cadence)).toFixed(2),
    );
    const now = Date.now();

    const newContractId = await ctx.db.insert("contracts", {
      userId,
      source: "manual",
      direction: source.direction,
      merchantKey: `${source.merchantKey}#split:${now}`,
      displayName: args.newDisplayName?.trim() || `${source.displayName} (Split)`,
      category: source.category,
      cadence: source.cadence,
      amountModel: "fixed",
      expectedAmount: roundedAmt,
      currency: source.currency,
      monthlyEquivalent: monthlyEq,
      annualEquivalent: Number((monthlyEq * 12).toFixed(2)),
      firstChargeDate: selected[0].date,
      lastChargeDate: selected[selected.length - 1].date,
      nextExpectedDate: source.nextExpectedDate,
      occurrenceCount: selected.length,
      lifecycleState: "active",
      confidence: 1,
      confidenceTier: "high",
      confidenceReasons: ["manual"],
      userStatus: "confirmed",
      sourceConnectionIds: source.sourceConnectionIds,
      engineVersion: ENGINE_VERSION,
      createdAt: now,
      updatedAt: now,
    });

    for (const link of selected) {
      await ctx.db.patch(link._id, {
        contractId: newContractId,
        pinned: true,
      });
    }

    // Persist a split rule with pinnedTxnKeys so re-detection never re-attaches them
    await ctx.db.insert("contractRules", {
      userId,
      kind: "split",
      merchantKeys: [stripMerchantSuffix(source.merchantKey)],
      targetContractId: newContractId,
      pinnedTxnKeys: selected.map((l) => l.txnKey),
      createdAt: now,
    });

    await recordContractFeedback(ctx, userId, source, "split", { now });

    const remaining = await ctx.db
      .query("contractTransactions")
      .withIndex("by_contract", (q) => q.eq("contractId", source._id))
      .collect();
    if (remaining.length === 0) {
      await ctx.db.delete(source._id);
    } else {
      remaining.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      const remAvg =
        remaining.reduce((s, t) => s + t.amount, 0) / remaining.length;
      const remRounded = Number(remAvg.toFixed(2));
      const remMonthly = Number(
        (remRounded * cadenceMonthlyMultiplier(source.cadence)).toFixed(2),
      );
      await ctx.db.patch(source._id, {
        expectedAmount: remRounded,
        monthlyEquivalent: remMonthly,
        annualEquivalent: Number((remMonthly * 12).toFixed(2)),
        firstChargeDate: remaining[0].date,
        lastChargeDate: remaining[remaining.length - 1].date,
        occurrenceCount: remaining.length,
        updatedAt: now,
      });
    }

    return { newContractId };
  },
});

/** Link a contract to an existing loan in /liabilities/loans. */
export const linkLoan = mutation({
  args: {
    contractId: v.id("contracts"),
    loanId: v.id("loans"),
  },
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const [contract, loan] = await Promise.all([
      getOwnedDoc(ctx, userId, args.contractId),
      getOwnedDoc(ctx, userId, args.loanId),
    ]);
    if (!contract) throw new Error("Contract not found");
    if (!loan) throw new Error("Loan not found");

    await ctx.db.patch(contract._id, {
      linkedLoanId: loan._id,
      userStatus:
        contract.userStatus === "unreviewed" ? "confirmed" : contract.userStatus,
      updatedAt: Date.now(),
    });
  },
});

/** Unlink a contract from its loan. */
export const unlinkLoan = mutation({
  args: { contractId: v.id("contracts") },
  handler: async (ctx, args) => {
    const userId = await getUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const contract = await getOwnedDoc(ctx, userId, args.contractId);
    if (!contract) throw new Error("Contract not found");

    await ctx.db.patch(contract._id, {
      linkedLoanId: undefined,
      updatedAt: Date.now(),
    });
  },
});

/** Internal lookup of already-cached normalized merchant keys for optional LLM enrichment. */
export const getCachedMerchantKeysInternal = internalQuery({
  args: { normalizedKeys: v.array(v.string()) },
  handler: async (ctx, args): Promise<string[]> => {
    const found: string[] = [];
    for (const key of args.normalizedKeys) {
      const row = await ctx.db
        .query("merchantKnowledge")
        .withIndex("by_key", (q) => q.eq("normalizedKey", key))
        .first();
      if (row) found.push(key);
    }
    return found;
  },
});

/** Store anonymized LLM merchant enrichment entries in the global cache. */
export const saveMerchantKnowledgeInternal = internalMutation({
  args: {
    modelVersion: v.string(),
    entries: v.array(
      v.object({
        normalizedKey: v.string(),
        canonicalName: v.string(),
        category: contractCategoryValidator,
        isLikelyContract: v.boolean(),
        typicalCadence: v.optional(contractCadenceValidator),
        confidence: v.number(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    for (const entry of args.entries) {
      const existing = await ctx.db
        .query("merchantKnowledge")
        .withIndex("by_key", (q) => q.eq("normalizedKey", entry.normalizedKey))
        .first();
      if (existing) {
        await ctx.db.patch(existing._id, {
          ...entry,
          modelVersion: args.modelVersion,
          updatedAt: now,
        });
      } else {
        await ctx.db.insert("merchantKnowledge", {
          ...entry,
          modelVersion: args.modelVersion,
          updatedAt: now,
        });
      }
    }
  },
});

/**
 * Daily cron job (07:00 UTC): emit 14d / 3d in-app notifications for contracts
 * with an approaching Kündigungsfrist (contractEndDate - noticePeriodDays).
 */
export const checkContractDeadlines = internalMutation({
  args: {},
  handler: async (ctx) => {
    const asOfIso = new Date().toISOString().slice(0, 10);
    const allContracts = await ctx.db.query("contracts").collect();
    let notified = 0;

    for (const c of allContracts) {
      if (c.userStatus === "dismissed" || c.lifecycleState === "ended") continue;
      const endDate = c.overrides?.contractEndDate;
      const noticeDays = c.overrides?.noticePeriodDays;
      if (!endDate || noticeDays === undefined) continue;

      const alert = contractCancellationDeadlineNotification({
        contractId: String(c._id),
        displayName: c.overrides?.displayName ?? c.displayName,
        contractEndDate: endDate,
        noticePeriodDays: noticeDays,
        asOfIso,
      });
      if (alert) {
        await notify(ctx, c.userId, alert);
        notified++;
      }
    }
    return { notified };
  },
});

/**
 * Internal atomic detection runner.
 * Reads up to 24 months of Plaid + PayPal transactions, runs the pure
 * `services/contracts/` engine, and upserts detected contracts while
 * preserving all user confirmations, dismissals, overrides, and manual entries.
 */
export const detectForUser = internalMutation({
  args: { userId: v.string() },
  handler: async (ctx, args) => {
    const now = Date.now();
    const asOfIso = new Date(now).toISOString().slice(0, 10);
    const cutoffIso = isoDateDaysAgo(now, HISTORY_WINDOW_DAYS);

    const [
      plaidTxns,
      paypalTxns,
      plaidItems,
      plaidAccounts,
      paypalConns,
      existingContracts,
      rules,
      prevState,
      userFeedbackRows,
      globalPriorRows,
    ] = await Promise.all([
      ctx.db
        .query("plaidTransactions")
        .withIndex("by_date", (q) =>
          q.eq("userId", args.userId).gte("date", cutoffIso),
        )
        .collect(),
      ctx.db
        .query("paypalTransactions")
        .withIndex("by_user_date", (q) =>
          q.eq("userId", args.userId).gte("date", cutoffIso),
        )
        .collect(),
      ctx.db
        .query("plaidItems")
        .withIndex("by_user", (q) => q.eq("userId", args.userId))
        .collect(),
      ctx.db
        .query("plaidAccounts")
        .withIndex("by_user", (q) => q.eq("userId", args.userId))
        .collect(),
      ctx.db
        .query("paypalConnections")
        .withIndex("by_user", (q) => q.eq("userId", args.userId))
        .collect(),
      ctx.db
        .query("contracts")
        .withIndex("by_user", (q) => q.eq("userId", args.userId))
        .collect(),
      ctx.db
        .query("contractRules")
        .withIndex("by_user", (q) => q.eq("userId", args.userId))
        .collect(),
      ctx.db
        .query("contractDetectionState")
        .withIndex("by_user", (q) => q.eq("userId", args.userId))
        .first(),
      ctx.db
        .query("contractFeedback")
        .withIndex("by_user", (q) => q.eq("userId", args.userId))
        .collect(),
      ctx.db.query("merchantPriors").collect(),
    ]);

    const accountById = new Map(plaidAccounts.map((a) => [a.accountId, a]));

    // Build unified Plaid + PayPal input stream
    const inputs: ContractInputTransaction[] = [];
    let earliestSeenIso: string | undefined;

    for (const t of plaidTxns) {
      if (!earliestSeenIso || t.date < earliestSeenIso) earliestSeenIso = t.date;
      const acct = accountById.get(t.accountId);
      inputs.push({
        txnKey: `plaid:${t.plaidTransactionId}`,
        source: "plaid",
        sourceConnectionId: t.itemId ?? acct?.itemId ?? "plaid-unknown",
        accountId: t.accountId,
        signedOutflowAmount: t.amount, // Plaid: positive = outflow
        currency: t.currency ?? acct?.currency ?? "EUR",
        date: t.date,
        authorizedDate: t.authorizedDate,
        pending: t.pending,
        pendingTransactionId: t.pendingTransactionId,
        isMatchedPaypalBankLeg: Boolean(t.paypalMatchId),
        name: t.name,
        merchantName: t.merchantName,
        merchantEntityId: t.merchantEntityId,
        originalDescription: t.originalDescription,
        counterpartyName: t.counterpartyName,
        counterpartyEntityId: t.counterpartyEntityId,
        category: t.category,
        pfcPrimary: t.pfcPrimary,
        pfcDetailed: t.pfcDetailed,
        paymentChannel: t.paymentChannel,
        transactionCode: t.transactionCode,
      });
    }

    for (const t of paypalTxns) {
      if (!earliestSeenIso || t.date < earliestSeenIso) earliestSeenIso = t.date;
      inputs.push({
        txnKey: `paypal:${t.paypalTransactionId}`,
        source: "paypal",
        sourceConnectionId: String(t.connectionId),
        accountId: String(t.connectionId),
        // PayPal gross is negative for money out -> negate to match engine convention
        signedOutflowAmount: -t.gross,
        currency: t.currency,
        date: t.date,
        pending: false,
        name: t.counterpartyName ?? t.description ?? t.type ?? "PayPal",
        merchantName: t.counterpartyName,
        counterpartyName: t.counterpartyName,
        originalDescription: t.description,
      });
    }

    // Source health for stale-feed freeze
    const sourceHealth: ContractSourceHealth[] = [
      ...plaidItems.map((i) => ({
        sourceConnectionId: i.itemId,
        status: i.status,
        lastSyncedAt: i.transactionsSyncedAt ?? i.updatedAt,
      })),
      ...paypalConns.map((p) => ({
        sourceConnectionId: String(p._id),
        status:
          p.status === "active" || p.status === "syncing"
            ? ("active" as const)
            : p.status === "needs_reauth"
              ? ("needs_reauth" as const)
              : p.status === "disconnected"
                ? ("disconnected" as const)
                : ("error" as const),
        lastSyncedAt: p.lastSyncedAt ?? p.updatedAt,
      })),
    ];

    // Load existing transaction links for Jaccard identity reconciliation
    const existingSnapshots: ExistingContractSnapshot[] = [];
    for (const c of existingContracts) {
      const links = await ctx.db
        .query("contractTransactions")
        .withIndex("by_contract", (q) => q.eq("contractId", c._id))
        .collect();
      existingSnapshots.push({
        id: String(c._id),
        source: c.source,
        direction: c.direction,
        merchantKey: c.merchantKey,
        cadence: c.cadence,
        userStatus: c.userStatus,
        overrides: c.overrides,
        txnKeys: links.map((l) => l.txnKey),
      });
    }

    const result = detectContracts({
      transactions: inputs,
      sourceHealth,
      existingContracts: existingSnapshots,
      rules: rules.map((r) => ({
        kind: r.kind,
        merchantKeys: r.merchantKeys,
        targetContractId: r.targetContractId ? String(r.targetContractId) : undefined,
        pinnedTxnKeys: r.pinnedTxnKeys,
      })),
      asOfIso,
      learning: {
        userFeedback: userFeedbackRows.map((f) => ({
          userId: f.userId,
          contractId: String(f.contractId),
          outcome: f.outcome,
          merchantKey: f.merchantKey,
          globalKey: f.globalKey,
          direction: f.direction,
          category: f.category,
          amountModel: f.amountModel,
          confidence: f.confidence,
          baseConfidence: f.baseConfidence,
          overrideCategory: f.overrideCategory,
          overrideCadence: f.overrideCadence,
          createdAt: f.createdAt,
        })),
        globalPriors: globalPriorRows.map((p) => ({
          globalKey: p.globalKey,
          direction: p.direction,
          distinctUsers: p.distinctUsers,
          n: p.n,
          confirm: p.confirm,
          expected: p.expected,
          consensusCategory: p.consensusCategory,
          consensusCadence: p.consensusCadence,
          computedAt: p.computedAt,
        })),
      },
    });

    const existingById = new Map(existingContracts.map((c) => [String(c._id), c]));
    const ambiguousKeysForLlm: string[] = [];
    const labelsByKeyForLlm: Record<string, string> = {};

    for (const det of result.contracts) {
      const existing = det.existingId ? existingById.get(det.existingId) : undefined;

      // Apply cached global anonymized LLM enrichment when available
      const baseKey = det.merchantKey.split("#")[0];
      const cachedKnowledge = await ctx.db
        .query("merchantKnowledge")
        .withIndex("by_key", (q) => q.eq("normalizedKey", baseKey))
        .first();
      const hasTrustedKnowledge =
        cachedKnowledge !== null &&
        cachedKnowledge.confidence >= 0.6 &&
        cachedKnowledge.canonicalName.trim().length >= 2;
      const enrichedDisplayName = hasTrustedKnowledge
        ? cachedKnowledge.canonicalName.trim()
        : det.displayName;
      const enrichedCategory =
        hasTrustedKnowledge && det.category === "other"
          ? cachedKnowledge.category
          : det.category;
      // Zero-PII gate: never send P2P rent (landlord names), manual, or fac:* keys to third-party LLM
      const llmEligible =
        globalKeyFor({
          merchantKey: det.merchantKey,
          source: "detected",
          direction: det.direction,
          reasons: det.confidenceReasons,
          allowIncome: true,
        }) !== null;
      if (
        llmEligible &&
        !cachedKnowledge &&
        (det.confidenceTier === "review" ||
          det.category === "other" ||
          needsDisplayNameCleanup(det.displayName))
      ) {
        ambiguousKeysForLlm.push(baseKey);
        if (!labelsByKeyForLlm[baseKey]) {
          labelsByKeyForLlm[baseKey] = det.displayName;
        }
      }

      let contractId: Doc<"contracts">["_id"];

      if (existing) {
        contractId = existing._id;
        // Preserve userStatus, overrides, linkedLoanId, and manual source untouched
        await ctx.db.patch(existing._id, {
          merchantKey: det.merchantKey,
          displayName: enrichedDisplayName,
          category: enrichedCategory,
          cadence: det.cadence,
          anchorDay: det.anchorDay,
          amountModel: det.amountModel,
          expectedAmount: det.expectedAmount,
          amountLow: det.amountLow,
          amountHigh: det.amountHigh,
          previousAmount: det.previousAmount,
          priceChangedAt: det.priceChangedAt,
          currency: det.currency,
          monthlyEquivalent: det.monthlyEquivalent,
          annualEquivalent: det.annualEquivalent,
          firstChargeDate: det.firstChargeDate,
          lastChargeDate: det.lastChargeDate,
          nextExpectedDate: det.nextExpectedDate,
          occurrenceCount: det.occurrenceCount,
          lifecycleState: existing.overrides?.endedOn ? "ended" : det.lifecycleState,
          confidence: det.confidence,
          baseConfidence: det.baseConfidence,
          learnedAdjustment: det.learnedAdjustment,
          confidenceTier: det.confidenceTier,
          confidenceReasons: det.confidenceReasons,
          sourceConnectionIds: det.sourceConnectionIds,
          engineVersion: ENGINE_VERSION,
          updatedAt: now,
        });

        // Emit in-app notifications for confirmed / high-confidence contracts
        const isCommitted =
          existing.userStatus === "confirmed" ||
          (existing.userStatus === "unreviewed" && det.confidenceTier === "high");
        const label = existing.overrides?.displayName ?? enrichedDisplayName;
        if (isCommitted && !existing.overrides?.endedOn) {
          if (
            det.amountModel === "stepped" &&
            det.previousAmount !== undefined &&
            det.priceChangedAt &&
            det.priceChangedAt !== existing.priceChangedAt
          ) {
            await notify(
              ctx,
              args.userId,
              contractPriceChangeNotification({
                contractId: String(existing._id),
                displayName: label,
                previousAmount: det.previousAmount,
                newAmount: det.expectedAmount,
                currency: det.currency,
                priceChangedAt: det.priceChangedAt,
              }),
            );
          }
          if (
            det.lifecycleState === "overdue" &&
            existing.lifecycleState !== "overdue" &&
            det.nextExpectedDate
          ) {
            await notify(
              ctx,
              args.userId,
              contractOverdueNotification({
                contractId: String(existing._id),
                displayName: label,
                expectedDate: det.nextExpectedDate,
              }),
            );
          }
        }
      } else {
        contractId = await ctx.db.insert("contracts", {
          userId: args.userId,
          source: "detected",
          direction: det.direction,
          merchantKey: det.merchantKey,
          displayName: enrichedDisplayName,
          category: enrichedCategory,
          cadence: det.cadence,
          anchorDay: det.anchorDay,
          amountModel: det.amountModel,
          expectedAmount: det.expectedAmount,
          amountLow: det.amountLow,
          amountHigh: det.amountHigh,
          previousAmount: det.previousAmount,
          priceChangedAt: det.priceChangedAt,
          currency: det.currency,
          monthlyEquivalent: det.monthlyEquivalent,
          annualEquivalent: det.annualEquivalent,
          firstChargeDate: det.firstChargeDate,
          lastChargeDate: det.lastChargeDate,
          nextExpectedDate: det.nextExpectedDate,
          occurrenceCount: det.occurrenceCount,
          lifecycleState: det.lifecycleState,
          confidence: det.confidence,
          baseConfidence: det.baseConfidence,
          learnedAdjustment: det.learnedAdjustment,
          confidenceTier: det.confidenceTier,
          confidenceReasons: det.confidenceReasons,
          userStatus: "unreviewed",
          sourceConnectionIds: det.sourceConnectionIds,
          engineVersion: ENGINE_VERSION,
          createdAt: now,
          updatedAt: now,
        });
      }

      // Sync unpinned contractTransactions for this contract
      const existingLinks = await ctx.db
        .query("contractTransactions")
        .withIndex("by_contract", (q) => q.eq("contractId", contractId))
        .collect();
      const existingByKey = new Map(existingLinks.map((l) => [l.txnKey, l]));
      const nextKeys = new Set(det.transactions.map((t) => t.txnKey));

      for (const link of existingLinks) {
        if (!link.pinned && !nextKeys.has(link.txnKey)) {
          await ctx.db.delete(link._id);
        }
      }
      for (const t of det.transactions) {
        const cur = existingByKey.get(t.txnKey);
        if (cur) {
          if (!cur.pinned && (cur.role !== t.role || cur.amount !== t.amount)) {
            await ctx.db.patch(cur._id, { role: t.role, amount: t.amount, date: t.date });
          }
        } else {
          await ctx.db.insert("contractTransactions", {
            userId: args.userId,
            contractId,
            txnKey: t.txnKey,
            date: t.date,
            amount: t.amount,
            role: t.role,
            pinned: false,
          });
        }
      }
    }

    // Clean up unreviewed auto-detected contracts that no longer have support
    for (const deadId of result.unmatchedExistingIds) {
      const doc = existingById.get(deadId);
      if (!doc) continue;
      const links = await ctx.db
        .query("contractTransactions")
        .withIndex("by_contract", (q) => q.eq("contractId", doc._id))
        .collect();
      for (const l of links) await ctx.db.delete(l._id);
      await ctx.db.delete(doc._id);
    }

    const historyDays = earliestSeenIso
      ? Math.max(
          0,
          Math.round((now - Date.parse(`${earliestSeenIso}T00:00:00Z`)) / 86_400_000),
        )
      : 0;

    if (prevState) {
      await ctx.db.patch(prevState._id, {
        engineVersion: ENGINE_VERSION,
        lastRunAt: now,
        status: "idle",
        historyDays,
        detectedCount: result.contracts.length,
      });
    } else {
      await ctx.db.insert("contractDetectionState", {
        userId: args.userId,
        engineVersion: ENGINE_VERSION,
        lastRunAt: now,
        status: "idle",
        historyDays,
        detectedCount: result.contracts.length,
      });
    }

    if (ambiguousKeysForLlm.length > 0) {
      const uniqueKeys = [...new Set(ambiguousKeysForLlm)].slice(0, 20);
      const labelsByKey: Record<string, string> = {};
      for (const key of uniqueKeys) {
        if (labelsByKeyForLlm[key]) {
          labelsByKey[key] = labelsByKeyForLlm[key];
        }
      }
      await ctx.scheduler.runAfter(
        0,
        internal.actions.contracts.enrichAmbiguousMerchants,
        {
          normalizedKeys: uniqueKeys,
          labelsByKey,
          userId: args.userId,
        },
      );
    }

    return { detectedCount: result.contracts.length, historyDays };
  },
});

/**
 * Daily cron job (05:15 UTC): refold surviving `contractFeedback` rows into
 * anonymized `merchantPriors` (k >= 5 distinct users, zero PII).
 *
 * Refolding from scratch guarantees exact GDPR deletion and restore cleanup:
 * any key whose distinct contributor count drops below 5 is deleted.
 */
export const refreshMerchantPriors = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const feedbackRows = await ctx.db.query("contractFeedback").collect();
    const eligibleEvents = feedbackRows
      .filter((f) => typeof f.globalKey === "string" && f.globalKey.length > 0)
      .map((f) => ({
        userId: f.userId,
        contractId: String(f.contractId),
        outcome: f.outcome,
        merchantKey: f.merchantKey,
        globalKey: f.globalKey,
        direction: f.direction,
        category: f.category,
        amountModel: f.amountModel,
        confidence: f.confidence,
        baseConfidence: f.baseConfidence,
        overrideCategory: f.overrideCategory,
        overrideCadence: f.overrideCadence,
        createdAt: f.createdAt,
      }));

    const nextPriors = aggregateGlobalMerchantPriors(eligibleEvents, now);
    const existingPriors = await ctx.db.query("merchantPriors").collect();
    const existingByKey = new Map(
      existingPriors.map((p) => [`${p.globalKey}|${p.direction}`, p]),
    );
    const nextKeySet = new Set<string>();

    let upserted = 0;
    for (const prior of nextPriors) {
      const k = `${prior.globalKey}|${prior.direction}`;
      nextKeySet.add(k);
      const prev = existingByKey.get(k);
      if (prev) {
        await ctx.db.patch(prev._id, {
          distinctUsers: prior.distinctUsers,
          n: prior.n,
          confirm: prior.confirm,
          expected: prior.expected,
          consensusCategory: prior.consensusCategory,
          consensusCadence: prior.consensusCadence,
          computedAt: prior.computedAt,
        });
      } else {
        await ctx.db.insert("merchantPriors", prior);
      }
      upserted++;
    }

    let deleted = 0;
    for (const [k, prev] of existingByKey.entries()) {
      if (!nextKeySet.has(k)) {
        await ctx.db.delete(prev._id);
        deleted++;
      }
    }

    return { upserted, deleted };
  },
});
