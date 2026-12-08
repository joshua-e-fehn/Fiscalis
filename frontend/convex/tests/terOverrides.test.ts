/**
 * The user's own TER (ENG-375): stored per security so it survives a
 * re-sync, served with the position metadata (also without a Yahoo row),
 * shown to a team with its owner's value (and only theirs), and refused for a stock, a
 * foreign holding or an implausible TER.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../_generated/api";
import { INTRUDER, NOW, OWNER, newTest, seedUser, type TestConvex } from "./setup.helpers";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const unified = (t: TestConvex, symbol: string) =>
  t
    .withIdentity({ subject: OWNER })
    .query(api.portfolio.getUnifiedPositions, {})
    .then((rows) => rows.find((r) => r.symbol === symbol)!);

const metadataOf = async (t: TestConvex, holdingId: string) =>
  (
    await t.withIdentity({ subject: OWNER }).query(api.securityMetadata.getPositionMetadata, {})
  ).find((m) => m.holdingId === holdingId);

describe("TER overrides", () => {
  it("serves the user's TER with the metadata until it is cleared", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    const owner = t.withIdentity({ subject: OWNER });
    const vwce = await unified(t, "VWCE");
    expect(vwce.subcategory).toBe("etfs");
    // No Yahoo row was read in this test: nothing to serve yet
    expect(await metadataOf(t, vwce._id)).toBeUndefined();

    await owner.mutation(api.terOverrides.set, { holdingId: vwce._id, ter: 0.0022 });
    expect(await metadataOf(t, vwce._id)).toMatchObject({
      key: "VWCE",
      userTer: 0.0022,
      topHoldings: [],
      sectorWeights: {},
    });

    // Setting it again replaces the value, still one row
    await owner.mutation(api.terOverrides.set, { holdingId: vwce._id, ter: 0.0019 });
    const rows = await t.run((ctx) => ctx.db.query("terOverrides").collect());
    expect(rows).toEqual([expect.objectContaining({ userId: OWNER, key: "VWCE", ter: 0.0019 })]);

    // A re-sync replaces the position row; the TER follows the security
    await t.run(async (ctx) => {
      const doc = (await ctx.db.query("brokerPositions").collect()).find(
        (p) => p.symbol === "VWCE",
      )!;
      const { _id, _creationTime, ...fields } = doc;
      void _creationTime;
      await ctx.db.delete(_id);
      await ctx.db.insert("brokerPositions", fields);
    });
    const resynced = await unified(t, "VWCE");
    expect(resynced._id).not.toBe(vwce._id);
    expect((await metadataOf(t, resynced._id))?.userTer).toBe(0.0019);

    await owner.mutation(api.terOverrides.clear, { holdingId: resynced._id });
    expect(await metadataOf(t, resynced._id)).toBeUndefined();
  });

  it("shows a team each owner's own TER, never another member's", async () => {
    const t = newTest();
    const PARTNER = "user_partner";
    await seedUser(t, OWNER);
    await seedUser(t, PARTNER);
    await t.run((ctx) =>
      ctx.db.insert("planGrants", { userId: OWNER, plan: "pro", reason: "complimentary", grantedAt: NOW }),
    );
    const owner = t.withIdentity({ subject: OWNER, name: "Olivia" });
    const partner = t.withIdentity({ subject: PARTNER, name: "Pat" });
    const teamId = await owner.mutation(api.teams.createTeam, { name: "Household" });
    const { token } = await owner.action(api.teams.createInvite, { teamId, role: "member" });
    await partner.mutation(api.teams.acceptInvite, { token });
    await owner.mutation(api.teams.setSharing, { teamId, sharing: true });
    await partner.mutation(api.teams.setSharing, { teamId, sharing: true });

    // Both hold VWCE; only the owner entered a TER
    const vwce = await unified(t, "VWCE");
    await owner.mutation(api.terOverrides.set, { holdingId: vwce._id, ter: 0.0022 });

    const positions = await partner.query(api.teamViews.getUnifiedPositions, { teamId });
    const vwceRows = positions.filter((p) => p.symbol === "VWCE");
    expect(vwceRows).toHaveLength(2);
    const metadata = await partner.query(api.teamViews.getPositionMetadata, { teamId });
    const terOf = (id: string) => metadata.find((m) => m.holdingId === id)?.userTer;
    for (const row of vwceRows) {
      expect(terOf(row._id)).toBe(row.owner?.displayName === "Olivia" ? 0.0022 : undefined);
    }
  });

  it("refuses a stock, an implausible TER and another user's holding", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    await seedUser(t, INTRUDER);
    const owner = t.withIdentity({ subject: OWNER });
    const vwce = await unified(t, "VWCE");
    const sap = await unified(t, "SAP");

    await expect(
      owner.mutation(api.terOverrides.set, { holdingId: sap._id, ter: 0.002 }),
    ).rejects.toThrow(/terNotSupported/);
    await expect(
      owner.mutation(api.terOverrides.set, { holdingId: vwce._id, ter: 0.12 }),
    ).rejects.toThrow(/terInvalid/);
    await expect(
      owner.mutation(api.terOverrides.set, { holdingId: vwce._id, ter: -0.001 }),
    ).rejects.toThrow(/terInvalid/);
    await expect(
      t
        .withIdentity({ subject: INTRUDER })
        .mutation(api.terOverrides.set, { holdingId: vwce._id, ter: 0.002 }),
    ).rejects.toThrow(/holdingNotFound/);
    expect(await t.run((ctx) => ctx.db.query("terOverrides").collect())).toEqual([]);
  });
});
