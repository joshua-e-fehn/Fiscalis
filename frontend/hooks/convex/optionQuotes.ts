/**
 * The last prices of the underlyings of the options book (ENG-377,
 * convex/assetPrices.ts getOptionUnderlyingQuotes), by Yahoo symbol, for
 * the expiry ladder's moneyness (services/portfolio/options.ts). Prices
 * stay in the underlying's own currency, as the strikes are: nothing here
 * is converted to the display currency. Team-aware.
 */

import { useMemo } from "react";
import type { UnderlyingQuote } from "@/../services/portfolio/options";
import { useOptionUnderlyingQuotesQuery } from "./workspace";

export function useOptionUnderlyingQuotes(): {
  bySymbol: Map<string, UnderlyingQuote>;
  isLoading: boolean;
} {
  const rows = useOptionUnderlyingQuotesQuery();
  const bySymbol = useMemo(
    () => new Map((rows ?? []).map(({ symbol, ...quote }) => [symbol, quote])),
    [rows],
  );
  return { bySymbol, isLoading: rows === undefined };
}
