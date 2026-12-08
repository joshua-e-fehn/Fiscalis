/**
 * Locale-aware merchant descriptor normalization (DE/EU SEPA + US cards + PayPal).
 *
 * Extracts structured SEPA tokens (CRED, MREF, EREF, IBAN) *before* stripping
 * bank/rail noise, parses payment facilitators (PayPal, Apple, Amazon, Google,
 * Klarna, Stripe, Adyen, Square, SumUp), and supports union-find fuzzy merging.
 */

export interface SepaIdentifiers {
  creditorId?: string;
  mandateRef?: string;
  endToEndRef?: string;
  iban?: string;
}

export interface NormalizedDescriptor {
  /** Deterministic grouping key (merchantEntityId -> SEPA CRED -> normalized merchant -> tokens) */
  merchantKey: string;
  /** Human-friendly display name */
  displayName: string;
  /** Normalized lowercase token string (for fuzzy merging & keyword priors) */
  normalizedTokens: string;
  /** Extracted payment facilitator, if any (e.g. "paypal", "apple", "amazon") */
  facilitator?: string;
  /** True when the descriptor is an opaque aggregator with no sub-merchant (e.g. "APPLE.COM/BILL") */
  isOpaqueFacilitator: boolean;
  /** Structured SEPA identifiers extracted from raw remittance text */
  sepa: SepaIdentifiers;
}

/** Extract DE/EU SEPA identifiers before any stripping destroys them. */
export function extractSepaIdentifiers(raw: string): SepaIdentifiers {
  const result: SepaIdentifiers = {};
  if (!raw) return result;

  // Creditor ID: e.g. "CRED DE98ZZZ09999999999" or "Gläubiger-ID: DE98ZZZ..." or "CI/DE98..."
  const credMatch =
    /(?:\bCRED(?:ITOR)?|\bCI|\bGLAE?UBIGER[-\s]?ID)[\s:+/]+([A-Z]{2}\d{2}[A-Z0-9]{3}[A-Z0-9]{1,28})/i.exec(
      raw,
    );
  if (credMatch) {
    result.creditorId = credMatch[1].toUpperCase();
  }

  // Mandate reference: e.g. "MREF NF-12345" or "Mandatsreferenz: 12345"
  const mrefMatch =
    /(?:\bMREF|\bMANDAT(?:SREFERENZ|SREF)?)[\s:+/]+([A-Z0-9._/-]{3,35})/i.exec(
      raw,
    );
  if (mrefMatch) {
    result.mandateRef = mrefMatch[1].toUpperCase();
  }

  // End-to-End reference: e.g. "EREF ..."
  const erefMatch = /\bEREF[\s:+/]+([A-Z0-9._/-]{3,35})/i.exec(raw);
  if (erefMatch) {
    result.endToEndRef = erefMatch[1].toUpperCase();
  }

  // IBAN (15–34 alphanumeric starting with 2 letters + 2 digits, distinct from creditorId)
  for (const m of raw.toUpperCase().matchAll(/\b([A-Z]{2}\d{2}[A-Z0-9]{11,30})\b/g)) {
    if (m[1] !== result.creditorId) {
      result.iban = m[1];
      break;
    }
  }

  return result;
}

const FACILITATOR_PATTERNS: Array<{
  name: string;
  regex: RegExp;
  opaqueWhenEmpty: boolean;
}> = [
  {
    name: "paypal",
    regex: /^(?:paypal\s+)?europe\s+s\.?a\.?r\.?l\.?\s+et\s+cie\.?\s+s\.?c\.?a\.?[\s\-/:.,]+(.+)$/i,
    opaqueWhenEmpty: true,
  },
  {
    name: "paypal",
    regex: /^(?:paypal|pp)[\s.*\-/]+(.+)$/i,
    opaqueWhenEmpty: true,
  },
  {
    name: "apple",
    regex: /^(?:apple\.com\/bill|apple\s+services|itunes\.com\/bill)[\s.*\-/]*(.*)$/i,
    opaqueWhenEmpty: true,
  },
  {
    name: "amazon",
    regex: /^(?:amzn\s*mktp|amazon(?:\s+eu)?(?:\s+payments)?|amzn)[\s.*\-/]*(.*)$/i,
    opaqueWhenEmpty: true,
  },
  {
    name: "google",
    regex: /^(?:google\s*\*|google\s+play|g\.co\/helppay#)[\s.*\-/]*(.*)$/i,
    opaqueWhenEmpty: true,
  },
  {
    name: "klarna",
    regex: /^klarna[\s.*\-/]+(.+)$/i,
    opaqueWhenEmpty: true,
  },
  {
    name: "stripe",
    regex: /^(?:stripe|sp)[\s.*\-/]+(.+)$/i,
    opaqueWhenEmpty: false,
  },
  {
    name: "adyen",
    regex: /^adyen[\s.*\-/]+(.+)$/i,
    opaqueWhenEmpty: false,
  },
  {
    name: "mollie",
    regex: /^mollie[\s.*\-/]+(.+)$/i,
    opaqueWhenEmpty: false,
  },
  {
    name: "square",
    regex: /^sq\s*\*\s*(.+)$/i,
    opaqueWhenEmpty: false,
  },
  {
    name: "sumup",
    regex: /^sumup\s*\*\s*(.+)$/i,
    opaqueWhenEmpty: false,
  },
  {
    name: "toast",
    regex: /^tst\s*\*\s*(.+)$/i,
    opaqueWhenEmpty: false,
  },
];

const OPAQUE_EXACT_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  {
    name: "paypal",
    regex: /^(?:paypal|paypal\s+europe(?:\s+s\.?a\.?r\.?l\.?)?|(?:paypal\s+)?europe\s+s\.?a\.?r\.?l\.?\s+et\s+cie\.?\s+s\.?c\.?a\.?)$/i,
  },
  { name: "apple", regex: /^(?:apple\.com\/bill|apple\.com|itunes\.com\/bill|apple\s+bill)$/i },
  { name: "amazon", regex: /^(?:amazon|amzn\s*mktp(?:\s+[a-z]{2})?|amazon\s+eu)$/i },
  { name: "google", regex: /^(?:google|google\s+play|google\s+services)$/i },
  { name: "klarna", regex: /^(?:klarna|klarna\s+bank)$/i },
];

/** Fold Unicode, German umlauts, and diacritics to ASCII lowercase. */
export function foldText(input: string): string {
  return input
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/Ä/g, "Ae")
    .replace(/Ö/g, "Oe")
    .replace(/Ü/g, "Ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

const RAIL_PREFIX_RE =
  /^(?:sepa[-\s]+(?:basis)?lastschrift|sepa[-\s]+ueberweisung|sepa|basislastschrift|lastschrift|dauerauftrag|gutschrift|ueberweisung|kartenzahlung|ec-karte|girocard|pos|visa|mc|mastercard|debit|ach|dbt|crd|recurring|autopay|dd|so)\b[\s:.\-/]*/i;

const SEPA_TAG_RE =
  /\b(?:svwz|eref|mref|cred|kref|abwa|abwe|iban|bic)[\s:+/]+[^\s]+/gi;

const LEGAL_FORM_RE =
  /\b(?:gmbh\s*&\s*co\.?\s*kg|gmbh|ag|kg|ug|ohg|inc|llc|ltd|plc|corp|corporation|co|bv|nv|sarl|s\.a\.r\.l|sas|sa|se|ab|oy|aps|as|limited|international|europe|deutschland|germany|uk|us|de)\b/gi;

const DATE_FRAGMENT_RE =
  /\b(?:\d{4}-\d{2}-\d{2}|\d{2}[./-]\d{2}[./-]\d{2,4}|\d{2}[./]\d{2})\b/g;

const STORE_OR_CARD_NOISE_RE =
  /(?:#\s*\d+|\b(?:store|filiale|fil|nr|no|ref|trx|txn|id|card|karte)\s*[:.#-]?\s*[a-z0-9-]{2,}|\*+\d{3,})/gi;

const UUID_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

const IBAN_CLAUSE_RE =
  /(?:\s*[-–/|]\s*)?\biban\s*[:#-]?\s*[a-z]{2}\d{2}[a-z0-9]{10,30}\b/gi;

const PAYPAL_SUB_BOILERPLATE_RE =
  /(?:,\s*)?(?:ihr\s+einkauf\s+bei|ihre\s+zahlung\s+an|your\s+purchase\s+at|payment\s+to)\b.*$/i;

/** Strip bank rail noise, dates, reference codes, UUIDs, and legal forms into clean tokens. */
export function cleanDescriptorText(raw: string): string {
  let s = foldText(raw).trim();
  // Strip repeated rail prefixes
  for (let i = 0; i < 3; i++) {
    const next = s.replace(RAIL_PREFIX_RE, "").trim();
    if (next === s) break;
    s = next;
  }
  s = s.replace(UUID_RE, " ");
  s = s.replace(IBAN_CLAUSE_RE, " ");
  s = s.replace(PAYPAL_SUB_BOILERPLATE_RE, " ");
  s = s.replace(SEPA_TAG_RE, " ");
  s = s.replace(DATE_FRAGMENT_RE, " ");
  s = s.replace(STORE_OR_CARD_NOISE_RE, " ");
  s = s.replace(/[/*_|,:;()[\]{}]+/g, " ");
  s = s.replace(LEGAL_FORM_RE, " ");
  // Remove long high-entropy reference tokens (≥ 7 chars containing ≥ 3 digits)
  const tokens = s
    .split(/\s+/)
    .filter((tok) => {
      if (!tok || tok.length === 1) return false;
      if (/^\d+$/.test(tok)) return false;
      const digits = (tok.match(/\d/g) ?? []).length;
      if (tok.length >= 7 && digits >= 3) return false;
      return true;
    });
  return tokens.join(" ").trim();
}

function cleanSubMerchantText(sub: string): string {
  return sub
    .replace(IBAN_CLAUSE_RE, "")
    .replace(UUID_RE, "")
    .replace(/^\d{4,}[\s/.:\-]+/, "")
    .replace(PAYPAL_SUB_BOILERPLATE_RE, "")
    .replace(/^[\s\-/:.,]+|[\s\-/:.,]+$/g, "")
    .trim();
}

function toDisplayName(raw: string): string {
  let cleaned = raw
    .replace(IBAN_CLAUSE_RE, "")
    .replace(UUID_RE, "")
    .replace(PAYPAL_SUB_BOILERPLATE_RE, "")
    .replace(/\.\.+/g, " ")
    .replace(/\.(?:subscr|sub)\b/gi, "")
    .replace(/[\s\-–/:.,]+$/g, "")
    .replace(/\b(?:dublin|london)\.?$/i, "")
    .replace(/[\s\-–/:.,]+$/g, "")
    .replace(/\b(?:ireland\s+limited|limited|inc\.?|llc\.?|ltd\.?|gmbh|se|b\.v\.|s\.a\.r\.l\.?)\s*$/i, "")
    .replace(/[\s\-–/:.,]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) cleaned = raw.trim().replace(/\s+/g, " ");
  if (!cleaned) return "Unknown Merchant";
  // If ALL CAPS, title-case gently
  if (cleaned === cleaned.toUpperCase() && cleaned.length > 3) {
    return cleaned
      .toLowerCase()
      .replace(/(^|\s|[-/])([a-z])/g, (_, sep: string, ch: string) => sep + ch.toUpperCase());
  }
  return cleaned;
}

/**
 * Normalize a transaction's merchant/description metadata into a deterministic
 * `NormalizedDescriptor`.
 */
export function normalizeDescriptor(input: {
  name: string;
  merchantName?: string;
  merchantEntityId?: string;
  originalDescription?: string;
  counterpartyName?: string;
  counterpartyEntityId?: string;
}): NormalizedDescriptor {
  const rawRemittance = input.originalDescription ?? input.name;
  const sepa = extractSepaIdentifiers(rawRemittance);

  const primaryText =
    input.merchantName?.trim() ||
    input.counterpartyName?.trim() ||
    input.name.trim() ||
    input.originalDescription?.trim() ||
    "";

  let facilitator: string | undefined;
  let isOpaqueFacilitator = false;
  let workingText = primaryText;

  // Check exact opaque facilitators first (e.g. "APPLE.COM/BILL")
  for (const op of OPAQUE_EXACT_PATTERNS) {
    if (op.regex.test(workingText.trim())) {
      facilitator = op.name;
      isOpaqueFacilitator = true;
      break;
    }
  }

  // Otherwise check facilitator prefix with sub-merchant (e.g. "PAYPAL *SPOTIFY")
  if (!facilitator) {
    for (const pat of FACILITATOR_PATTERNS) {
      const m = pat.regex.exec(workingText.trim());
      if (m) {
        facilitator = pat.name;
        const sub = cleanSubMerchantText(m[1] ?? "");
        const cleanedSub = cleanDescriptorText(sub);
        if (cleanedSub.length >= 2) {
          workingText = sub;
          isOpaqueFacilitator = false;
        } else {
          isOpaqueFacilitator = pat.opaqueWhenEmpty;
        }
        break;
      }
    }
  }

  const normalizedTokens = isOpaqueFacilitator
    ? facilitator!
    : cleanDescriptorText(workingText) ||
      cleanDescriptorText(rawRemittance) ||
      foldText(primaryText).trim() ||
      "unknown";

  // Merchant key precedence:
  // 1. Plaid merchantEntityId / counterpartyEntityId (unless opaque facilitator)
  // 2. SEPA creditorId (for EU direct debits)
  // 3. Normalized tokens
  let merchantKey: string;
  if (!isOpaqueFacilitator && input.merchantEntityId) {
    merchantKey = `plaid:${input.merchantEntityId}`;
  } else if (!isOpaqueFacilitator && input.counterpartyEntityId) {
    merchantKey = `cp:${input.counterpartyEntityId}`;
  } else if (sepa.creditorId) {
    merchantKey = `sepa:${sepa.creditorId}`;
  } else if (isOpaqueFacilitator && facilitator) {
    merchantKey = `fac:${facilitator}`;
  } else {
    merchantKey = `tok:${normalizedTokens}`;
  }

  const displaySource =
    isOpaqueFacilitator && facilitator === "paypal"
      ? "PayPal"
      : !isOpaqueFacilitator && facilitator
        ? workingText
        : !isOpaqueFacilitator && input.merchantName?.trim()
          ? input.merchantName.trim()
          : !isOpaqueFacilitator && input.counterpartyName?.trim()
            ? input.counterpartyName.trim()
            : workingText || primaryText;

  return {
    merchantKey,
    displayName: toDisplayName(displaySource),
    normalizedTokens,
    facilitator,
    isOpaqueFacilitator,
    sepa,
  };
}

/** Token-set Jaccard similarity in [0, 1]. */
export function tokenJaccard(a: string, b: string): number {
  const setA = new Set(a.split(/\s+/).filter(Boolean));
  const setB = new Set(b.split(/\s+/).filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const tok of setA) {
    if (setB.has(tok)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

/** Jaro-Winkler string similarity in [0, 1]. */
export function jaroWinkler(s1: string, s2: string): number {
  if (s1 === s2) return 1;
  if (!s1.length || !s2.length) return 0;
  const maxDist = Math.floor(Math.max(s1.length, s2.length) / 2) - 1;
  const match1 = new Array<boolean>(s1.length).fill(false);
  const match2 = new Array<boolean>(s2.length).fill(false);
  let matches = 0;
  for (let i = 0; i < s1.length; i++) {
    const start = Math.max(0, i - maxDist);
    const end = Math.min(i + maxDist + 1, s2.length);
    for (let j = start; j < end; j++) {
      if (!match2[j] && s1[i] === s2[j]) {
        match1[i] = true;
        match2[j] = true;
        matches++;
        break;
      }
    }
  }
  if (matches === 0) return 0;
  let t = 0;
  let k = 0;
  for (let i = 0; i < s1.length; i++) {
    if (!match1[i]) continue;
    while (!match2[k]) k++;
    if (s1[i] !== s2[k]) t++;
    k++;
  }
  const m = matches;
  const jaro = (m / s1.length + m / s2.length + (m - t / 2) / m) / 3;
  let prefix = 0;
  const maxPrefix = Math.min(4, s1.length, s2.length);
  while (prefix < maxPrefix && s1[prefix] === s2[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/**
 * Union-find fuzzy merge of token-based merchant keys within first-token blocks.
 * Never merges opaque facilitators (`fac:*`) or short strings (< 5 chars).
 */
export function buildFuzzyKeyMap(
  descriptors: Array<{ merchantKey: string; normalizedTokens: string; isOpaqueFacilitator: boolean }>,
  mergeRules: string[][] = [],
): Map<string, string> {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let cur = x;
    while (parent.get(cur) && parent.get(cur) !== cur) {
      cur = parent.get(cur)!;
    }
    let node = x;
    while (parent.get(node) && parent.get(node) !== cur) {
      const next = parent.get(node)!;
      parent.set(node, cur);
      node = next;
    }
    return cur;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      // Deterministic representative: lexicographically smaller key wins
      if (ra < rb) parent.set(rb, ra);
      else parent.set(ra, rb);
    }
  };

  const uniqueByKey = new Map<
    string,
    { merchantKey: string; normalizedTokens: string; isOpaqueFacilitator: boolean }
  >();
  for (const d of descriptors) {
    if (!parent.has(d.merchantKey)) parent.set(d.merchantKey, d.merchantKey);
    if (!uniqueByKey.has(d.merchantKey)) uniqueByKey.set(d.merchantKey, d);
  }

  // Apply explicit user merge rules first
  for (const group of mergeRules) {
    for (let i = 1; i < group.length; i++) {
      if (!parent.has(group[0])) parent.set(group[0], group[0]);
      if (!parent.has(group[i])) parent.set(group[i], group[i]);
      union(group[0], group[i]);
    }
  }

  // Group non-opaque keys by first token for O(k) fuzzy matching
  const blocks = new Map<
    string,
    Array<{ merchantKey: string; normalizedTokens: string }>
  >();
  for (const item of uniqueByKey.values()) {
    if (item.isOpaqueFacilitator) continue;
    const firstTok = item.normalizedTokens.split(/\s+/)[0];
    if (!firstTok || firstTok.length < 3) continue;
    const list = blocks.get(firstTok) ?? [];
    list.push({
      merchantKey: item.merchantKey,
      normalizedTokens: item.normalizedTokens,
    });
    blocks.set(firstTok, list);
  }

  for (const list of blocks.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        if (a.normalizedTokens.length < 5 || b.normalizedTokens.length < 5) {
          continue;
        }
        const jac = tokenJaccard(a.normalizedTokens, b.normalizedTokens);
        const jw = jaroWinkler(a.normalizedTokens, b.normalizedTokens);
        if (jac >= 0.8 || jw >= 0.88) {
          union(a.merchantKey, b.merchantKey);
        }
      }
    }
  }

  const map = new Map<string, string>();
  for (const key of parent.keys()) {
    map.set(key, find(key));
  }
  return map;
}
