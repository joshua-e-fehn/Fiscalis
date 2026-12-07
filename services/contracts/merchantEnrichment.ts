/**
 * Pure anonymized LLM merchant enrichment prompt builder & response parser.
 *
 * Privacy guarantee: ONLY sanitized merchant token strings are ever sent —
 * never user IDs, account numbers, amounts, dates, IBANs, or long reference digits.
 */

import {
  CONTRACT_CADENCES,
  CONTRACT_CATEGORIES,
  type ContractCadence,
  type ContractCategory,
} from "./types";

export interface EnrichmentMessage {
  role: "system" | "user";
  content: string;
}

export interface MerchantKnowledgeEntry {
  normalizedKey: string;
  canonicalName: string;
  category: ContractCategory;
  isLikelyContract: boolean;
  typicalCadence?: ContractCadence;
  confidence: number;
}

const VALID_CATEGORIES = new Set<string>(CONTRACT_CATEGORIES);
const VALID_CADENCES = new Set<string>(CONTRACT_CADENCES);

/** Defense-in-depth PII scrubber: strips emails, IBANs, and 4+ digit sequences. */
export function redactMerchantLabel(raw: string): string {
  return raw
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "")
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/gi, "")
    .replace(/\d{4,}/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

/** Build a minimal JSON-only classification prompt for a batch of anonymized keys. */
export function buildMerchantEnrichmentMessages(
  keys: string[],
): EnrichmentMessage[] {
  const sanitized = keys
    .map((k) => ({ key: k, label: redactMerchantLabel(k) }))
    .filter((item) => item.label.length >= 2);

  return [
    {
      role: "system",
      content:
        "You classify anonymized merchant names for a personal finance app. " +
        "Return ONLY a JSON array of objects with keys: " +
        "normalizedKey (exact input key), canonicalName (clean brand name), " +
        `category (one of: ${CONTRACT_CATEGORIES.join(", ")}), ` +
        "isLikelyContract (boolean: true for subscriptions, utilities, insurance, telecom, rent, SaaS, memberships; false for supermarkets, cafes, one-off retail), " +
        `typicalCadence (optional, one of: ${CONTRACT_CADENCES.join(", ")}), ` +
        "confidence (number 0..1). No markdown, no extra text.",
    },
    {
      role: "user",
      content: JSON.stringify(sanitized),
    },
  ];
}

/** Strictly parse and validate LLM JSON output; drops invalid entries safely. */
export function parseMerchantEnrichmentResponse(
  raw: string,
  allowedKeys: ReadonlySet<string>,
): MerchantKnowledgeEntry[] {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const out: MerchantKnowledgeEntry[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const normalizedKey =
      typeof obj.normalizedKey === "string" ? obj.normalizedKey : "";
    if (!allowedKeys.has(normalizedKey)) continue;

    const canonicalName =
      typeof obj.canonicalName === "string" && obj.canonicalName.trim().length > 0
        ? obj.canonicalName.trim().slice(0, 80)
        : normalizedKey;
    const category =
      typeof obj.category === "string" && VALID_CATEGORIES.has(obj.category)
        ? (obj.category as ContractCategory)
        : "other";
    const isLikelyContract = Boolean(obj.isLikelyContract);
    const typicalCadence =
      typeof obj.typicalCadence === "string" &&
      VALID_CADENCES.has(obj.typicalCadence)
        ? (obj.typicalCadence as ContractCadence)
        : undefined;
    const rawConf = typeof obj.confidence === "number" ? obj.confidence : 0.6;
    const confidence = Math.max(0, Math.min(1, Number(rawConf.toFixed(3))));

    out.push({
      normalizedKey,
      canonicalName,
      category,
      isLikelyContract,
      typicalCadence,
      confidence,
    });
  }
  return out;
}
