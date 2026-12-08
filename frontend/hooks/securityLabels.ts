"use client";

/**
 * Names of a security's sector and country in the UI language (ENG-409).
 * Sectors are the ETF sector keys (services/portfolio/sectorExposure.ts
 * sectorKey), translated under assets.subcategoryPage.lookThrough.sectors;
 * countries are Yahoo's English names, translated through their ISO code
 * (services/i18n/regionNames.ts). Anything unknown keeps a readable form.
 */

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useCountryName } from "@/hooks/worldbank";
import { regionCodeOfEnglishName } from "@/../services/i18n/regionNames";
import { UNKNOWN_GROUP, isSectorKey } from "@/../services/portfolio/sectorExposure";

/** A sector key's name: "financial_services" → "Financial services". */
export function useSectorName() {
  const t = useTranslations("assets.subcategoryPage.lookThrough");
  return useCallback(
    (key: string) =>
      key === UNKNOWN_GROUP
        ? t("unknownGroup")
        : isSectorKey(key)
          ? t(`sectors.${key}`)
          : key.replace(/_/g, " "),
    [t],
  );
}

/** A country's name in the UI language from Yahoo's English name. */
export function useCountryLabel() {
  const t = useTranslations("assets.subcategoryPage.lookThrough");
  const countryName = useCountryName();
  return useCallback(
    (english: string) =>
      english === UNKNOWN_GROUP
        ? t("unknownGroup")
        : countryName(regionCodeOfEnglishName(english) ?? undefined, english),
    [t, countryName],
  );
}
