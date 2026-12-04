/**
 * PayPal's activity download (CSV) as PayPal records (paypal.ts).
 *
 * The export is made under Activity → Statements → Activity download
 * ("Aktivitäten → Kontoauszüge → Aktivitätsdownload"). Its columns depend
 * on the account's language: German headers (Datum, Uhrzeit, Zeitzone,
 * Name, Typ, Status, Währung, Brutto, Entgelt, Netto, Guthaben,
 * Transaktionscode, Zugehöriger Transaktionscode, Auswirkung auf Guthaben)
 * or English ones (Date, Time, TimeZone, Name, Type, Status, Currency,
 * Gross, Fee, Net, Balance, Transaction ID, Reference Txn ID, Balance
 * Impact), in any order, among many others this parser ignores (e-mail
 * and shipping addresses never leave it). Fields are separated by commas
 * or semicolons; amounts use the locale's decimal mark ("-1.234,56" in
 * German). Older exports are CP1252, newer ones UTF-8 with a BOM
 * (decodePaypalCsv).
 *
 * The Balance column is the running balance of the row's currency after
 * the row, so the balance per currency is the one of its latest row. A
 * "Completed payments" export has no Balance column and yields
 * transactions only.
 *
 * Framework-free: runs in the browser (the import card parses the file
 * there and sends only these records), in Convex functions and in vitest.
 */

import { splitCsvLine } from "./dkbCsv";
import {
  PAYPAL_TEXT_MAX,
  type PaypalBalanceImpact,
  type PaypalBalanceRecord,
  type PaypalTransactionRecord,
} from "./paypal";

// ═══════════════════════════════════════════════════════════════
// Decoding
// ═══════════════════════════════════════════════════════════════

/** CP1252's 0x80–0x9F (the rest of the code page is Latin-1). */
const CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6,
  0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d, 0x8f, 0x90, 0x2018, 0x2019,
  0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a,
  0x0153, 0x9d, 0x017e, 0x0178,
];

function decodeCp1252(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) {
    text += String.fromCharCode(
      byte >= 0x80 && byte <= 0x9f ? CP1252_HIGH[byte - 0x80] : byte,
    );
  }
  return text;
}

/**
 * The text of an export file: UTF-8 (with or without a BOM), UTF-16 with
 * a BOM, and otherwise CP1252, the encoding of older Windows-locale
 * exports (decoded here, since not every runtime's TextDecoder has it).
 */
export function decodePaypalCsv(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return decodeCp1252(bytes);
  }
}

// ═══════════════════════════════════════════════════════════════
// Columns
// ═══════════════════════════════════════════════════════════════

type Column =
  | "date"
  | "time"
  | "timeZone"
  | "name"
  | "type"
  | "status"
  | "currency"
  | "gross"
  | "fee"
  | "net"
  | "balance"
  | "transactionId"
  | "referenceTransactionId"
  | "balanceImpact"
  | "description";

/** Header names per column, normalized (headerKey), German and English. */
const HEADERS: Record<Column, { de: readonly string[]; en: readonly string[] }> = {
  date: { de: ["datum"], en: ["date"] },
  time: { de: ["uhrzeit"], en: ["time"] },
  timeZone: { de: ["zeitzone"], en: ["timezone", "time zone"] },
  name: { de: [], en: ["name"] },
  type: { de: ["typ", "beschreibung"], en: ["type", "description"] },
  status: { de: [], en: ["status"] },
  currency: { de: ["währung"], en: ["currency"] },
  gross: { de: ["brutto"], en: ["gross"] },
  fee: { de: ["entgelt", "gebühr"], en: ["fee"] },
  net: { de: ["netto"], en: ["net"] },
  balance: { de: ["guthaben", "kontostand"], en: ["balance"] },
  transactionId: { de: ["transaktionscode"], en: ["transaction id"] },
  referenceTransactionId: {
    de: ["zugehöriger transaktionscode"],
    en: ["reference txn id", "reference transaction id"],
  },
  balanceImpact: { de: ["auswirkung auf guthaben"], en: ["balance impact"] },
  description: {
    de: ["artikelbezeichnung", "betreff", "hinweis"],
    en: ["item title", "subject", "note"],
  },
};

function headerKey(header: string): string {
  return header
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/**
 * The indexes of each known column, several when more than one header
 * maps to it (the first non-empty value wins: Item Title before Subject
 * before Note). Null without a date, currency, amount and transaction id
 * column.
 */
function mapColumns(
  header: string[],
): { columns: Partial<Record<Column, number[]>>; german: boolean } | null {
  const columns: Partial<Record<Column, number[]>> = {};
  let german = false;
  const entries = Object.entries(HEADERS) as [Column, (typeof HEADERS)[Column]][];
  for (const [column, names] of entries) {
    for (const name of [...names.de, ...names.en]) {
      const index = header.findIndex((h) => headerKey(h) === name);
      if (index < 0) continue;
      (columns[column] ??= []).push(index);
      if (names.de.includes(name)) german = true;
    }
  }
  const ok =
    columns.date &&
    columns.currency &&
    (columns.gross || columns.net) &&
    columns.transactionId;
  return ok ? { columns, german } : null;
}

// ═══════════════════════════════════════════════════════════════
// Values
// ═══════════════════════════════════════════════════════════════

/**
 * An amount in either notation: "-1.234,56" (decimal comma) or
 * "-1,234.56" (decimal point), with `decimal` the file's decimal mark.
 * NaN when the text is not a number.
 */
export function paypalAmount(text: string, decimal: "," | "."): number {
  const compact = text.replace(/[\s  '’]/g, "");
  if (!compact) return NaN;
  const thousands = decimal === "," ? "." : ",";
  const normalized = compact.split(thousands).join("").replace(decimal, ".");
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(normalized) ? Number(normalized) : NaN;
}

/**
 * The file's decimal mark, read from its amounts: a comma or point
 * followed by exactly two digits at the end is a decimal mark; the
 * header's language decides when no amount shows it (whole amounts).
 */
function detectDecimal(values: string[], german: boolean): "," | "." {
  for (const value of values) {
    const v = value.trim();
    if (/,\d{1,2}$/.test(v) && !/\.\d{1,2}$/.test(v)) return ",";
    if (/\.\d{1,2}$/.test(v)) return ".";
  }
  return german ? "," : ".";
}

/** Time zones of US-locale exports, whose dates are month first. */
const MONTH_FIRST_ZONES = /^(PST|PDT|MST|MDT|CST|CDT|EST|EDT|AKST|AKDT|HST|America\/)/i;

type DateOrder = "dmy" | "mdy";

/** Whether slashed dates are day or month first, from the file's own dates. */
function detectDateOrder(dates: string[], zones: string[]): DateOrder {
  for (const date of dates) {
    const m = /^(\d{1,2})\/(\d{1,2})\/\d{2,4}$/.exec(date.trim());
    if (!m) continue;
    if (Number(m[1]) > 12) return "dmy";
    if (Number(m[2]) > 12) return "mdy";
  }
  return zones.some((z) => MONTH_FIRST_ZONES.test(z.trim())) ? "mdy" : "dmy";
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A date of the export as YYYY-MM-DD, or null. */
export function paypalDate(text: string, order: DateOrder = "dmy"): string | null {
  const t = text.trim();
  let year: number;
  let month: number;
  let day: number;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t))) {
    [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  } else if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(t))) {
    [day, month, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
  } else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(t))) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    [day, month] = order === "dmy" ? [a, b] : [b, a];
    year = Number(m[3]);
  } else {
    return null;
  }
  if (year < 100) year += 2000;
  const valid = new Date(Date.UTC(year, month - 1, day));
  if (
    valid.getUTCFullYear() !== year ||
    valid.getUTCMonth() !== month - 1 ||
    valid.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** A time of day as HH:MM:SS (24-hour, or with AM/PM), or undefined. */
export function paypalTime(text: string): string | undefined {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(text.trim());
  if (!m) return undefined;
  let hours = Number(m[1]);
  const meridiem = m[4]?.toLowerCase();
  if (meridiem === "pm" && hours < 12) hours += 12;
  if (meridiem === "am" && hours === 12) hours = 0;
  const [minutes, seconds] = [Number(m[2]), Number(m[3] ?? 0)];
  if (hours > 23 || minutes > 59 || seconds > 59) return undefined;
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

const BALANCE_IMPACT: Record<string, PaypalBalanceImpact> = {
  credit: "credit",
  haben: "credit",
  gutschrift: "credit",
  debit: "debit",
  soll: "debit",
  belastung: "debit",
  memo: "memo",
};

/** Cut to PAYPAL_TEXT_MAX; undefined when blank. */
function text(value: string | undefined, max = PAYPAL_TEXT_MAX): string | undefined {
  const trimmed = value?.trim().replace(/\s+/g, " ");
  return trimmed ? trimmed.slice(0, max) : undefined;
}

// ═══════════════════════════════════════════════════════════════
// Records and the file
// ═══════════════════════════════════════════════════════════════

/**
 * The file's records: lines joined while a quoted field is open, so a
 * note with a line break stays one record ("" inside quotes keeps the
 * quote count even).
 */
function csvRecords(text: string): string[] {
  const records: string[] = [];
  let pending: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    pending = pending === null ? line : `${pending}\n${line}`;
    if ((pending.match(/"/g)?.length ?? 0) % 2 === 0) {
      records.push(pending);
      pending = null;
    }
  }
  if (pending !== null) records.push(pending);
  return records;
}

/** The delimiter of a header line: whichever of , ; and tab splits it most. */
function detectDelimiter(line: string): string {
  return [",", ";", "\t"]
    .map((d) => ({ d, n: splitCsvLine(line, d).length }))
    .sort((a, b) => b.n - a.n)[0].d;
}

/** Header lines searched before giving up (a few title lines may come first). */
const HEADER_SEARCH_LINES = 10;

export interface PaypalCsvResult {
  /** Data rows read */
  rows: number;
  /** Rows left out: no transaction id, or an unreadable date, currency or amount */
  skipped: number;
  /** One per transaction id, oldest first */
  transactions: PaypalTransactionRecord[];
  /** The latest balance per currency, from the Balance column */
  balances: PaypalBalanceRecord[];
  /** The header language */
  language: "de" | "en";
}

/**
 * The transactions and balances of a PayPal activity export. Null when
 * the text is not one (no header row with date, currency, amount and
 * transaction id columns).
 */
export function parsePaypalCsv(input: string): PaypalCsvResult | null {
  const records = csvRecords(input.replace(/^﻿/, ""));
  let headerIndex = -1;
  let delimiter = ",";
  let mapped: ReturnType<typeof mapColumns> = null;
  for (let i = 0; i < Math.min(records.length, HEADER_SEARCH_LINES); i++) {
    if (!records[i].trim()) continue;
    delimiter = detectDelimiter(records[i]);
    mapped = mapColumns(splitCsvLine(records[i], delimiter));
    if (mapped) {
      headerIndex = i;
      break;
    }
  }
  if (!mapped || headerIndex < 0) return null;
  const { columns, german } = mapped;

  const rows = records
    .slice(headerIndex + 1)
    .filter((r) => r.trim())
    .map((r) => splitCsvLine(r, delimiter));
  const first = (row: string[], column: Column) => {
    for (const index of columns[column] ?? []) {
      const value = row[index]?.trim();
      if (value) return value;
    }
    return undefined;
  };
  const amountColumn = columns.gross ? "gross" : "net";
  const decimal = detectDecimal(
    rows.flatMap((r) => [first(r, amountColumn) ?? "", first(r, "balance") ?? ""]),
    german,
  );
  const dateOrder = detectDateOrder(
    rows.map((r) => first(r, "date") ?? ""),
    rows.map((r) => first(r, "timeZone") ?? ""),
  );

  type Parsed = PaypalTransactionRecord & { balance?: number; position: number };
  const parsed: Parsed[] = [];
  let skipped = 0;
  rows.forEach((row, position) => {
    const id = text(first(row, "transactionId"), 64);
    const date = paypalDate(first(row, "date") ?? "", dateOrder);
    const currency = first(row, "currency")?.toUpperCase();
    const gross = paypalAmount(first(row, "gross") ?? "", decimal);
    const feeText = first(row, "fee");
    const fee = feeText === undefined ? 0 : paypalAmount(feeText, decimal);
    const netText = first(row, "net");
    const net = netText === undefined ? gross + fee : paypalAmount(netText, decimal);
    const grossOrNet = columns.gross ? gross : net - fee;
    if (
      !id ||
      !date ||
      !currency ||
      !/^[A-Z]{3}$/.test(currency) ||
      !Number.isFinite(grossOrNet) ||
      !Number.isFinite(fee) ||
      !Number.isFinite(net)
    ) {
      skipped++;
      return;
    }
    const balanceText = first(row, "balance");
    const balance = balanceText === undefined ? NaN : paypalAmount(balanceText, decimal);
    const impact = BALANCE_IMPACT[first(row, "balanceImpact")?.toLowerCase() ?? ""];
    const time = paypalTime(first(row, "time") ?? "");
    const counterpartyName = text(first(row, "name"));
    const type = text(first(row, "type"));
    const status = text(first(row, "status"));
    const referenceTransactionId = text(first(row, "referenceTransactionId"), 64);
    const description = text(first(row, "description"));
    parsed.push({
      paypalTransactionId: id,
      date,
      ...(time ? { time } : {}),
      gross: grossOrNet,
      fee,
      net,
      currency,
      ...(counterpartyName ? { counterpartyName } : {}),
      ...(type ? { type } : {}),
      ...(status ? { status } : {}),
      ...(impact ? { balanceImpact: impact } : {}),
      ...(referenceTransactionId ? { referenceTransactionId } : {}),
      ...(description ? { description } : {}),
      ...(Number.isFinite(balance) ? { balance } : {}),
      position,
    });
  });

  // Exports list newest or oldest first; rows of the same second keep the
  // file's order, read in the file's direction
  const newestFirst =
    parsed.length > 1 &&
    chronoKey(parsed[0]) > chronoKey(parsed[parsed.length - 1]);
  parsed.sort(
    (a, b) =>
      chronoKey(a).localeCompare(chronoKey(b)) ||
      (newestFirst ? b.position - a.position : a.position - b.position),
  );

  const byId = new Map<string, PaypalTransactionRecord>();
  const balances = new Map<string, PaypalBalanceRecord>();
  for (const { balance, position: _position, ...record } of parsed) {
    // A transaction listed twice (pending, then completed) keeps its latest row
    byId.delete(record.paypalTransactionId);
    byId.set(record.paypalTransactionId, record);
    if (balance !== undefined) {
      balances.set(record.currency, {
        currency: record.currency,
        balance,
        asOf: record.time ? `${record.date}T${record.time}` : record.date,
      });
    }
  }

  return {
    rows: rows.length,
    skipped,
    transactions: [...byId.values()],
    balances: [...balances.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
    language: german ? "de" : "en",
  };
}

function chronoKey(t: { date: string; time?: string }): string {
  return `${t.date}T${t.time ?? "00:00:00"}`;
}
