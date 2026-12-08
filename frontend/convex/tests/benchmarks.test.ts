/**
 * Benchmark closes (ENG-379): stored per symbol and day, a changed close
 * corrected, read from a day on with the close before it; and the user's
 * pick in their settings.
 */
import { describe, expect, it } from "vitest";
import { api, internal } from "../_generated/api";
import { OWNER, newTest } from "./setup.helpers";

describe("benchmark closes", () => {
  it("upserts closes and reads them from a day with the close before it", async () => {
    const t = newTest();
    const store = (closes: { date: string; close: number }[]) =>
      t.mutation(internal.benchmarks.storeCloses, { symbol: "EUNL.DE", closes });
    expect(
      await store([
        { date: "2026-12-03", close: 100 },
        { date: "2026-12-04", close: 101 },
        { date: "2026-12-07", close: 102 },
      ]),
    ).toBe(3);
    // Unchanged closes are not rewritten; a corrected one is
    expect(
      await store([
        { date: "2026-12-04", close: 101 },
        { date: "2026-12-07", close: 102.5 },
      ]),
    ).toBe(1);

    expect(
      await t.query(api.benchmarks.getCloses, { benchmark: "msci-world", since: "2026-12-05" }),
    ).toEqual([
      { date: "2026-12-04", close: 101 },
      { date: "2026-12-07", close: 102.5 },
    ]);
    expect(await t.query(api.benchmarks.getCloses, { benchmark: "msci-world" })).toHaveLength(3);
    expect(await t.query(api.benchmarks.getCloses, { benchmark: "sp500" })).toEqual([]);
    await expect(t.query(api.benchmarks.getCloses, { benchmark: "dax" })).rejects.toThrow();

    const latest = await t.query(internal.benchmarks.latestCloses, {});
    expect(latest).toContainEqual({ symbol: "EUNL.DE", latestDate: "2026-12-07" });
    expect(latest).toContainEqual({ symbol: "SXR8.DE", latestDate: null });
  });

  it("stores the user's benchmark pick and refuses others", async () => {
    const t = newTest();
    const owner = t.withIdentity({ subject: OWNER });
    await owner.mutation(api.onboarding.updateSettings, { benchmark: "none" });
    expect((await owner.query(api.onboarding.getUserSettings, {}))?.benchmark).toBe("none");
    await expect(
      owner.mutation(api.onboarding.updateSettings, { benchmark: "dax" }),
    ).rejects.toThrow();
  });
});
