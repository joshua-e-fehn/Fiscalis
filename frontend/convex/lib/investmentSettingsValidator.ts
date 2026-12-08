import { v } from "convex/values";

/**
 * The investment thresholds as stored in userSettings.investments
 * (services/settings/investmentSettings.ts): every field optional, since
 * only the values that differ from the defaults are stored. Read back
 * through resolveInvestmentSettings, which defaults the rest.
 */
export const investmentSettingsValidator = v.object({
  largestPositionWarning: v.optional(v.number()),
  concentrationThreshold: v.optional(v.number()),
  stalePriceDays: v.optional(v.number()),
  staleValuationMonths: v.optional(v.number()),
  expiringSoonDays: v.optional(v.number()),
  etfOverlapThreshold: v.optional(v.number()),
  highTerThreshold: v.optional(v.number()),
});
