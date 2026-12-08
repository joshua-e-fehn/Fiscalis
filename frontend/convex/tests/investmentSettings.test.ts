/**
 * Investment thresholds (ENG-402): Settings > Investments saves the
 * values that differ from the defaults on the user's settings row, and
 * rejects values out of range.
 */
import { describe, expect, it } from "vitest";
import { api } from "../_generated/api";
import { OWNER, newTest } from "./setup.helpers";
import {
  DEFAULT_INVESTMENT_SETTINGS,
  resolveInvestmentSettings,
} from "../../../services/settings/investmentSettings";

describe("updateInvestmentSettings", () => {
  it("creates the settings row and stores only the changed values", async () => {
    const t = newTest();
    const owner = t.withIdentity({ subject: OWNER });
    const stored = await owner.mutation(api.onboarding.updateInvestmentSettings, {
      ...DEFAULT_INVESTMENT_SETTINGS,
      expiringSoonDays: 30,
      highTerThreshold: 0.008,
    });
    expect(stored).toEqual({ expiringSoonDays: 30, highTerThreshold: 0.008 });

    const row = await owner.query(api.onboarding.getUserSettings, {});
    expect(row?.defaultCurrency).toBe("EUR");
    expect(resolveInvestmentSettings(row?.investments)).toEqual({
      ...DEFAULT_INVESTMENT_SETTINGS,
      expiringSoonDays: 30,
      highTerThreshold: 0.008,
    });
  });

  it("keeps the general settings and clears a value reset to its default", async () => {
    const t = newTest();
    const owner = t.withIdentity({ subject: OWNER });
    await owner.mutation(api.onboarding.updateSettings, { defaultCurrency: "USD" });
    await owner.mutation(api.onboarding.updateInvestmentSettings, {
      ...DEFAULT_INVESTMENT_SETTINGS,
      stalePriceDays: 3,
    });
    await owner.mutation(api.onboarding.updateInvestmentSettings, {
      ...DEFAULT_INVESTMENT_SETTINGS,
    });
    const row = await owner.query(api.onboarding.getUserSettings, {});
    expect(row?.defaultCurrency).toBe("USD");
    expect(row?.investments).toEqual({});
  });

  it("rejects a value out of range and requires sign-in", async () => {
    const t = newTest();
    const owner = t.withIdentity({ subject: OWNER });
    await expect(
      owner.mutation(api.onboarding.updateInvestmentSettings, {
        ...DEFAULT_INVESTMENT_SETTINGS,
        concentrationThreshold: 2,
      }),
    ).rejects.toThrow(/concentrationThreshold/);
    await expect(
      t.mutation(api.onboarding.updateInvestmentSettings, {
        ...DEFAULT_INVESTMENT_SETTINGS,
      }),
    ).rejects.toThrow(/Not authenticated/);
  });
});
