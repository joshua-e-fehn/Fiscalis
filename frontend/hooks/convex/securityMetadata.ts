/**
 * Yahoo metadata of the positions (ENG-351, convex/securityMetadata.ts):
 * TER, accumulating/distributing, family, top holdings, per unified
 * position `_id`. Team-aware through usePositionMetadataQuery. Holds no
 * amounts, so nothing here is converted to the display currency.
 */

import { useMemo } from "react";
import type { PositionMetadata } from "@/convex/securityMetadata";
import { usePositionMetadataQuery } from "./workspace";

export type { PositionMetadata };

export function usePositionMetadata(): {
  byHoldingId: Map<string, PositionMetadata>;
  isLoading: boolean;
} {
  const rows = usePositionMetadataQuery();
  const byHoldingId = useMemo(
    () => new Map((rows ?? []).map((row) => [row.holdingId, row])),
    [rows],
  );
  return { byHoldingId, isLoading: rows === undefined };
}
