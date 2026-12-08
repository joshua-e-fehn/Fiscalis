/**
 * One issuer behind several share classes (ENG-410). ETF holdings come by
 * Yahoo symbol, so Alphabet's GOOGL (Class A) and GOOG (Class C), or
 * Berkshire's BRK-A and BRK-B, would be separate holdings in the
 * look-through and would not overlap between two ETFs that hold different
 * classes. Holdings are grouped into issuers by:
 *
 * - the same symbol (case-insensitive);
 * - ISSUER_ALIASES, a small maintained map of known multi-class issuers
 *   (symbol → issuer id), for listings whose names differ;
 * - the same issuer name: the holding's name without its share class
 *   ("Class A", "Cl C", "Series B", "Pref") and legal form ("Inc", "Corp",
 *   "plc", ...), so "Alphabet Inc Class A" and "Alphabet Inc Class C" meet.
 *
 * Grouping is transitive (union-find), so a resolver is built over every
 * holding that is compared, never pair by pair.
 *
 * Framework-free: imported by services/portfolio/etfOverlap.ts and vitest.
 */

/** A known multi-class issuer: its listings and the name shown for it. */
interface IssuerAlias {
  id: string;
  name: string;
  /** Yahoo symbols of its share classes, upper-case */
  symbols: readonly string[];
}

/**
 * Issuers with more than one listed share class, as Yahoo writes their
 * symbols (US classes with "-", some providers use "."; both listed).
 * Maintained by hand: add an issuer when the look-through shows its
 * classes apart.
 */
export const ISSUER_ALIASES: readonly IssuerAlias[] = [
  { id: "alphabet", name: "Alphabet Inc", symbols: ["GOOGL", "GOOG"] },
  {
    id: "berkshire-hathaway",
    name: "Berkshire Hathaway Inc",
    symbols: ["BRK-A", "BRK-B", "BRK.A", "BRK.B"],
  },
  { id: "fox", name: "Fox Corp", symbols: ["FOXA", "FOX"] },
  { id: "news-corp", name: "News Corp", symbols: ["NWSA", "NWS"] },
  { id: "under-armour", name: "Under Armour Inc", symbols: ["UAA", "UA"] },
  { id: "zillow", name: "Zillow Group Inc", symbols: ["ZG", "Z"] },
  { id: "brown-forman", name: "Brown-Forman Corp", symbols: ["BF-A", "BF-B", "BF.A", "BF.B"] },
  { id: "lennar", name: "Lennar Corp", symbols: ["LEN", "LEN-B", "LEN.B"] },
  { id: "heico", name: "HEICO Corp", symbols: ["HEI", "HEI-A", "HEI.A"] },
  { id: "liberty-broadband", name: "Liberty Broadband Corp", symbols: ["LBRDA", "LBRDK"] },
  { id: "samsung-electronics", name: "Samsung Electronics Co Ltd", symbols: ["005930.KS", "005935.KS"] },
  { id: "volkswagen", name: "Volkswagen AG", symbols: ["VOW.DE", "VOW3.DE"] },
  { id: "henkel", name: "Henkel AG & Co KGaA", symbols: ["HEN.DE", "HEN3.DE"] },
  { id: "roche", name: "Roche Holding AG", symbols: ["ROG.SW", "RO.SW"] },
];

const ALIAS_BY_SYMBOL = new Map(
  ISSUER_ALIASES.flatMap((a) => a.symbols.map((s) => [s, a] as const)),
);

/** Upper-case, trimmed: how symbols compare. */
export const normalizeSymbol = (symbol: string) => symbol.trim().toUpperCase();

/** A share-class designation: "Class A", "Cl C", "Series B", "Pref", "Vz", "ADR". */
const SHARE_CLASS =
  /\b(?:class|cl|series|ser)(?:\.\s*|\s+)[a-z0-9]\b|\b(?:shs|shares|pref|preferred|vz|vorzugsaktien|stammaktien|non[- ]voting|ord|ordinary|adr|ads|reg|registered)\b\.?/gi;

/** Legal forms dropped from an issuer name. */
const LEGAL_FORM =
  /\b(?:inc|incorporated|corp|corporation|co|company|ltd|limited|plc|sa|ag|nv|se|spa|ab|asa|oyj|kgaa|holdings?|group|the)\b\.?/gi;

/**
 * The issuer a holding's name names, for matching: lower-case, share class
 * and legal form dropped, punctuation folded ("Alphabet Inc Class C" →
 * "alphabet"). Empty when nothing distinctive is left.
 */
export function issuerNameKey(name: string): string {
  const key = name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[-–]\s*(?=cl\b|class\b)/g, " ")
    .replace(SHARE_CLASS, " ")
    .replace(LEGAL_FORM, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\band\b\s*$/, "")
    .trim();
  // One or two letters left ("a", "co") say nothing about the issuer
  return key.length >= 3 ? key : "";
}

/** A holding's name without its share class ("Alphabet Inc Class A" → "Alphabet Inc"). */
export function issuerDisplayName(name: string): string {
  const stripped = name
    .replace(/[-–]\s*(?=cl\b|class\b)/gi, " ")
    .replace(/\b(?:class|cl|series|ser)(?:\.\s*|\s+)[a-z0-9]\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/[\s,\-–]+$/, "")
    .trim();
  return stripped || name.trim();
}

/** What a resolver says about one holding. */
export interface Issuer {
  /** Stable within the resolver: the same for every class of one issuer */
  key: string;
  /** The issuer's name: the alias's, else the first name without its class */
  name: string;
}

export interface IssuerResolver {
  of(holding: { symbol: string; name: string }): Issuer;
}

/**
 * Groups the given holdings into issuers. Holdings asked about later must
 * be among them (an unknown one is its own issuer, by symbol).
 */
export function issuerResolver(
  holdings: Iterable<{ symbol: string; name: string }>,
): IssuerResolver {
  const parent = new Map<string, string>();
  const find = (node: string): string => {
    let root = node;
    while (parent.get(root) !== root) {
      const up = parent.get(root);
      if (up === undefined) {
        parent.set(root, root);
        break;
      }
      root = up;
    }
    // Path compression
    let current = node;
    while (current !== root) {
      const up = parent.get(current)!;
      parent.set(current, root);
      current = up;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    // The lexically smaller root wins, so the key does not depend on order
    if (ra !== rb) {
      if (ra < rb) parent.set(rb, ra);
      else parent.set(ra, rb);
    }
  };

  const firstName = new Map<string, string>();
  const symbolNode = (symbol: string) => `s:${normalizeSymbol(symbol)}`;
  for (const h of holdings) {
    const s = symbolNode(h.symbol);
    find(s);
    if (!firstName.has(s)) firstName.set(s, h.name);
    const alias = ALIAS_BY_SYMBOL.get(normalizeSymbol(h.symbol));
    if (alias) union(s, `a:${alias.id}`);
    const nameKey = issuerNameKey(h.name);
    if (nameKey) union(s, `n:${nameKey}`);
  }

  // Each root's name: an alias's, else the first holding's without its class
  const names = new Map<string, string>();
  for (const node of parent.keys()) {
    if (node.startsWith("a:")) {
      const alias = ISSUER_ALIASES.find((a) => `a:${a.id}` === node);
      if (alias) names.set(find(node), alias.name);
    }
  }
  for (const [node, name] of firstName) {
    const root = find(node);
    if (!names.has(root)) names.set(root, issuerDisplayName(name));
  }

  return {
    of(holding) {
      const node = symbolNode(holding.symbol);
      if (!parent.has(node)) {
        return { key: node, name: holding.name };
      }
      const root = find(node);
      return { key: root, name: names.get(root) ?? holding.name };
    },
  };
}
