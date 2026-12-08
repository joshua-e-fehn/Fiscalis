/**
 * Security metadata (ENG-351): the refresh resolves each held ETF, fund
 * and stock to a Yahoo symbol, stores what quoteSummary says, keeps the
 * last row when a read fails, and the query serves a user's positions only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { INTRUDER, NOW, OWNER, newTest, seedUser, type TestConvex } from "./setup.helpers";
import fixtures from "../../../services/pricing/fixtures/yahooQuoteSummary.json";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/**
 * Yahoo, stubbed: the session handshake, a search per query and the
 * recorded quoteSummary payloads; `failing` symbols answer 500.
 */
function mockYahoo(failing: string[] = []) {
  const requests: string[] = [];
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push(url);
    if (url.startsWith("https://fc.yahoo.com")) {
      return new Response("", {
        status: 404,
        headers: { "Set-Cookie": "A3=session; Domain=.yahoo.com; Secure" },
      });
    }
    if (url.includes("/v1/test/getcrumb")) {
      const cookie = new Headers(init?.headers).get("Cookie");
      return new Response(cookie === "A3=session" ? "crumb123" : "", {
        status: cookie ? 200 : 401,
      });
    }
    if (url.includes("/v1/finance/search")) {
      const q = new URL(url).searchParams.get("q");
      const quotes =
        q === "VWCE"
          ? [{ symbol: "VWCE.DE", quoteType: "ETF" }]
          : q === "SAP"
            ? [{ symbol: "AAPL", quoteType: "EQUITY" }]
            : [];
      return json({ quotes });
    }
    const summary = url.match(/quoteSummary\/([^?]+)/);
    if (summary) {
      const symbol = decodeURIComponent(summary[1]);
      if (!url.includes("crumb=crumb123")) return json({}, 401);
      if (failing.includes(symbol)) return json({}, 500);
      const payload = (fixtures as Record<string, unknown>)[symbol];
      return payload ? json(payload) : json({ quoteSummary: { result: null } }, 404);
    }
    throw new Error(`unexpected request ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { requests, fetchMock };
}

const rows = (t: TestConvex) =>
  t.run((ctx) => ctx.db.query("securityMetadata").collect());

describe("security metadata refresh", () => {
  it("stores the metadata of each held ETF and stock", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    const yahoo = mockYahoo();

    const result = await t.action(internal.actions.securityMetadata.refreshSecurityMetadata, {});
    // VWCE and SAP (broker); the depot ISIN finds no describable listing
    expect(result).toMatchObject({ securities: 3, stored: 2 });
    const stored = await rows(t);
    const vwce = stored.find((r) => r.key === "VWCE")!;
    expect(vwce).toMatchObject({
      symbol: "VWCE.DE",
      source: "yahoo",
      distribution: "accumulating",
      family: "Vanguard Group (Ireland) Limited",
      fetchedAt: NOW,
    });
    // VWCE.DE reports no TER: stored as absent, never 0
    expect(vwce.ter).toBeUndefined();
    expect(vwce.topHoldings).toHaveLength(10);
    expect(stored.find((r) => r.key === "SAP")?.sector).toBe("Technology");
    // Only identifiers left the deployment
    expect(yahoo.requests.join(" ")).not.toContain(OWNER);
  });

  it("skips fresh rows after a sync and keeps the last row when a read fails", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    mockYahoo();
    await t.action(internal.actions.securityMetadata.refreshSecurityMetadata, {});

    vi.setSystemTime(NOW + 60_000);
    const yahoo = mockYahoo(["VWCE.DE"]);
    const again = await t.action(internal.actions.securityMetadata.refreshSecurityMetadata, {
      userId: OWNER,
    });
    // Only the depot ISIN without a row is due
    expect(again.read).toBe(1);

    const forced = await t.action(internal.actions.securityMetadata.refreshSecurityMetadata, {
      force: true,
    });
    expect(forced.read).toBe(3);
    expect(yahoo.requests.some((u) => u.includes("quoteSummary/VWCE.DE"))).toBe(true);
    const vwce = (await rows(t)).find((r) => r.key === "VWCE")!;
    // The failed read left the earlier row in place
    expect(vwce.fetchedAt).toBe(NOW);
    expect((await rows(t)).find((r) => r.key === "SAP")?.fetchedAt).toBe(NOW + 60_000);
  });

  it("still reads a known listing when Yahoo's search fails", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    // The depot ISIN's price refresh already chose a listing for it
    await t.run((ctx) =>
      ctx.db.insert("assetPrices", {
        provider: "yahoo",
        symbol: "DE000A2N8127",
        ticker: "IWDA.AS",
        quoteType: "ETF",
        price: 100,
        currency: "EUR",
        fetchedAt: NOW,
      }),
    );
    const { fetchMock } = mockYahoo();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) =>
        String(input).includes("/v1/finance/search")
          ? json({}, 500)
          : fetchMock(input, init),
      ),
    );
    await t.action(internal.actions.securityMetadata.refreshSecurityMetadata, {});
    expect((await rows(t)).find((r) => r.key === "DE000A2N8127")).toMatchObject({
      symbol: "IWDA.AS",
      ter: 0.002,
    });
  });

  it("stores nothing when Yahoo refuses the session", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    );
    const result = await t.action(internal.actions.securityMetadata.refreshSecurityMetadata, {});
    expect(result.stored).toBe(0);
    expect(await rows(t)).toEqual([]);
  });
});

describe("getPositionMetadata", () => {
  it("serves the user's own positions only", async () => {
    const t = newTest();
    await seedUser(t, OWNER);
    mockYahoo();
    await t.action(internal.actions.securityMetadata.refreshSecurityMetadata, {});

    const owner = await t.withIdentity({ subject: OWNER }).query(
      api.securityMetadata.getPositionMetadata,
      {},
    );
    const positions = await t
      .withIdentity({ subject: OWNER })
      .query(api.portfolio.getUnifiedPositions, {});
    const vwce = positions.find((p) => p.symbol === "VWCE")!;
    expect(owner.find((m) => m.holdingId === vwce._id)).toMatchObject({
      key: "VWCE",
      distribution: "accumulating",
    });
    expect(owner).toHaveLength(2);

    expect(
      await t.withIdentity({ subject: INTRUDER }).query(
        api.securityMetadata.getPositionMetadata,
        {},
      ),
    ).toEqual([]);
    expect(await t.query(api.securityMetadata.getPositionMetadata, {})).toEqual([]);
  });
});
