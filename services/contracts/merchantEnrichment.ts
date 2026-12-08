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

/**
 * Returns true when a locally derived displayName still looks like a raw bank
 * descriptor (e.g. "Anthropic..claude.sub Dublin.", "Openai..chatgpt.subscr Dublin",
 * "OpenAI Ireland Limited") and would benefit from cached LLM brand cleanup.
 */
export function needsDisplayNameCleanup(displayName: string): boolean {
  const s = displayName.trim();
  if (s.length < 2) return true;
  if (/\.\.|__|\/|\*/.test(s)) return true;
  if (/\.(?:sub|subscr|com|net|org|io|eu|de|co\.uk|ai)\b/i.test(s)) return true;
  if (
    /\b(?:dublin|london|ireland|limited|ltd|gmbh|inc|corp|llc|sarl|s\.a\.|b\.v\.|ab|ag|ug|se|plc|eu|us|uk)\b\.?$/i.test(
      s,
    )
  ) {
    return true;
  }
  // All-uppercase multi-letter descriptor (excluding short acronyms <= 4 chars like "ARD")
  if (s.length >= 6 && s === s.toUpperCase() && /[A-Z]/.test(s)) return true;
  return false;
}

/** Build a minimal JSON-only classification prompt for a batch of anonymized keys.
 * Uses opaque request IDs (`m0`, `m1`, ...) so raw merchant keys are never sent
 * to an external LLM even if a key still contains an email, IBAN, or reference.
 */
export function buildMerchantEnrichmentMessages(
  inputs: Array<string | { key: string; label?: string }>,
): {
  messages: EnrichmentMessage[];
  keyById: Record<string, string>;
} {
  const keyById: Record<string, string> = {};
  const sanitized: Array<{ id: string; label: string }> = [];
  for (const entry of inputs) {
    const k = typeof entry === "string" ? entry : entry.key;
    const rawLabel = typeof entry === "string" ? entry : (entry.label ?? entry.key);
    const label = redactMerchantLabel(rawLabel);
    if (label.length < 2) continue;
    const id = `m${sanitized.length}`;
    keyById[id] = k;
    sanitized.push({ id, label });
  }

  // One user message: some OpenAI-compatible proxies (cliproxy on a
  // subscription account) replace the system prompt with their own.
  const instructions =
    "Clean and classify these anonymized bank merchant descriptors for a personal finance app. " +
    "Return ONLY a JSON array of objects (no markdown, no prose) with keys: " +
    "id (exact input id), canonicalName (short, clean human-friendly brand/product name without legal suffixes, cities, or URL noise, e.g. 'Anthropic Claude', 'OpenAI ChatGPT'), " +
    `category (one of: ${CONTRACT_CATEGORIES.join(", ")}), ` +
    "isLikelyContract (boolean: true for subscriptions, utilities, insurance, telecom, rent, SaaS, memberships; false for supermarkets, cafes, one-off retail), " +
    `typicalCadence (optional, one of: ${CONTRACT_CADENCES.join(", ")}), ` +
    "confidence (number 0..1).";

  return {
    keyById,
    messages: [
      {
        role: "user",
        content: `${instructions}\n\nInput:\n${JSON.stringify(sanitized)}`,
      },
    ],
  };
}

/** Strictly parse and validate LLM JSON output; maps opaque IDs back to keys locally. */
export function parseMerchantEnrichmentResponse(
  raw: string,
  keyById: Readonly<Record<string, string>>,
): MerchantKnowledgeEntry[] {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("[");
    const end = trimmed.lastIndexOf("]");
    if (start === -1 || end <= start) return [];
    try {
      parsed = JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];

  const out: MerchantKnowledgeEntry[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id : "";
    const normalizedKey = keyById[id];
    if (!normalizedKey) continue;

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
