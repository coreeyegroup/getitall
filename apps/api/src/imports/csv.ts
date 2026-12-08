/**
 * CSV reading and writing for bulk imports (RFC 4180: commas, double-quoted fields, doubled quotes, CRLF or LF).
 *
 * Why it exists: product files come from spreadsheets (Excel, Google Sheets, LibreOffice) saved as CSV; one strict,
 *   tested reader keeps what a person sees in their sheet and what the platform imports the same.
 * Purpose: `parseCsv` turns text into a header and rows (a byte order mark is dropped, blank lines skipped, cells
 *   trimmed); `toCsv` writes rows back, quoting where needed and neutralising cells a spreadsheet would run as a
 *   formula (CSV injection).
 * Must never: guess a delimiter, silently drop a cell, or write a cell starting with =, +, -, @ unescaped.
 * Dependencies: none. Consumers: imports.service, imports rules, tests.
 */

export interface ParsedCsv { header: string[]; rows: string[][]; problem: string | null }

export function parseCsv(text: string): ParsedCsv {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records: string[][] = [];
  let record: string[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') { cell += '"'; i += 2; continue; }
        quoted = false; i += 1; continue;
      }
      cell += ch; i += 1; continue;
    }
    if (ch === '"' && cell.trim() === '') { quoted = true; cell = ''; i += 1; continue; }
    if (ch === ',') { record.push(cell); cell = ''; i += 1; continue; }
    if (ch === '\r' || ch === '\n') {
      record.push(cell); records.push(record); record = []; cell = '';
      i += ch === '\r' && source[i + 1] === '\n' ? 2 : 1; continue;
    }
    cell += ch; i += 1;
  }
  if (quoted) return { header: [], rows: [], problem: 'A quoted cell is never closed (a " is missing).' };
  if (cell !== '' || record.length) { record.push(cell); records.push(record); }
  const nonBlank = records.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''));
  if (!nonBlank.length) return { header: [], rows: [], problem: 'The file is empty.' };
  const [header, ...rows] = nonBlank;
  return { header: header.map((h) => h.toLowerCase()), rows, problem: null };
}

const FORMULA = /^[=+\-@\t\r]/;

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (FORMULA.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(header: readonly string[], rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  return [header, ...rows].map((r) => r.map(cellText).join(',')).join('\r\n') + '\r\n';
}
