/**
 * The signed-in user's investment thresholds (ENG-402,
 * services/settings/investmentSettings.ts): the stored
 * userSettings.investments over the defaults. Always the viewer's own,
 * also on a team view: a threshold is how the viewer reads the figures,
 * not part of the team's data, so there is no team-view counterpart.
 */

import { useMemo } from "react";
import {
  resolveInvestmentSettings,
  type InvestmentSettings,
} from "@/../services/settings/investmentSettings";
import { useUserSettings } from "./onboarding";

export function useInvestmentSettings(): {
  settings: InvestmentSettings;
  isLoading: boolean;
} {
  const row = useUserSettings();
  const stored = row?.investments;
  const settings = useMemo(() => resolveInvestmentSettings(stored), [stored]);
  return { settings, isLoading: row === undefined };
}
