/** CSV import helpers: guessing a new field's type from a column's values. */
import { splitList } from '@/lib/list';
import { parseLocaleNumber, type ParsedNumber } from '@/lib/number';
import { parsePartialDate } from '@/lib/parseDate';
import { datePrecision } from '@/lib/partialDate';
import { INVALID, RAW_FORMAT, type ParseContext } from './fields/model';
import { fieldType } from './fields/registry';
import { cleanUrl } from './fields/types/text';
import type { Field, FieldType } from './schema/types';

export interface Inferred {
  type: Exclude<FieldType, 'link' | 'formula' | 'createdTime' | 'modifiedTime'>;
  config?: Record<string, unknown>;
}

const CHECKS = new Set(['true', 'false', 'yes', 'no', 'y', 'n', 'x', '✓', '✔', 'checked', '']);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What a column of text is read with. */
export interface InferContext extends ParseContext {
  /** The file's currency, preferred where a symbol such as "$" stands for several. */
  defaultCurrency?: string | undefined;
}

/**
 * The number format for a column whose values are all numbers, or undefined. Amounts keep the
 * currency they name; a column that names several isn't one number field.
 */
function numberConfig(
  values: readonly string[],
  ctx: InferContext,
): Record<string, unknown> | undefined {
  const parsed = readNumbers(values, ctx.locale);
  if (!parsed) return undefined;
  const marked = parsed.flatMap((n) => (n.currencies ? [n.currencies] : []));
  const [first] = marked;
  if (!first) return { style: 'plain' };
  const shared = first.filter((code) => marked.every((codes) => codes.includes(code)));
  if (shared.length === 0) return undefined;
  const decimals = parsed.map((n) => String(n.value).split('.')[1]?.length ?? 0);
  return {
    style: 'currency',
    decimals: Math.min(10, Math.max(2, ...decimals)),
    currency: shared.includes(ctx.defaultCurrency ?? '') ? ctx.defaultCurrency : shared[0],
  };
}

/** Every value read as a number, in the file's format or else with a decimal point. */
function readNumbers(values: readonly string[], locale: string): ParsedNumber[] | undefined {
  for (const l of [locale, RAW_FORMAT.locale]) {
    const parsed = values.map((v) => parseLocaleNumber(v, l));
    if (!parsed.includes(null)) return parsed as ParsedNumber[];
  }
  return undefined;
}

/**
 * Whether a column holds raw text (numbers with a decimal point, as Ostraca exports them) that the
 * file's own number format can't read. One format applies to the whole column, because "1.234"
 * means two different numbers.
 */
export function readsAsRaw(values: readonly string[], field: Field, ctx: ParseContext): boolean {
  const def = fieldType(field);
  let better = false;
  for (const v of values) {
    const typed = def.parse(v, field, ctx) !== INVALID;
    const raw = def.parseRaw(v, field) !== INVALID;
    if (typed && !raw) return false;
    if (raw && !typed) better = true;
  }
  return better;
}

/** The record titles a cell of a link column names. */
export function linkedTitles(text: string, multiple: boolean): string[] {
  const names = splitList(text);
  return multiple || names.length < 2 ? names : [text.trim()];
}

/** The most specific type every non-empty value of a column fits. */
export function inferType(values: readonly string[], ctx: InferContext): Inferred {
  const filled = values.map((v) => v.trim()).filter(Boolean);
  if (filled.length === 0) return { type: 'text', config: {} };
  if (
    filled.every((v) => CHECKS.has(v.toLowerCase())) &&
    filled.some((v) => v.toLowerCase() !== 'no')
  )
    return { type: 'checkbox' };
  // Codes, phone numbers and long ids would lose digits as numbers.
  const codes = filled.some((v) => /^(0\d|\+\d{7}|\d{16})/.test(v));
  const number = codes ? undefined : numberConfig(filled, ctx);
  if (number) return { type: 'number', config: number };
  const dates = filled.map((v) => parsePartialDate(v, { ...ctx, allowPartial: true }));
  if (!dates.includes(null)) {
    const partial = dates.some((d) => d !== null && datePrecision(d) !== 'day');
    return { type: 'date', config: partial ? { partial: true } : {} };
  }
  if (filled.every((v) => EMAIL.test(v))) return { type: 'email' };
  if (filled.every((v) => /^(https?:\/\/|www\.)/i.test(v) && cleanUrl(v) !== null))
    return { type: 'url', config: {} };
  if (filled.some((v) => v.includes('\n'))) return { type: 'text', config: { multiline: true } };
  // Few distinct short values: a select (multiple when values list several).
  const multi = filled.some((v) => v.includes(','));
  const names = new Set(
    (multi ? filled.flatMap(splitList) : filled).map((v) => v.trim().toLowerCase()).filter(Boolean),
  );
  const short = [...names].every((n) => n.length <= 40);
  if (filled.length >= 4 && short && names.size <= Math.max(3, Math.min(30, filled.length / 3)))
    return { type: multi ? 'multiSelect' : 'singleSelect', config: { options: [] } };
  return { type: 'text', config: {} };
}
