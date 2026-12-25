/** Lists as one line of text: "a, b", with an item quoted when it holds a separator. */

/** Quotes text that `special` matches, or that could be read as quoted ("" is a literal quote). */
export function quoteItem(text: string, special = /[,;\n]/): string {
  return special.test(text) || text.startsWith('"') ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Items as text `splitList` reads back: `Rock, "Food, drink"`. */
export function joinList(items: readonly string[]): string {
  return items.map((item) => quoteItem(item)).join(', ');
}

/** Splits text at separators outside quotes; pieces are trimmed and unquoted (empty ones kept). */
export function splitPieces(text: string, separators = ',;\n'): string[] {
  const quoted = new RegExp(`\\s*"((?:[^"]|"")*)"[^\\S\\n]*(?=[${separators}]|$)`, 'y');
  const plain = new RegExp(`[^${separators}]*`, 'y');
  const pieces: string[] = [];
  for (let at = 0; at <= text.length; at++) {
    quoted.lastIndex = plain.lastIndex = at;
    const match = quoted.exec(text);
    if (match) {
      pieces.push((match[1] ?? '').replace(/""/g, '"').trim());
      at = quoted.lastIndex;
    } else {
      pieces.push((plain.exec(text)?.[0] ?? '').trim());
      at = plain.lastIndex;
    }
  }
  return pieces;
}

/** Splits a typed or pasted list: "a, b; c", one item per line, or items in quotes. */
export function splitList(text: string): string[] {
  return splitPieces(text).filter(Boolean);
}
