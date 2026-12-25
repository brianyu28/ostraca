/**
 * CSV (RFC 4180): fields separated by a delimiter, quoted with "…" when they contain the
 * delimiter, quotes or line breaks ("" is a literal quote). Reading detects comma, semicolon or
 * tab from the first line.
 */

/**
 * The text of a CSV file: UTF-8, or else what spreadsheets on Windows save, which is UTF-16 (it
 * starts with a byte-order mark) or Windows-1252.
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** The delimiter used most often (outside quotes) in the first line. */
export function detectDelimiter(text: string): string {
  const counts = new Map([',', ';', '\t'].map((d) => [d, 0]));
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (ch === '\n' || ch === '\r') break;
    else if (counts.has(ch)) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ',';
}

/** Parses CSV text into rows of cells (blank lines are skipped). */
export function parseCsv(text: string, delimiter = detectDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; // byte-order mark
  while (i < text.length) {
    const ch = text[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
    i++;
  }
  row.push(cell);
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

function quote(cell: string): string {
  return /[",;\t\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/**
 * A cell a spreadsheet would run as a formula (`=`, `+`, `-`, `@`, tab or CR first), prefixed
 * with `'` so it shows as text. Plain numbers such as `-5` or `+1.5` are left alone. Text that
 * already looks prefixed gets one more, so `restoreFormula` always finds the original.
 */
export function neutralizeFormula(cell: string): string {
  if (!/^'*[=+\-@\t\r]/.test(cell)) return cell;
  if (/^[+-]?\d[\d,.\s]*%?$/.test(cell)) return cell;
  return `'${cell}`;
}

/** Takes off a `'` that `neutralizeFormula` added. */
export function restoreFormula(cell: string): string {
  const original = cell.slice(1);
  return cell.startsWith("'") && neutralizeFormula(original) === cell ? original : cell;
}

/**
 * Writes rows as CSV with CRLF line endings (what spreadsheets expect). Cells that would run
 * as formulas are neutralized, so an exported value can't execute in the reader's spreadsheet.
 */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.map((cell) => quote(neutralizeFormula(cell))).join(',')).join('\r\n');
}
