import { toText } from '@/shared/utils/validation/record-fields.util.js';

/** Cells a spreadsheet would run as a formula (CSV injection) — prefixed with `'` on export. */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * A cell that is exactly a phone number — an optional `+`, then 10–15 digits — cannot hold a
 * formula, so it is written as is: a `'+91…` phone breaks an import into another system.
 */
const PHONE_NUMBER = /^\+?\d{10,15}$/;

/**
 * A cell that is entirely a plain decimal — an optional `-`, digits, an optional `.` and digits
 * (`-12.5`, `-3`) — cannot hold a formula either, so a negative amount stays a number in the
 * spreadsheet. `-1+cmd` and `-A1` are not plain decimals and are still defused.
 */
const PLAIN_DECIMAL = /^-?\d+(\.\d+)?$/;

/**
 * One item of an array cell: as is, unless it holds the separator `|` or a double quote — then in
 * double quotes with its own doubled, so `red|blue` reads as one item, not two.
 */
function listItem(value: unknown): string {
  const text = toText(value);
  return /[|"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Whether every item of a non-empty list is an object (not a date) — a list of records. */
function isRecordList(value: unknown[]): boolean {
  return (
    value.length > 0 &&
    value.every((item) => typeof item === 'object' && item !== null && !(item instanceof Date))
  );
}

/**
 * One CSV cell: arrays joined with `|` (each item through {@link listItem}) — a list of records
 * (every item an object) one JSON array instead — objects as JSON, quoted when needed, formulas
 * defused — a phone number and a plain decimal kept as is.
 */
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text: string;
  if (!Array.isArray(value)) text = toText(value);
  else if (isRecordList(value)) text = JSON.stringify(value);
  else text = value.map(listItem).join('|');
  if (FORMULA_START.test(text) && !PHONE_NUMBER.test(text) && !PLAIN_DECIMAL.test(text)) {
    text = `'${text}`;
  }
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * Rows as RFC 4180 CSV — the header is the union of the rows' keys in first-seen order; cells
 * that start like a formula are prefixed with `'` so a spreadsheet shows them as text — except a
 * cell that is exactly a phone number or a plain decimal, which cannot run as a formula. An array is
 * one cell, its items joined with `|`; an item that holds `|` or a double quote is in double quotes;
 * a list of records (every item an object) is one JSON array.
 */
export function toCsv(rows: readonly Record<string, unknown>[]): string {
  const columns: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
  }
  const lines = [columns.map(csvCell).join(',')];
  for (const row of rows) lines.push(columns.map((column) => csvCell(row[column])).join(','));
  return `${lines.join('\r\n')}\r\n`;
}
