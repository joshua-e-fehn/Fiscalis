import { describe, expect, it } from "vitest";
import fixtures from "../pricing/fixtures/yahooQuoteSummary.json";
import { parseFundMetadata } from "../pricing/yahooFundMetadata";
import { ISSUER_ALIASES, issuerDisplayName, issuerNameKey, issuerResolver } from "./issuers";

const h = (symbol: string, name: string) => ({ symbol, name });

describe("issuerNameKey", () => {
  it("drops share classes and legal forms", () => {
    expect(issuerNameKey("Alphabet Inc Class A")).toBe("alphabet");
    expect(issuerNameKey("Alphabet Inc Class C")).toBe("alphabet");
    expect(issuerNameKey("Alphabet Inc-Cl A")).toBe("alphabet");
    expect(issuerNameKey("Berkshire Hathaway Inc Class B")).toBe("berkshire hathaway");
    expect(issuerNameKey("Meta Platforms Inc Class A")).toBe("meta platforms");
    expect(issuerNameKey("Volkswagen AG Vz")).toBe("volkswagen");
    expect(issuerNameKey("Taiwan Semiconductor Manufacturing Co Ltd")).toBe(
      "taiwan semiconductor manufacturing",
    );
  });

  it("keeps names that only look like a class", () => {
    expect(issuerNameKey("Classic Holdings Ltd")).toBe("classic");
    expect(issuerNameKey("Clorox Co")).toBe("clorox");
  });

  it("is empty when nothing distinctive is left", () => {
    expect(issuerNameKey("Co Ltd")).toBe("");
    expect(issuerNameKey("A Inc")).toBe("");
  });
});

describe("issuerDisplayName", () => {
  it("drops only the share class", () => {
    expect(issuerDisplayName("Alphabet Inc Class C")).toBe("Alphabet Inc");
    expect(issuerDisplayName("Alphabet Inc-Cl A")).toBe("Alphabet Inc");
    expect(issuerDisplayName("Apple Inc")).toBe("Apple Inc");
  });
});

describe("issuerResolver", () => {
  it("groups share classes by the alias map", () => {
    const r = issuerResolver([h("GOOGL", "Alphabet A"), h("GOOG", "GOOG"), h("AAPL", "Apple")]);
    expect(r.of(h("GOOGL", "Alphabet A")).key).toBe(r.of(h("GOOG", "GOOG")).key);
    expect(r.of(h("GOOG", "GOOG")).name).toBe("Alphabet Inc");
    expect(r.of(h("AAPL", "Apple")).key).not.toBe(r.of(h("GOOG", "GOOG")).key);
  });

  it("groups BRK-A and BRK-B, whatever the separator", () => {
    const r = issuerResolver([h("BRK-B", "x"), h("brk.a", "y")]);
    expect(r.of(h("BRK-B", "x")).key).toBe(r.of(h("brk.a", "y")).key);
  });

  it("groups share classes by name when no alias is known", () => {
    const r = issuerResolver([
      h("ACME-A", "Acme Widgets Corp Class A"),
      h("ACME-B", "Acme Widgets Corp Class B"),
      h("OTHER", "Other Widgets Corp"),
    ]);
    const a = r.of(h("ACME-A", "Acme Widgets Corp Class A"));
    expect(r.of(h("ACME-B", "Acme Widgets Corp Class B")).key).toBe(a.key);
    expect(a.name).toBe("Acme Widgets Corp");
    expect(r.of(h("OTHER", "Other Widgets Corp")).key).not.toBe(a.key);
  });

  it("is independent of the order holdings come in", () => {
    const list = [h("GOOG", "Alphabet Inc Class C"), h("GOOGL", "Alphabet Inc Class A")];
    const one = issuerResolver(list).of(list[0]).key;
    const other = issuerResolver([...list].reverse()).of(list[0]).key;
    expect(one).toBe(other);
  });

  it("joins the recorded Alphabet classes of the fixtures", () => {
    const top = parseFundMetadata(fixtures["IWDA.AS"])!.topHoldings;
    const r = issuerResolver(top);
    const googl = top.find((x) => x.symbol === "GOOGL")!;
    const goog = top.find((x) => x.symbol === "GOOG")!;
    expect(r.of(googl).key).toBe(r.of(goog).key);
    const distinct = new Set(top.map((x) => r.of(x).key));
    expect(distinct.size).toBe(top.length - 1);
  });

  it("treats a holding it was not built over as its own issuer", () => {
    const r = issuerResolver([]);
    expect(r.of(h("X", "Xylem"))).toEqual({ key: "s:X", name: "Xylem" });
  });

  it("lists each alias symbol once", () => {
    const symbols = ISSUER_ALIASES.flatMap((a) => a.symbols);
    expect(new Set(symbols).size).toBe(symbols.length);
    expect(symbols.every((s) => s === s.toUpperCase())).toBe(true);
  });
});
