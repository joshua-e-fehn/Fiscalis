import { describe, expect, it } from "vitest";
import {
  decodePaypalCsv,
  paypalAmount,
  paypalDate,
  paypalTime,
  parsePaypalCsv,
} from "./paypalCsv";
import { isValidPaypalBalance, isValidPaypalTransaction } from "./paypal";

// Column rows of PayPal's activity download (2026), German and English
const DE_HEADER = [
  "Datum", "Uhrzeit", "Zeitzone", "Name", "Typ", "Status", "Währung", "Brutto",
  "Entgelt", "Netto", "Absender E-Mail-Adresse", "Empfänger E-Mail-Adresse",
  "Transaktionscode", "Lieferadresse", "Artikelbezeichnung",
  "Versand- und Bearbeitungsgebühr", "Zugehöriger Transaktionscode",
  "Guthaben", "Betreff", "Hinweis", "Auswirkung auf Guthaben",
];
const EN_HEADER = [
  "Date", "Time", "TimeZone", "Name", "Type", "Status", "Currency", "Gross",
  "Fee", "Net", "From Email Address", "To Email Address", "Transaction ID",
  "Shipping Address", "Item Title", "Shipping and Handling Amount",
  "Reference Txn ID", "Balance", "Subject", "Note", "Balance Impact",
];

type Row = {
  date: string;
  time: string;
  zone?: string;
  name?: string;
  type?: string;
  status?: string;
  currency: string;
  gross: string;
  fee?: string;
  net: string;
  id: string;
  item?: string;
  ref?: string;
  balance?: string;
  note?: string;
  impact?: string;
};

const fields = (r: Row) => [
  r.date, r.time, r.zone ?? "CET", r.name ?? "", r.type ?? "", r.status ?? "",
  r.currency, r.gross, r.fee ?? "0,00", r.net, "ich@example.org", "", r.id, "",
  r.item ?? "", "", r.ref ?? "", r.balance ?? "", "", r.note ?? "", r.impact ?? "",
];

const csv = (header: string[], rows: Row[], delimiter: string) =>
  [header, ...rows.map(fields)]
    .map((f) => f.map((v) => `"${v.replace(/"/g, '""')}"`).join(delimiter))
    .join("\r\n");

const GERMAN_ROWS: Row[] = [
  {
    date: "28.11.2026", time: "09:12:44", name: "Spotify AB",
    type: "Zahlung im Einzugsverfahren mit Zahlungsrechnung",
    status: "Abgeschlossen", currency: "EUR", gross: "-10,99", net: "-10,99",
    id: "1AB23456CD789012E", item: "Premium", balance: "1.239,01", impact: "Soll",
  },
  {
    date: "29.11.2026", time: "14:03:10", name: "Max Müller",
    type: "Zahlung von Privatkonto", status: "Abgeschlossen", currency: "EUR",
    gross: "1.250,00", fee: "-0,35", net: "1.249,65", id: "2BC34567DE890123F",
    balance: "2.488,66", impact: "Haben",
  },
  // A currency conversion: two rows, one per currency
  {
    date: "30.11.2026", time: "18:40:00", type: "Allgemeine Währungsumrechnung",
    status: "Abgeschlossen", currency: "EUR", gross: "-92,50", net: "-92,50",
    id: "3CD45678EF901234G", ref: "4DE56789FG012345H", balance: "2.396,16",
    impact: "Soll",
  },
  {
    date: "30.11.2026", time: "18:40:00", type: "Allgemeine Währungsumrechnung",
    status: "Abgeschlossen", currency: "USD", gross: "100,00", net: "100,00",
    id: "5EF67890GH123456I", ref: "4DE56789FG012345H", balance: "100,00",
    impact: "Haben",
  },
  // A pending authorization moves nothing
  {
    date: "01.12.2026", time: "08:00:00", name: "Shop GmbH",
    type: "Allgemeine Autorisierung", status: "Ausstehend", currency: "EUR",
    gross: "-5,00", net: "-5,00", id: "6FG78901HI234567J", balance: "2.396,16",
    impact: "Memo",
  },
];

/** Encode as CP1252 (Latin-1 range only in these fixtures). */
const cp1252 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

describe("parsePaypalCsv", () => {
  it("reads a German export: semicolons, decimal commas, CP1252", () => {
    const bytes = cp1252(csv(DE_HEADER, GERMAN_ROWS, ";"));
    const result = parsePaypalCsv(decodePaypalCsv(bytes));
    expect(result).not.toBeNull();
    expect(result!.language).toBe("de");
    expect(result!.rows).toBe(5);
    expect(result!.skipped).toBe(0);
    expect(result!.transactions).toHaveLength(5);
    expect(result!.transactions[1]).toEqual({
      paypalTransactionId: "2BC34567DE890123F",
      date: "2026-11-29",
      time: "14:03:10",
      gross: 1250,
      fee: -0.35,
      net: 1249.65,
      currency: "EUR",
      counterpartyName: "Max Müller",
      type: "Zahlung von Privatkonto",
      status: "Abgeschlossen",
      balanceImpact: "credit",
    });
    expect(result!.transactions[2]).toMatchObject({
      referenceTransactionId: "4DE56789FG012345H",
      balanceImpact: "debit",
    });
    expect(result!.transactions[0].description).toBe("Premium");
    expect(result!.balances).toEqual([
      { currency: "EUR", balance: 2396.16, asOf: "2026-12-01T08:00:00" },
      { currency: "USD", balance: 100, asOf: "2026-11-30T18:40:00" },
    ]);
    expect(result!.transactions.every(isValidPaypalTransaction)).toBe(true);
    expect(result!.balances.every(isValidPaypalBalance)).toBe(true);
  });

  it("reads an English export: commas, decimal points, UTF-8 with a BOM, US dates", () => {
    const rows: Row[] = [
      {
        date: "11/30/2026", time: "10:00:00", zone: "PST", name: "Acme Inc.",
        type: "Express Checkout Payment", status: "Completed", currency: "USD",
        gross: "-1,234.56", fee: "0.00", net: "-1,234.56", id: "7GH89012IJ345678K",
        balance: "765.44", impact: "Debit",
      },
      {
        date: "12/01/2026", time: "9:05 PM", zone: "PST", name: "Client",
        type: "Website Payment", status: "Completed", currency: "USD",
        gross: "500.00", fee: "-14.80", net: "485.20", id: "8HI90123JK456789L",
        balance: "1,250.64", impact: "Credit",
      },
    ];
    const text = `﻿${csv(EN_HEADER, rows, ",")}`;
    const bytes = new TextEncoder().encode(text);
    const result = parsePaypalCsv(decodePaypalCsv(bytes))!;
    expect(result.language).toBe("en");
    expect(result.transactions.map((t) => [t.date, t.time, t.gross, t.fee, t.net])).toEqual([
      ["2026-11-30", "10:00:00", -1234.56, 0, -1234.56],
      ["2026-12-01", "21:05:00", 500, -14.8, 485.2],
    ]);
    expect(result.balances).toEqual([
      { currency: "USD", balance: 1250.64, asOf: "2026-12-01T21:05:00" },
    ]);
  });

  it("takes the latest balance from a newest-first file, same second in file order", () => {
    // Newest first: of two rows in the same second, the upper one is later
    const rows = [...GERMAN_ROWS].reverse();
    rows.splice(1, 0, { ...GERMAN_ROWS[4], id: "9IJ01234KL567890M", balance: "2.391,16" });
    const result = parsePaypalCsv(csv(DE_HEADER, rows, ";"))!;
    expect(result.balances.find((b) => b.currency === "EUR")?.balance).toBe(2396.16);
    expect(result.transactions.map((t) => t.date)).toEqual(
      [...result.transactions.map((t) => t.date)].sort(),
    );
  });

  it("keeps one record per transaction id, the latest", () => {
    const pending = { ...GERMAN_ROWS[1], status: "Ausstehend", time: "14:00:00" };
    const result = parsePaypalCsv(csv(DE_HEADER, [pending, GERMAN_ROWS[1]], ";"))!;
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0].status).toBe("Abgeschlossen");
  });

  it("skips rows without an id or with an unreadable amount, keeps a note's line break", () => {
    const rows: Row[] = [
      { ...GERMAN_ROWS[0], id: "" },
      { ...GERMAN_ROWS[1], gross: "n/a" },
      { ...GERMAN_ROWS[2], note: "Zeile eins\nZeile zwei" },
    ];
    const result = parsePaypalCsv(csv(DE_HEADER, rows, ","))!;
    expect(result.rows).toBe(3);
    expect(result.skipped).toBe(2);
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0].description).toBe("Zeile eins Zeile zwei");
  });

  it("reads an export without a Balance column as transactions only", () => {
    const header = DE_HEADER.filter((h) => h !== "Guthaben");
    const rows = GERMAN_ROWS.map((r) => fields(r).filter((_, i) => i !== DE_HEADER.indexOf("Guthaben")));
    const text = [header, ...rows].map((f) => f.map((v) => `"${v}"`).join(";")).join("\n");
    const result = parsePaypalCsv(text)!;
    expect(result.transactions).toHaveLength(5);
    expect(result.balances).toEqual([]);
  });

  it("is null for a file that is not a PayPal export", () => {
    expect(parsePaypalCsv('"Buchungsdatum";"Wertstellung";"Betrag (€)"\n"19.11.26";"19.11.26";"-4,67"')).toBeNull();
    expect(parsePaypalCsv("")).toBeNull();
  });
});

describe("values", () => {
  it("reads amounts in either notation", () => {
    expect(paypalAmount("-1.234,56", ",")).toBe(-1234.56);
    expect(paypalAmount("1,234.56", ".")).toBe(1234.56);
    expect(paypalAmount("1.234", ",")).toBe(1234);
    expect(paypalAmount("0,35", ",")).toBe(0.35);
    expect(paypalAmount("", ",")).toBeNaN();
    expect(paypalAmount("abc", ".")).toBeNaN();
  });

  it("reads dates in the export's formats", () => {
    expect(paypalDate("01.12.2026")).toBe("2026-12-01");
    expect(paypalDate("1.2.26")).toBe("2026-02-01");
    expect(paypalDate("03/04/2026", "dmy")).toBe("2026-04-03");
    expect(paypalDate("03/04/2026", "mdy")).toBe("2026-03-04");
    expect(paypalDate("2026-12-01")).toBe("2026-12-01");
    expect(paypalDate("31.02.2026")).toBeNull();
    expect(paypalDate("yesterday")).toBeNull();
  });

  it("reads times, 24-hour or with AM/PM", () => {
    expect(paypalTime("09:12:44")).toBe("09:12:44");
    expect(paypalTime("9:05")).toBe("09:05:00");
    expect(paypalTime("12:30:00 AM")).toBe("00:30:00");
    expect(paypalTime("25:00")).toBeUndefined();
  });
});

describe("decodePaypalCsv", () => {
  it("decodes UTF-8, UTF-16 and CP1252", () => {
    expect(decodePaypalCsv(new TextEncoder().encode("﻿Währung"))).toBe("Währung");
    expect(decodePaypalCsv(new TextEncoder().encode("Währung"))).toBe("Währung");
    expect(decodePaypalCsv(Uint8Array.from([0x57, 0xe4, 0x80]))).toBe("Wä€");
    const utf16 = Uint8Array.from([0xff, 0xfe, 0x57, 0x00, 0xe4, 0x00]);
    expect(decodePaypalCsv(utf16)).toBe("Wä");
  });
});
