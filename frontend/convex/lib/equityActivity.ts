import type { QueryCtx } from "../_generated/server";
import {
  loadSettledDepotTrades,
  loadToBaseOn,
  type LoadedHolding,
} from "./netWorth";
import { placeHolding } from "../../../services/portfolio/aggregate";
import { securitySubcategory } from "../../../services/banking/securityTrades";
import { classifyBitpandaPosition } from "../../../services/classification";
import {
  activityDate,
  compareActivityByDateDesc,
  findHeld,
  heldIsinKey,
  heldSymbolKey,
  isBitpandaSecurityType,
  normalizeActivityType,
  resolveActivitySubcategory,
  type ActivityRow,
  type ActivitySubcategory,
  type HeldClassification,
} from "../../../services/portfolio/activity";

/**
 * The equities activity of one user (ENG-349): the SnapTrade activities,
 * Bitpanda security trades and bank depot trades of their securities, one
 * row each in the shared vocabulary of services/portfolio/activity.ts,
 * newest first. Read by categories.getEquitiesTransactions and, per
 * sharing member, teamViews.getEquitiesTransactions.
 *
 * Which rows are equities, and in which subcategory, is decided by the
 * user's holdings as the loader classifies them (lib/netWorth.ts,
 * override-aware): a SnapTrade activity by its symbol (or the position's
 * ISIN), a Bitpanda transaction by its symbol, a depot trade by its ISIN.
 * A security no longer held falls back to what is known of it: a Bitpanda
 * transaction's asset type ("stock", "etf"), a depot ISIN's Yahoo quote
 * type; else it is equities of subcategory "unknown". A SnapTrade
 * activity without a symbol is account cash (a contribution, interest on
 * cash) and left out, and so is a Bitpanda transaction of unknown asset
 * type whose symbol is not held as equities: it may be a coin.
 *
 * Amounts stay in their own currency and are converted to EUR at the rate
 * of their date (loadToBaseOn, as the trade-date cost basis is): only the
 * rows returned, after the filter and the limit, are converted.
 */
export async function equitiesActivityView(
  ctx: QueryCtx,
  userId: string,
  holdings: readonly LoadedHolding[],
  options: { subcategory?: ActivitySubcategory; limit: number },
): Promise<ActivityRow[]> {
  const held = heldSecurities(holdings);
  const [brokerTransactions, bitpandaTransactions, depotTrades] = await Promise.all([
    ctx.db
      .query("brokerTransactions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect(),
    ctx.db
      .query("bitpandaTransactions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect(),
    loadSettledDepotTrades(ctx, userId),
  ]);

  type Unconverted = Omit<ActivityRow, "amountBase" | "feeBase">;
  const rows: Unconverted[] = [];

  for (const tx of brokerTransactions) {
    if (!tx.symbol) continue;
    const found = findHeld({ provider: "snaptrade", symbol: tx.symbol }, held);
    const subcategory = resolveActivitySubcategory(found);
    if (subcategory === null) continue;
    // Some brokers report no amount on a trade: units × price instead
    const amount =
      tx.amount !== 0
        ? Math.abs(tx.amount)
        : Math.abs((tx.quantity ?? 0) * (tx.price ?? 0));
    rows.push({
      id: tx._id,
      provider: "snaptrade",
      type: normalizeActivityType("snaptrade", tx.type),
      rawType: tx.type,
      date: activityDate(tx.tradeDate),
      symbol: tx.symbol,
      name: found?.name ?? tx.description ?? tx.symbol,
      subcategory,
      quantity: tx.quantity ?? null,
      price: tx.price ?? null,
      amount,
      currency: tx.currency,
      ...(tx.fees ? { fee: Math.abs(tx.fees) } : {}),
    });
  }

  for (const tx of bitpandaTransactions) {
    if (!isBitpandaSecurityType(tx.assetType)) continue;
    const found = findHeld({ provider: "bitpanda", symbol: tx.symbol }, held);
    const type = (tx.assetType ?? "unknown").toLowerCase();
    // A stock or ETF trade is a security's even once sold out; one of
    // unknown type only when its symbol is held as equities
    const fallback =
      type === "unknown"
        ? null
        : classifyBitpandaPosition({ assetType: type, symbol: tx.symbol, name: null });
    const subcategory = resolveActivitySubcategory(found, fallback);
    if (subcategory === null) continue;
    rows.push({
      id: tx._id,
      provider: "bitpanda",
      type: normalizeActivityType("bitpanda", tx.type),
      rawType: tx.type,
      date: activityDate(tx.transactionDate),
      symbol: tx.symbol,
      name: found?.name ?? tx.symbol,
      subcategory,
      quantity: tx.quantity,
      price: tx.price ?? null,
      amount: Math.abs(tx.amount),
      currency: tx.currency,
      ...(tx.fees ? { fee: Math.abs(tx.fees) } : {}),
    });
  }

  // The ISINs no longer held: their subcategory from the stored listing
  const goneIsins = [
    ...new Set(
      depotTrades
        .map((t) => t.isin)
        .filter((isin) => !held.has(heldIsinKey(isin))),
    ),
  ];
  const quoteTypes = new Map(
    await Promise.all(
      goneIsins.map(async (isin) => {
        const stored = await ctx.db
          .query("assetPrices")
          .withIndex("by_provider_symbol", (q) =>
            q.eq("provider", "yahoo").eq("symbol", isin),
          )
          .unique();
        return [isin, stored?.quoteType] as const;
      }),
    ),
  );
  for (const trade of depotTrades) {
    const found = findHeld({ provider: "plaid", isin: trade.isin }, held);
    const quoteType = quoteTypes.get(trade.isin);
    const fallback: HeldClassification | undefined = quoteType
      ? { category: "equities", subcategory: securitySubcategory([quoteType]) }
      : undefined;
    const subcategory = resolveActivitySubcategory(found, fallback);
    if (subcategory === null) continue;
    rows.push({
      id: `depot:${trade.depot}:${trade.reference}`,
      provider: "plaid",
      type: normalizeActivityType("plaid", trade.side),
      rawType: trade.side,
      date: activityDate(trade.tradeDate),
      symbol: trade.wkn,
      isin: trade.isin,
      name: trade.name,
      subcategory,
      quantity: trade.quantity,
      price: trade.quantity > 0 ? trade.cash / trade.quantity : null,
      amount: trade.cash,
      currency: trade.currency,
    });
  }

  const listed = rows
    .filter((row) => !options.subcategory || row.subcategory === options.subcategory)
    .sort(compareActivityByDateDesc)
    .slice(0, options.limit);

  const toBaseOn = await loadToBaseOn(
    ctx,
    listed.flatMap((row) => (row.date ? [{ date: row.date, currency: row.currency }] : [])),
  );
  const inBase = (amount: number, row: Unconverted) =>
    row.date ? toBaseOn(amount, row.currency, row.date) : null;
  return listed.map((row) => ({
    ...row,
    amountBase: inBase(row.amount, row),
    ...(row.fee !== undefined ? { feeBase: inBase(row.fee, row) } : {}),
  }));
}

/**
 * The provider securities among some holdings, by the keys their activity
 * names them by (services/portfolio/activity.ts findHeld): a SnapTrade
 * position by symbol and ISIN, a Bitpanda holding by symbol, a bank depot
 * holding by ISIN. Each carries its placed category and subcategory and
 * the security's name (the holding's own is the ticker for a broker
 * position).
 */
function heldSecurities(
  holdings: readonly LoadedHolding[],
): Map<string, HeldClassification & { name: string }> {
  const held = new Map<string, HeldClassification & { name: string }>();
  const add = (key: string, h: LoadedHolding, name: string) => {
    if (held.has(key)) return;
    const { category, subcategory } = placeHolding(h);
    held.set(key, { category, subcategory, name });
  };
  for (const h of holdings) {
    switch (h.source) {
      case "brokerPosition": {
        const name = h.doc.name || h.doc.symbol;
        add(heldSymbolKey("snaptrade", h.doc.symbol), h, name);
        if (h.doc.isin) add(heldIsinKey(h.doc.isin), h, name);
        break;
      }
      case "bitpanda":
        add(heldSymbolKey("bitpanda", h.doc.symbol), h, h.doc.name || h.doc.symbol);
        break;
      case "bankDepot":
        add(heldIsinKey(h.doc.isin), h, h.name);
        break;
    }
  }
  return held;
}
