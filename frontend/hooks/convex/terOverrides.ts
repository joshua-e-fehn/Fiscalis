import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";

/**
 * The user's own TER for an ETF or fund (convex/terOverrides.ts, ENG-375).
 * It reaches the Costs tab through the position metadata (`userTer`,
 * hooks/convex/securityMetadata.ts); these hooks only write it.
 */

export function useSetTerOverride() {
  return useMutation(api.terOverrides.set);
}

export function useClearTerOverride() {
  return useMutation(api.terOverrides.clear);
}
