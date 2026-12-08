/**
 * Country and territory names in the UI language, from Intl.DisplayNames
 * (type "region"). World Bank data names countries in English only; the UI
 * passes that English name as the fallback.
 *
 * Only ISO 3166-1 alpha-2 codes are looked up. World Bank aggregates use
 * codes Intl does not know ("1W", "XC", "ZG"), and the map's GeoJSON uses
 * "-99" for unassigned features: those keep the fallback name.
 *
 * English keeps the fallback too. The source names are already English and
 * read better than CLDR's long forms ("Congo - Kinshasa", "Myanmar (Burma)",
 * "Hong Kong SAR China", "Palestinian Territories").
 */

const ALPHA_2 = /^[A-Z]{2}$/;

export type RegionNamer = (code: string | undefined, fallback: string) => string;

/** A namer for one locale (an Intl tag such as "de-DE"). */
export function createRegionNamer(locale: string): RegionNamer {
  if (isEnglish(locale)) return (_code, fallback) => fallback;

  let displayNames: Intl.DisplayNames | undefined;
  try {
    displayNames = new Intl.DisplayNames([locale], {
      type: "region",
      fallback: "none",
    });
  } catch {
    displayNames = undefined;
  }

  return (code, fallback) => {
    if (!displayNames || !code) return fallback;
    const normalized = code.toUpperCase();
    if (!ALPHA_2.test(normalized)) return fallback;
    try {
      return displayNames.of(normalized) ?? fallback;
    } catch {
      return fallback;
    }
  };
}

function isEnglish(locale: string): boolean {
  return /^en(?:-|_|$)/i.test(locale.trim());
}

/** English country names data providers write that CLDR names otherwise. */
const ENGLISH_NAME_ALIASES: Record<string, string> = {
  "hong kong": "HK",
  macau: "MO",
  macao: "MO",
  "korea, republic of": "KR",
  "republic of korea": "KR",
  usa: "US",
  "united states of america": "US",
  uk: "GB",
  "great britain": "GB",
  "czech republic": "CZ",
  russia: "RU",
  "russian federation": "RU",
  "the netherlands": "NL",
  holland: "NL",
  "ivory coast": "CI",
  "cote d'ivoire": "CI",
  "bailiwick of jersey": "JE",
  "bailiwick of guernsey": "GG",
  // CLDR's newer names; Yahoo keeps the older ones
  turkey: "TR",
  burma: "MM",
  myanmar: "MM",
  swaziland: "SZ",
  macedonia: "MK",
  "cape verde": "CV",
  "east timor": "TL",
  palestine: "PS",
  "south korea": "KR",
};

/**
 * How English names compare: lower-case, accents and "&" folded, so
 * CLDR's "Bosnia & Herzegovina" and "Curaçao" meet Yahoo's "Bosnia and
 * Herzegovina" and "Curacao".
 */
function englishNameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s*&\s*/g, " and ")
    .replace(/\bst\.?(?=\s)/g, "saint")
    .replace(/\s+/g, " ")
    .trim();
}

let englishCodes: Map<string, string> | undefined;

/**
 * The ISO alpha-2 code of a country by its English name, as Yahoo's
 * company profiles write it ("United States" → "US", "Hong Kong" → "HK"),
 * so the UI can name it in its own language (createRegionNamer). Case and
 * spacing do not matter; null for a name it does not know.
 */
export function regionCodeOfEnglishName(name: string | null | undefined): string | null {
  const key = name ? englishNameKey(name) : "";
  if (!key) return null;
  if (!englishCodes) {
    englishCodes = new Map(Object.entries(ENGLISH_NAME_ALIASES));
    try {
      const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
      const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
      for (const a of letters) {
        for (const b of letters) {
          const code = a + b;
          // Deprecated codes (DD, BU) name their successor: keep the current one
          if (Intl.getCanonicalLocales(`und-${code}`)[0] !== `und-${code}`) continue;
          const english = names.of(code);
          if (!english) continue;
          // "Myanmar (Burma)", "Hong Kong SAR China": also the bare name
          for (const form of [english, english.replace(/\s*\(.*\)$/, "")]) {
            const formKey = englishNameKey(form);
            if (!englishCodes.has(formKey)) englishCodes.set(formKey, code);
          }
        }
      }
    } catch {
      // Without Intl only the aliases are known
    }
  }
  return englishCodes.get(key) ?? null;
}
