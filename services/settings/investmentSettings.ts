/**
 * The user's investment thresholds (ENG-402): the limits the subcategory
 * pages warn at, stored per user in userSettings.investments and edited
 * under Settings > Investments. Each default is the constant the rule or
 * tab used before it became a setting, so a user who never opens the
 * settings sees exactly what they saw before.
 *
 * Only values that differ from the default are stored
 * (investmentSettingsPatch), so a later change of a default reaches every
 * user who did not choose their own. A stored value that is out of range
 * (an older bound, a hand-edited row) falls back to the default
 * (resolveInvestmentSettings) instead of breaking a page.
 *
 * Team views apply the viewer's own settings: a threshold is how the
 * viewer reads the figures, not a property of the data.
 *
 * Framework-free: imported by the Convex mutation, the app and vitest.
 */

import { LARGEST_POSITION_WARNING } from "../portfolio/concentration";
import {
  CONCENTRATION_THRESHOLD,
  ETF_OVERLAP_THRESHOLD,
  HIGH_TER_THRESHOLD,
  STALE_PRICE_DAYS,
  STALE_VALUATION_MONTHS,
} from "../portfolio/insights";
import { EXPIRING_SOON_DAYS } from "../portfolio/options";

export interface InvestmentSettings {
  /** Concentration tab: a position above this share (0..1) is highlighted */
  largestPositionWarning: number;
  /** Concentration insight: the largest holding above this share (0..1) */
  concentrationThreshold: number;
  /** A synced price older than this many days is stale */
  stalePriceDays: number;
  /** A manual valuation older than this many months is stale */
  staleValuationMonths: number;
  /** Option contracts expiring within this many days are flagged */
  expiringSoonDays: number;
  /** Two ETFs whose top-10 overlap is above this share (0..1) are flagged */
  etfOverlapThreshold: number;
  /** A weighted TER above this fraction a year is flagged (0.005 = 0.5 %) */
  highTerThreshold: number;
}

export type InvestmentSettingKey = keyof InvestmentSettings;

export const DEFAULT_INVESTMENT_SETTINGS: Readonly<InvestmentSettings> = {
  largestPositionWarning: LARGEST_POSITION_WARNING,
  concentrationThreshold: CONCENTRATION_THRESHOLD,
  stalePriceDays: STALE_PRICE_DAYS,
  staleValuationMonths: STALE_VALUATION_MONTHS,
  expiringSoonDays: EXPIRING_SOON_DAYS,
  etfOverlapThreshold: ETF_OVERLAP_THRESHOLD,
  highTerThreshold: HIGH_TER_THRESHOLD,
};

/**
 * How a setting is entered: a share or a TER as a percentage of 100, days
 * and months as whole numbers. The form converts with toInput/fromInput.
 */
export type InvestmentSettingUnit = "percent" | "days" | "months";

export interface InvestmentSettingField {
  key: InvestmentSettingKey;
  unit: InvestmentSettingUnit;
  /** Bounds in stored units (fractions for percent, inclusive) */
  min: number;
  max: number;
  /** Step of the input, in input units */
  step: number;
}

/** Every setting in display order, with its unit and bounds. */
export const INVESTMENT_SETTING_FIELDS: readonly InvestmentSettingField[] = [
  { key: "largestPositionWarning", unit: "percent", min: 0.01, max: 1, step: 1 },
  { key: "concentrationThreshold", unit: "percent", min: 0.01, max: 1, step: 1 },
  { key: "stalePriceDays", unit: "days", min: 1, max: 365, step: 1 },
  { key: "staleValuationMonths", unit: "months", min: 1, max: 120, step: 1 },
  { key: "expiringSoonDays", unit: "days", min: 1, max: 365, step: 1 },
  { key: "etfOverlapThreshold", unit: "percent", min: 0.01, max: 1, step: 1 },
  { key: "highTerThreshold", unit: "percent", min: 0.0001, max: 0.05, step: 0.01 },
];

const FIELD_BY_KEY = Object.fromEntries(
  INVESTMENT_SETTING_FIELDS.map((f) => [f.key, f]),
) as Record<InvestmentSettingKey, InvestmentSettingField>;

/** Whether a stored value is a valid value for the setting. */
export function isValidInvestmentSetting(
  key: InvestmentSettingKey,
  value: unknown,
): value is number {
  const field = FIELD_BY_KEY[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (field.unit !== "percent" && !Number.isInteger(value)) return false;
  return value >= field.min && value <= field.max;
}

/** The stored value of a setting as the form shows it (percent: × 100). */
export function toInput(field: InvestmentSettingField, value: number): number {
  return field.unit === "percent" ? +(value * 100).toFixed(4) : value;
}

/** A form value back in stored units (percent: ÷ 100). */
export function fromInput(field: InvestmentSettingField, input: number): number {
  return field.unit === "percent" ? +(input / 100).toFixed(6) : input;
}

/**
 * The settings in effect: each stored valid value, else the default. Takes
 * anything (the stored row's field is untyped once it is read back).
 */
export function resolveInvestmentSettings(stored: unknown): InvestmentSettings {
  const row = (typeof stored === "object" && stored !== null ? stored : {}) as Record<
    string,
    unknown
  >;
  const out = { ...DEFAULT_INVESTMENT_SETTINGS };
  for (const { key } of INVESTMENT_SETTING_FIELDS) {
    const value = row[key];
    if (isValidInvestmentSetting(key, value)) out[key] = value;
  }
  return out;
}

export type InvestmentSettingsValidation =
  | { ok: true; value: Partial<InvestmentSettings> }
  | { ok: false; key: InvestmentSettingKey; error: string };

/**
 * Validate a complete set of settings and return what to store: only the
 * values that differ from the default (empty: everything is default).
 */
export function investmentSettingsPatch(
  input: InvestmentSettings,
): InvestmentSettingsValidation {
  const value: Partial<InvestmentSettings> = {};
  for (const { key, min, max } of INVESTMENT_SETTING_FIELDS) {
    const v = input[key];
    if (!isValidInvestmentSetting(key, v)) {
      return { ok: false, key, error: `${key} must be between ${min} and ${max}` };
    }
    if (v !== DEFAULT_INVESTMENT_SETTINGS[key]) value[key] = v;
  }
  return { ok: true, value };
}
