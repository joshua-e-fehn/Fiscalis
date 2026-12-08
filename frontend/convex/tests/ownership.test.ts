/**
 * Trust boundary (ENG-237): every public query and mutation, found by
 * walking the deployed modules, is called by a second user with the first
 * user's document ids. The call must fail or come back without any of the
 * owner's data, and must leave the owner's documents as they were. A
 * positive control calls the same function as the owner, so a rejection is
 * the ownership check and not bad arguments.
 *
 * A new public function is covered automatically. If its arguments cannot be
 * generated, or the owner's own call fails with the generated ones, add an
 * entry to ARG_OVERRIDES.
 */
import http from "node:http";
import https from "node:https";
import { makeFunctionReference } from "convex/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { encrypt } from "../lib/encryption";
import {
  INTRUDER,
  NOW,
  OWNER,
  dumpAll,
  newTest,
  publicFunctions,
  seedUser,
  type PublicFunction,
  type TestConvex,
  type ValidatorJSON,
} from "./setup.helpers";

type Args = Record<string, unknown>;

/** A 32-byte AES key for the tests only. */
const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

/** Owner-specific strings: provider ids embed the user (lib/demoData.ts). */
const OWNER_MARKERS = [OWNER, OWNER.replace(/[^A-Za-z0-9]/g, "")];

/** Arguments for the functions the generator cannot serve (replace its output). */
const ARG_OVERRIDES: Record<string, (ids: SeedIds) => Args> = {
  "metalPrices:closes": () => ({ resolution: "day", from: NOW - 86_400_000 * 30 }),
  "onboarding:saveUserSettings": () => ({ defaultCurrency: "EUR", language: "en", theme: "dark" }),
  "onboarding:updateOnboardingStep": () => ({ step: 2 }),
  "onboarding:skipStep": () => ({ step: 2, nextStep: 3 }),
  "onboarding:setBirthDate": () => ({ birthDate: "1990-01-01" }),
  "classification:overridePlaidAccountClassification": (ids) => ({
    accountId: ids.plaidAccounts[0],
    category: "cash",
    subcategory: "savings-accounts",
  }),
  "classification:overrideBrokerPositionClassification": (ids) => ({
    positionId: ids.brokerPositions[0],
    category: "bonds",
    subcategory: "government",
  }),
  "bitpanda:setUserOverride": (ids) => ({
    holdingId: ids.bitpandaHoldings[0],
    category: "equities",
    subcategory: "stocks",
  }),
  "paypal:importCsv": (ids) => ({
    connectionId: ids.paypalConnections[0],
    transactions: [
      {
        paypalTransactionId: "OWNERCALL0000001",
        date: "2026-11-01",
        gross: -5,
        fee: 0,
        net: -5,
        currency: "EUR",
      },
    ],
    balances: [{ currency: "EUR", balance: 209.37, asOf: "2026-11-15" }],
  }),
  "loans:recordPayment": (ids) => ({
    loanId: ids.loans[0],
    paymentDate: "2026-11-01",
    amount: 500,
    principalPortion: 500,
    interestPortion: 0,
    paymentType: "additional_principal",
  }),
  "loans:updatePayment": (ids) => ({ paymentId: ids.loanPayments[0], amount: 1300 }),
  "loans:updateLoan": (ids) => ({ loanId: ids.loans[0], name: "Renamed" }),
  "loans:saveScenario": (ids) => ({ loanId: ids.loans[0], name: "More", extraPerPeriod: 100 }),
  "loans:updateScenario": (ids) => ({ scenarioId: ids.loanScenarios[0], name: "Renamed" }),
  "vault:updateVaultItem": (ids) => ({ vaultItemId: ids.vaultItems[0], storageLocation: "Home" }),
  "vault:addTransaction": (ids) => ({
    vaultItemId: ids.vaultItems[0],
    transactionType: "buy",
    quantity: 1,
    pricePerUnit: 6000,
    currency: "EUR",
    transactionDate: "2026-11-01",
  }),
  "vault:sellItems": (ids) => ({
    sales: [{ vaultItemId: ids.vaultItems[0], quantity: 1, pricePerUnit: 7000 }],
    currency: "EUR",
    transactionDate: "2026-11-01",
  }),
  "vault:addVaultItemFromCatalog": (ids) => ({ catalogItemId: ids.metalCatalog[0], quantity: 1 }),
  "manualAssets:create": (ids) => ({
    category: "collectibles",
    subcategory: "watches",
    name: "Demo watch",
    currency: "EUR",
    valuations: [{ date: "2026-11-01", value: 5000 }],
    linkedLoanId: ids.loans[0],
  }),
  "manualAssets:update": (ids) => ({
    assetId: ids.manualAssets[0],
    category: "real-estate",
    subcategory: "residential",
    name: "Renamed",
    currency: "EUR",
    valuations: [{ date: "2026-11-01", value: 350000 }],
  }),
  // The owner's private-equity fund (seededTest), not the demo's flat
  "manualAssets:addCapitalFlow": (ids) => ({
    assetId: ids.privateEquity[0],
    flow: { date: "2026-11-01", type: "call", amount: 5000 },
  }),
  "manualAssets:updateCapitalFlow": (ids) => ({
    assetId: ids.privateEquity[0],
    flowId: "call-1",
    flow: { date: "2026-11-01", type: "call", amount: 25000, currency: "USD" },
  }),
  "manualAssets:removeCapitalFlow": (ids) => ({
    assetId: ids.privateEquity[0],
    flowId: "call-1",
  }),
  "valuationOverrides:set": (ids) => ({
    holding: { source: "brokerPosition", id: ids.brokerPositions[0] },
    kind: "markToModel",
    pricePerUnit: 100,
    currency: "EUR",
    asOf: "2026-11-01",
    annualRatePercent: 5,
  }),
  // The holding is a unified position id (a string): the owner's ETF
  "terOverrides:set": (ids) => ({ holdingId: ids.brokerPositions[0], ter: 0.002 }),
  "terOverrides:clear": (ids) => ({ holdingId: ids.brokerPositions[0] }),
  "pies:create": () => ({
    name: "Demo pie",
    slices: [{ weight: 100, target: { kind: "category", category: "equities" } }],
  }),
  "pies:update": (ids) => ({
    pieId: ids.pies[0],
    name: "Renamed",
    slices: [
      { weight: 70, target: { kind: "category", category: "equities" } },
      { weight: 30, target: { kind: "category", category: "bonds" } },
    ],
  }),
  "goals:create": (ids) => ({
    name: "Bike",
    currency: "EUR",
    price: 800,
    rule: { kind: "counter", trackerId: ids.goalTrackers[1], count: 10 },
  }),
  "goals:update": (ids) => ({
    goalId: ids.goals[0],
    name: "Renamed",
    currency: "EUR",
    price: 1600,
    rule: { kind: "invested", target: { kind: "priceMultiple", multiple: 5 } },
  }),
  "goals:setChecklistItem": (ids) => ({
    goalId: ids.goals[0],
    checklistItemId: "flights",
    done: true,
  }),
  "goals:restore": (ids) => ({ goalId: ids.goals[1] }),
  "goals:entries": (ids) => ({ trackerId: ids.goalTrackers[1] }),
  "retirement:saveRetirementPlan": (ids) => ({ primaryResidenceLoanId: ids.loans[0] }),
  "retirement:getFundingBase": (ids) => ({ primaryResidenceLoanId: ids.loans[0] }),
  // The owner of a team cannot leave it: leave the partner's team instead
  "teams:leaveTeam": (ids) => ({ teamId: ids.teams[1] }),
  "contracts:merge": (ids) => ({
    primaryId: ids.contracts[0],
    secondaryId: ids.contracts[1],
  }),
  "contracts:splitTransactions": (ids) => ({
    sourceContractId: ids.contracts[0],
    txnIds: [ids.contractTransactions[0]],
    newDisplayName: "Split Contract",
  }),
};

/**
 * Functions whose owner call legitimately leaves the stored data as it was
 * (so the mutation positive control only checks that it did not throw).
 */
const OWNER_NOOP = new Set<string>([
  // The seeded classification is the automatic one already
  "classification:resetPlaidAccountClassification",
  "classification:resetBrokerPositionClassification",
  // Schedules internal.contracts.detectForUser asynchronously
  "contracts:requestRedetect",
]);

/**
 * Owner document ids by table, plus `metalCatalog`, the Plaid `plaidItemId`
 * and the owner's private-equity fund (`privateEquity`, a manualAssets id).
 */
type SeedIds = Record<string, string[]>;

// ── Teams (ENG-197) ───────────────────────────────────────────

/** A third user, in the owner's teams; never the intruder. */
const PARTNER = "user_partner";

/**
 * The owner's team (owner sharing, PARTNER a plain member, one open
 * invite) and a team PARTNER owns with the owner as admin (for leaveTeam:
 * an owner cannot leave). The id pools name the partner's membership,
 * since the owner can remove or promote it but not their own.
 */
async function seedTeams(t: TestConvex): Promise<SeedIds> {
  return await t.run(async (ctx) => {
    const team = await ctx.db.insert("teams", {
      userId: OWNER,
      name: "Household",
      createdAt: NOW,
      updatedAt: NOW,
    });
    const member = (teamId: typeof team, userId: string, role: "owner" | "admin" | "member") =>
      ctx.db.insert("teamMembers", {
        teamId,
        userId,
        role,
        displayName: null,
        sharing: true,
        joinedAt: NOW,
      });
    await member(team, OWNER, "owner");
    const partnerMembership = await member(team, PARTNER, "member");
    const invite = await ctx.db.insert("teamInvites", {
      teamId: team,
      userId: OWNER,
      tokenHash: "0".repeat(64),
      role: "member",
      createdAt: NOW,
      expiresAt: NOW + 86_400_000,
    });
    const partnersTeam = await ctx.db.insert("teams", {
      userId: PARTNER,
      name: "Partner's",
      createdAt: NOW,
      updatedAt: NOW,
    });
    await member(partnersTeam, PARTNER, "owner");
    await member(partnersTeam, OWNER, "admin");
    return {
      teams: [team, partnersTeam],
      teamMembers: [partnerMembership],
      teamInvites: [invite],
    };
  });
}

// ── Argument generation ──────────────────────────────────────────

const STRING_FIELDS: Record<string, (ids: SeedIds) => unknown> = {
  itemId: (ids) => ids.plaidItemId[0],
  currency: () => "EUR",
  defaultCurrency: () => "EUR",
  today: () => "2026-11-15",
  birthDate: () => "1990-01-01",
  indicatorCode: () => "NY.GDP.MKTP.CD",
  code: () => "NY.GDP.MKTP.CD",
  symbol: () => "VWCE",
  category: () => "equities",
  query: () => "gdp",
  cursor: () => null,
};

/** String args that name an owner's row by its provider id (plaidItems.itemId). */
const OWNER_REF_FIELDS = new Set(["itemId"]);

/** Whether a validator can carry a document id. */
function hasId(v: ValidatorJSON): boolean {
  switch (v.type) {
    case "id":
      return true;
    case "union":
      return v.value.some(hasId);
    case "array":
      return hasId(v.value);
    case "object":
      return Object.values(v.value).some((f) => hasId(f.fieldType));
    default:
      return false;
  }
}

function generate(v: ValidatorJSON, field: string, ids: SeedIds): unknown {
  if (field in STRING_FIELDS && v.type !== "id" && v.type !== "object") {
    return STRING_FIELDS[field](ids);
  }
  switch (v.type) {
    case "id": {
      const pool = (ids as Record<string, string[] | undefined>)[v.tableName];
      if (!pool?.length) throw new Error(`no seeded ${v.tableName} for ${field}`);
      return pool[0];
    }
    case "string":
      return /date|from|until/i.test(field) ? "2026-11-01" : "demo";
    case "number":
    case "float64":
      return 1;
    case "boolean":
      return false;
    case "null":
      return null;
    case "literal":
      return v.value;
    case "union": {
      const choice = v.value.find(hasId) ?? v.value.find((m) => m.type !== "null");
      return generate(choice ?? v.value[0], field, ids);
    }
    case "array":
      return hasId(v.value) ? [generate(v.value, field, ids)] : [];
    case "record":
      return {};
    case "object": {
      const out: Args = {};
      for (const [key, f] of Object.entries(v.value)) {
        if (f.optional && !hasId(f.fieldType) && !OWNER_REF_FIELDS.has(key)) continue;
        out[key] = generate(f.fieldType, key, ids);
      }
      return out;
    }
    default:
      throw new Error(`cannot generate ${v.type} for ${field}`);
  }
}

function argsFor(fn: PublicFunction, ids: SeedIds): Args {
  const override = ARG_OVERRIDES[fn.name];
  return override ? override(ids) : (generate(fn.args, "", ids) as Args);
}

// ── Setup ────────────────────────────────────────────────────────

async function seededTest(): Promise<{ t: TestConvex; ids: SeedIds }> {
  const t = newTest();
  const owner = await seedUser(t, OWNER);
  await seedUser(t, INTRUDER);
  const catalogId = await t.run((ctx) =>
    ctx.db.insert("metalCatalog", {
      name: "Krugerrand 1 oz",
      metalType: "gold",
      category: "coin",
      purity: 0.9167,
      weightGrams: 33.93,
      fineWeightGrams: 31.1,
      fineWeightOz: 1,
      defaultBuyPremium: 0.04,
      defaultSellPremium: 0,
      isPopular: true,
    }),
  );
  // Real ciphertext (key from the stubbed env) for the provider secrets, so actions get past decrypting
  // the caller's own credentials to the ownership check
  await t.run(async (ctx) => {
    const secret = encrypt("test-secret");
    for (const row of await ctx.db.query("plaidItems").collect()) {
      await ctx.db.patch(row._id, { accessToken: secret });
    }
    for (const row of await ctx.db.query("snaptradeUsers").collect()) {
      await ctx.db.patch(row._id, { snaptradeUserSecret: secret });
    }
    for (const row of await ctx.db.query("bitpandaConnections").collect()) {
      await ctx.db.patch(row._id, { apiKey: secret });
    }
  });
  // The owner is on Pro by grant, so plan reads have an owner row to leak
  await t.run((ctx) =>
    ctx.db.insert("planGrants", {
      userId: OWNER,
      plan: "pro",
      reason: "complimentary",
      grantedAt: NOW,
    }),
  );
  const teams = await seedTeams(t);
  const { contractId, secondContractId, contractTxnId } = await t.run(
    async (ctx) => {
      const c1 = await ctx.db.insert("contracts", {
        userId: OWNER,
        source: "detected",
        direction: "expense",
        merchantKey: "tok:netflix",
        displayName: "Netflix",
        category: "subscriptions",
        cadence: "monthly",
        amountModel: "fixed",
        expectedAmount: 15.99,
        currency: "EUR",
        monthlyEquivalent: 15.99,
        annualEquivalent: 191.88,
        firstChargeDate: "2026-01-04",
        lastChargeDate: "2026-10-04",
        nextExpectedDate: "2026-11-04",
        occurrenceCount: 10,
        lifecycleState: "active",
        confidence: 0.95,
        confidenceTier: "high",
        confidenceReasons: ["stable_cadence", "exact_amount"],
        userStatus: "unreviewed",
        sourceConnectionIds: [],
        engineVersion: 1,
        createdAt: NOW,
        updatedAt: NOW,
      });
      const c2 = await ctx.db.insert("contracts", {
        userId: OWNER,
        source: "detected",
        direction: "expense",
        merchantKey: "tok:spotify",
        displayName: "Spotify",
        category: "subscriptions",
        cadence: "monthly",
        amountModel: "fixed",
        expectedAmount: 10.99,
        currency: "EUR",
        monthlyEquivalent: 10.99,
        annualEquivalent: 131.88,
        firstChargeDate: "2026-01-10",
        lastChargeDate: "2026-10-10",
        nextExpectedDate: "2026-11-10",
        occurrenceCount: 10,
        lifecycleState: "active",
        confidence: 0.94,
        confidenceTier: "high",
        confidenceReasons: ["stable_cadence", "exact_amount"],
        userStatus: "unreviewed",
        sourceConnectionIds: [],
        engineVersion: 1,
        createdAt: NOW,
        updatedAt: NOW,
      });
      const ct = await ctx.db.insert("contractTransactions", {
        userId: OWNER,
        contractId: c1,
        txnKey: "plaid:seed-nf-1",
        date: "2026-10-04",
        amount: 15.99,
        role: "charge",
        pinned: false,
      });
      return { contractId: c1, secondContractId: c2, contractTxnId: ct };
    },
  );
  const privateEquityId = await t.run((ctx) =>
    ctx.db.insert("manualAssets", {
      userId: OWNER,
      category: "equities",
      subcategory: "private",
      name: "Growth Fund III",
      currency: "EUR",
      valuations: [{ date: "2026-06-30", value: 70000 }],
      commitment: 100000,
      capitalFlows: [{ id: "call-1", date: "2025-01-15", type: "call", amount: 60000 }],
      createdAt: NOW,
      updatedAt: NOW,
    }),
  );
  const plaidItemId = await t.run(async (ctx) => {
    const item = await ctx.db.get(owner.plaidItems![0]);
    return item!.itemId;
  });
  const ids: SeedIds = {
    ...(owner as SeedIds),
    metalCatalog: [catalogId],
    plaidItemId: [plaidItemId],
    privateEquity: [privateEquityId],
    contracts: [contractId, secondContractId],
    contractTransactions: [contractTxnId],
    ...teams,
  };
  return { t, ids };
}

type Outcome = { ok: true; value: unknown } | { ok: false; error: string };

async function call(
  t: TestConvex,
  fn: PublicFunction,
  args: Args,
  subject: string | null,
): Promise<Outcome> {
  const caller = subject ? t.withIdentity({ subject }) : t;
  try {
    const value =
      fn.kind === "query"
        ? await caller.query(makeFunctionReference<"query", Args>(fn.name), args)
        : fn.kind === "mutation"
          ? await caller.mutation(makeFunctionReference<"mutation", Args>(fn.name), args)
          : await caller.action(makeFunctionReference<"action", Args>(fn.name), args);
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

/** Owner ids and markers found in `value`. */
function ownerReferences(value: unknown, ownerIds: Set<string>): string[] {
  const text = JSON.stringify(value) ?? "";
  const hits = OWNER_MARKERS.filter((m) => text.includes(m));
  for (const id of ownerIds) if (text.includes(id)) hits.push(id);
  return hits;
}

/** Documents of the owner, and every other document that points at one. */
async function ownerFootprint(t: TestConvex, ownerIds: Set<string>) {
  const docs = await dumpAll(t);
  const owned: Record<string, unknown> = {};
  const pointing: string[] = [];
  for (const [id, doc] of docs) {
    if (doc.userId === OWNER) owned[id] = doc;
    else if (ownerReferences(doc, ownerIds).length) pointing.push(id);
  }
  return { owned, pointing };
}

// ── Tests ────────────────────────────────────────────────────────

const functions = publicFunctions();

// Actions reach the providers; in tests every outbound request fails, so an
// action must decide on ownership before it gets there.
// The provider SDKs use axios, which goes through node:http(s), not fetch.
const offline = () => {
  throw new Error("network disabled in tests");
};
beforeAll(() => {
  // Lets the SnapTrade actions get past their config check to the ownership
  // check (the client never connects, see below)
  vi.stubEnv("SNAPTRADE_CLIENT_ID", "test-client");
  vi.stubEnv("SNAPTRADE_SECRET", "test-secret");
  vi.stubEnv("CONVEX_ENCRYPTION_KEY", TEST_ENCRYPTION_KEY);
  vi.stubGlobal("fetch", () => Promise.reject(new Error("network disabled in tests")));
  for (const mod of [http, https]) {
    vi.spyOn(mod, "request").mockImplementation(offline);
    vi.spyOn(mod, "get").mockImplementation(offline);
  }
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("public function enumeration", () => {
  it("finds the app's public queries, mutations and actions", () => {
    expect(functions.length).toBeGreaterThan(100);
    expect(functions.map((f) => f.name)).toContain("actions/plaid:disconnectItem");
    expect(functions.map((f) => f.name)).toContain("loans:deleteLoan");
  });
});

/** A seeded deployment, with the ids of every owner document in it. */
async function fresh() {
  const { t, ids } = await seededTest();
  const ownerIds = new Set(Object.keys((await ownerFootprint(t, new Set())).owned));
  return { t, ids, ownerIds };
}

describe.each(functions.map((fn) => [fn.name, fn] as const))(
  "%s",
  (_, fn) => {
    it("does not let another user read or change the owner's data", async () => {
      const { t, ids, ownerIds } = await fresh();
      const args = argsFor(fn, ids);
      const before = await ownerFootprint(t, ownerIds);

      const outcome = await call(t, fn, args, INTRUDER);
      if (outcome.ok) {
        expect(ownerReferences(outcome.value, ownerIds), "leaked").toEqual([]);
      }
      const after = await ownerFootprint(t, ownerIds);
      expect(after.owned, "owner's documents changed").toEqual(before.owned);
      expect(after.pointing, "intruder's documents point at the owner's").toEqual(
        before.pointing,
      );
    });

    it("does not let a signed-out caller read or change the owner's data", async () => {
      const { t, ids, ownerIds } = await fresh();
      const args = argsFor(fn, ids);
      const before = await ownerFootprint(t, ownerIds);
      const outcome = await call(t, fn, args, null);
      if (outcome.ok) {
        expect(ownerReferences(outcome.value, ownerIds), "leaked").toEqual([]);
      }
      expect((await ownerFootprint(t, ownerIds)).owned).toEqual(before.owned);
    });

    // Actions need the providers for the owner's own call, so they get the
    // two negative checks only
    if (fn.kind !== "action" && targetsOwnerData(fn)) {
      it("serves the owner with the same arguments (positive control)", async () => {
        const { t, ids, ownerIds } = await fresh();
        const args = argsFor(fn, ids);
        const before = await ownerFootprint(t, ownerIds);
        const intruder = await call(t, fn, args, INTRUDER);
        const owner = await call(t, fn, args, OWNER);
        expect(owner.ok ? "ok" : owner.error, "owner's own call failed").toBe("ok");
        if (fn.kind === "query") {
          expect(owner, "owner's result is the same as the intruder's").not.toEqual(intruder);
        } else if (!OWNER_NOOP.has(fn.name)) {
          const after = await ownerFootprint(t, ownerIds);
          expect(after.owned, "owner's call changed nothing").not.toEqual(before.owned);
        }
      });
    }
  },
);

/** Whether the generated arguments name one of the owner's documents. */
function targetsOwnerData(fn: PublicFunction): boolean {
  const fields = fn.args.type === "object" ? fn.args.value : {};
  return hasId(fn.args) || Object.keys(fields).some((k) => OWNER_REF_FIELDS.has(k));
}
