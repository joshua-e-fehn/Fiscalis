import { describe, expect, it } from "vitest";

import { LARGEST_POSITION_WARNING } from "../portfolio/concentration";
import {
  CONCENTRATION_THRESHOLD,
  DEFAULT_INSIGHT_THRESHOLDS,
  STALE_PRICE_DAYS,
  STALE_VALUATION_MONTHS,
} from "../portfolio/insights";
import { EXPIRING_SOON_DAYS } from "../portfolio/options";
import {
  DEFAULT_INVESTMENT_SETTINGS,
  INVESTMENT_SETTING_FIELDS,
  fromInput,
  investmentSettingsPatch,
  isValidInvestmentSetting,
  resolveInvestmentSettings,
  toInput,
} from "./investmentSettings";

describe("DEFAULT_INVESTMENT_SETTINGS", () => {
  it("are the constants the pages used before they became settings", () => {
    expect(DEFAULT_INVESTMENT_SETTINGS).toMatchObject({
      largestPositionWarning: LARGEST_POSITION_WARNING,
      concentrationThreshold: CONCENTRATION_THRESHOLD,
      stalePriceDays: STALE_PRICE_DAYS,
      staleValuationMonths: STALE_VALUATION_MONTHS,
      expiringSoonDays: EXPIRING_SOON_DAYS,
    });
    expect(DEFAULT_INVESTMENT_SETTINGS.largestPositionWarning).toBe(0.2);
    expect(DEFAULT_INVESTMENT_SETTINGS.concentrationThreshold).toBe(0.25);
    expect(DEFAULT_INVESTMENT_SETTINGS.stalePriceDays).toBe(7);
    expect(DEFAULT_INVESTMENT_SETTINGS.staleValuationMonths).toBe(12);
    expect(DEFAULT_INVESTMENT_SETTINGS.expiringSoonDays).toBe(14);
  });

  it("carry every insight threshold, and are within their own bounds", () => {
    expect(DEFAULT_INVESTMENT_SETTINGS).toMatchObject(DEFAULT_INSIGHT_THRESHOLDS);
    for (const { key } of INVESTMENT_SETTING_FIELDS) {
      expect(isValidInvestmentSetting(key, DEFAULT_INVESTMENT_SETTINGS[key])).toBe(true);
    }
    expect(INVESTMENT_SETTING_FIELDS.map((f) => f.key).sort()).toEqual(
      Object.keys(DEFAULT_INVESTMENT_SETTINGS).sort(),
    );
  });
});

describe("resolveInvestmentSettings", () => {
  it("is the defaults for nothing stored", () => {
    expect(resolveInvestmentSettings(undefined)).toEqual(DEFAULT_INVESTMENT_SETTINGS);
    expect(resolveInvestmentSettings(null)).toEqual(DEFAULT_INVESTMENT_SETTINGS);
  });

  it("takes the stored values and defaults the rest", () => {
    expect(
      resolveInvestmentSettings({ stalePriceDays: 3, concentrationThreshold: 0.4 }),
    ).toEqual({
      ...DEFAULT_INVESTMENT_SETTINGS,
      stalePriceDays: 3,
      concentrationThreshold: 0.4,
    });
  });

  it("falls back to the default for an invalid stored value", () => {
    expect(
      resolveInvestmentSettings({
        stalePriceDays: 0,
        staleValuationMonths: 2.5,
        largestPositionWarning: "0.3",
        expiringSoonDays: Number.NaN,
      }),
    ).toEqual(DEFAULT_INVESTMENT_SETTINGS);
  });
});

describe("investmentSettingsPatch", () => {
  it("stores only what differs from the default", () => {
    expect(investmentSettingsPatch({ ...DEFAULT_INVESTMENT_SETTINGS })).toEqual({
      ok: true,
      value: {},
    });
    expect(
      investmentSettingsPatch({ ...DEFAULT_INVESTMENT_SETTINGS, expiringSoonDays: 30 }),
    ).toEqual({ ok: true, value: { expiringSoonDays: 30 } });
  });

  it("rejects a value out of range or not whole where it must be", () => {
    const tooHigh = investmentSettingsPatch({
      ...DEFAULT_INVESTMENT_SETTINGS,
      concentrationThreshold: 1.5,
    });
    expect(tooHigh).toMatchObject({ ok: false, key: "concentrationThreshold" });
    const fractionalDays = investmentSettingsPatch({
      ...DEFAULT_INVESTMENT_SETTINGS,
      stalePriceDays: 1.5,
    });
    expect(fractionalDays).toMatchObject({ ok: false, key: "stalePriceDays" });
  });
});

describe("toInput / fromInput", () => {
  it("shows a share as a percentage and stores it back as a fraction", () => {
    const ter = INVESTMENT_SETTING_FIELDS.find((f) => f.key === "highTerThreshold")!;
    expect(toInput(ter, 0.005)).toBe(0.5);
    expect(fromInput(ter, 0.75)).toBe(0.0075);
    const days = INVESTMENT_SETTING_FIELDS.find((f) => f.key === "stalePriceDays")!;
    expect(toInput(days, 7)).toBe(7);
    expect(fromInput(days, 7)).toBe(7);
  });

  it("round-trips every default", () => {
    for (const field of INVESTMENT_SETTING_FIELDS) {
      const value = DEFAULT_INVESTMENT_SETTINGS[field.key];
      expect(fromInput(field, toInput(field, value))).toBe(value);
    }
  });
});
