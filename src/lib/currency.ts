/** Recognizing currency symbols and codes around a typed or imported amount. */

/**
 * Currencies each symbol can stand for, the usual one first. Letters alone are listed only where
 * they can't be mistaken for part of a code or a unit ("B12", "5 ft").
 */
const SYMBOLS: Readonly<Record<string, readonly string[]>> = {
  $: ['USD', 'CAD', 'AUD', 'NZD', 'MXN', 'HKD', 'SGD'],
  US$: ['USD'],
  CA$: ['CAD'],
  C$: ['CAD'],
  AU$: ['AUD'],
  A$: ['AUD'],
  NZ$: ['NZD'],
  HK$: ['HKD'],
  NT$: ['TWD'],
  MX$: ['MXN'],
  S$: ['SGD'],
  R$: ['BRL'],
  '€': ['EUR'],
  '£': ['GBP'],
  '¥': ['JPY', 'CNY'],
  'JP¥': ['JPY'],
  'CN¥': ['CNY'],
  '₹': ['INR'],
  '₩': ['KRW'],
  '₪': ['ILS'],
  '₫': ['VND'],
  '₱': ['PHP'],
  '₺': ['TRY'],
  '₽': ['RUB'],
  '₴': ['UAH'],
  '฿': ['THB'],
  Rs: ['INR', 'PKR', 'LKR', 'NPR'],
  'Rs.': ['INR', 'PKR', 'LKR', 'NPR'],
  kr: ['SEK', 'NOK', 'DKK', 'ISK'],
  'kr.': ['DKK', 'SEK', 'NOK', 'ISK'],
  zł: ['PLN'],
  Kč: ['CZK'],
};

const SYMBOL = Object.keys(SYMBOLS)
  .sort((a, b) => b.length - a.length)
  .map((s) => s.replace(/[$.]/g, '\\$&'))
  .join('|');
const MARK = `${SYMBOL}|\\p{Sc}|[A-Z]{3}`;
const BEFORE = new RegExp(`^([+-]?)\\s*(${MARK})\\s*(?=[\\d.,+-])`, 'u');
const AFTER = new RegExp(`(?<=[\\d.,])\\s*(${MARK})$`, 'u');

let codes: Set<string> | undefined;

/** Whether a three-letter code is a currency ("USD", not "SKU"). */
function isCurrencyCode(code: string): boolean {
  codes ??= new Set(Intl.supportedValuesOf('currency'));
  return codes.has(code);
}

/**
 * Takes a currency symbol or code off an amount ("US$5" → "5", "-€3" → "-3"). `currencies` lists
 * the codes the symbol can stand for (empty when it isn't known), and is absent without one.
 */
export function splitCurrency(text: string): { amount: string; currencies?: readonly string[] } {
  const before = BEFORE.exec(text);
  const mark = before?.[2] ?? AFTER.exec(text)?.[1];
  if (mark === undefined || (/^[A-Z]{3}$/.test(mark) && !isCurrencyCode(mark)))
    return { amount: text };
  const amount = before
    ? (before[1] ?? '') + text.slice(before[0].length)
    : text.slice(0, -mark.length).trimEnd();
  return { amount, currencies: SYMBOLS[mark] ?? (/^[A-Z]{3}$/.test(mark) ? [mark] : []) };
}
