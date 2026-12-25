/** Locale-aware number parsing for values typed or pasted by people. */
import { splitCurrency } from './currency';

const separatorCache = new Map<string, { group: string; decimal: string }>();

/** The grouping and decimal separators a locale uses ("," and "." for en-US). */
export function numberSeparators(locale = 'en-US'): { group: string; decimal: string } {
  let seps = separatorCache.get(locale);
  if (!seps) {
    const parts = new Intl.NumberFormat(locale).formatToParts(12345.6);
    seps = {
      group: parts.find((p) => p.type === 'group')?.value ?? ',',
      decimal: parts.find((p) => p.type === 'decimal')?.value ?? '.',
    };
    separatorCache.set(locale, seps);
  }
  return seps;
}

export interface ParsedNumber {
  value: number;
  percent: boolean;
  /** The currencies a symbol or code in the text can stand for (absent without one). */
  currencies?: readonly string[];
}

/**
 * Parses "1,234.5", "$1,234.50", "USD 7", "(12)", "-3", "1.234,5" (de-DE), "25%" (as 25, with
 * `percent: true` in the result). Returns null when the text isn't a number, which includes
 * numbers with anything else around them (codes, times, dates) and digits not grouped in threes.
 */
export function parseLocaleNumber(input: string, locale = 'en-US'): ParsedNumber | null {
  // Spaces include the no-break ones locales group with; some also write a real minus sign.
  let text = input
    .replace(/[\s\u00a0\u202f]+/g, ' ')
    .replace(/\u2212/g, '-')
    .trim();
  const percent = text.endsWith('%');
  if (percent) text = text.slice(0, -1).trim();
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  const { amount, currencies } = splitCurrency(text);
  const { group, decimal } = numberSeparators(locale);
  const match = /^([+-]?) ?([\d., '\u2019]+)(e[+-]?\d+)?$/i.exec(amount);
  if (!match) return null;
  const [, sign, digits = '', exponent = ''] = match;
  if (sign === '-') negative = !negative;
  // A point is read as the decimal separator wherever it doesn't group digits (1.5 in fr-FR).
  const point = decimal !== '.' && group !== '.' && !digits.includes(decimal) ? '.' : decimal;
  const [whole = '', fraction = '', ...more] = digits.split(point);
  const separators = group === ',' || group === '.' ? `[${group} '\u2019]` : "[ '\u2019]";
  const grouped = new RegExp(`^\\d{1,3}(${separators})\\d{3}(\\1\\d{3})*$`);
  if (more.length || !/^\d*$/.test(fraction)) return null;
  if (!(/^\d*$/.test(whole) || grouped.test(whole)) || !(whole || fraction)) return null;
  const value = Number(`${whole.replace(/\D/g, '') || '0'}.${fraction || '0'}${exponent}`);
  if (!Number.isFinite(value)) return null;
  return {
    value: negative && value ? -value : value,
    percent,
    ...(currencies ? { currencies } : {}),
  };
}

/** Rounds to a number of decimal places, halves away from zero, without binary noise (1.005 → 1.01). */
export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const scaled = Math.abs(value) * factor;
  // 15 digits are exact in a double: rounding to them turns 100.49999999999999 into 100.5.
  const digits = scaled < 1e15 ? Number(scaled.toPrecision(15)) : scaled;
  const rounded = (Math.sign(value) * Math.round(digits)) / factor;
  // Huge values overflow while scaling; they have no decimals to round anyway.
  if (!Number.isFinite(rounded)) return value;
  return rounded === 0 ? 0 : rounded; // never -0
}
