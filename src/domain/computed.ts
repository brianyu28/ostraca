/**
 * Computed values: formula results, worked out on demand and cached per record object (records
 * are immutable, so an edited record is a new object). A cached value is reused while the
 * fields are unchanged, today's date matches (formulas using TODAY, or reading links, whose titles
 * may use it) and, for formulas reading links, the document is the same.
 */
import { fieldType } from './fields/registry';
import { locationText } from './fields/types/other';
import { EvalError, type FormulaType, type RuntimeValue } from './formulas/ast';
import { compileField, type FormulaField } from './formulas/compile';
import { evaluate } from './formulas/evaluate';
import type { LinkField, LinkLookup } from './links';
import { getRecord, type DocModel } from './model';
import { recordTitle } from './records';
import type { DateRangeValue, Field, Id, LocationValue, RecordEntity } from './schema/types';
import { timestampDate } from './views/dates';
import { today as todayDate } from '@/lib/date';
import { partialStart } from '@/lib/partialDate';

export interface ComputeContext {
  today: string;
  /** Linked ids, from the index: scanning every link for each record is far too slow. */
  linked: (field: LinkField, recordId: Id) => readonly Id[];
}

/** Computes from the document's index, as of today. */
export function computeContext(index: LinkLookup | null, today = todayDate()): ComputeContext {
  return { today, linked: (field, recordId) => index?.linked(field, recordId) ?? [] };
}

/** A formula that can't be evaluated for a record (shown as #ERR). */
export const FORMULA_ERROR = Symbol('formula error');
export type FormulaValue = RuntimeValue | typeof FORMULA_ERROR;

interface Entry {
  fields: object;
  today: string;
  doc: object | undefined;
  value: FormulaValue;
  /** Worked out with `cutLoops`, so only right for this record on its own. */
  looped: boolean;
}

const cache = new WeakMap<RecordEntity, Map<Id, Entry>>();

/** The formulas being worked out, outermost first. */
const active: { fieldId: Id; recordId: Id }[] = [];
/**
 * Whether titles linking back to each other are being cut short: a formula reached again through
 * links then reads its own links as blank ("Ann & Bo", not "Ann & Bo & Ann & …").
 */
let cutLoops = false;
const MAX_DEPTH = 100;

/** Thrown to the outermost formula when links lead back to a formula being worked out. */
class LinkLoop extends Error {}

/** A field's value as a formula sees it. */
function inputValue(
  doc: DocModel,
  record: RecordEntity,
  field: Field,
  ctx: ComputeContext,
): RuntimeValue {
  const v = record.values[field.id];
  switch (field.type) {
    case 'formula': {
      const result = formulaValue(doc, field, record, ctx);
      if (result === FORMULA_ERROR) throw new EvalError(`“${field.name}” has an error`);
      return result;
    }
    case 'link':
      return ctx
        .linked(field, record.id)
        .map((id) => getRecord(doc, field.config.targetCollectionId, id))
        .filter((r) => r !== undefined)
        .map((r) => recordTitle(doc, r, ctx))
        .join(', ');
    case 'createdTime':
      return timestampDate(record.createdAt);
    case 'modifiedTime':
      return timestampDate(record.updatedAt);
    case 'checkbox':
      return v === true;
    case 'number':
    case 'rating':
    case 'duration':
      return typeof v === 'number' ? v : null;
    case 'date':
      return typeof v === 'string' ? partialStart(v) : null;
    case 'dateTime':
      return typeof v === 'string' ? v.slice(0, 10) : null;
    case 'dateRange':
      return v === undefined ? null : partialStart((v as DateRangeValue).start);
    case 'location':
      return v === undefined ? null : locationText(v as LocationValue);
    case 'multiSelect':
      return v === undefined ? null : fieldType(field).format(v, field, RAW, 'display');
    default:
      return v === undefined ? null : fieldType(field).format(v, field, RAW, 'raw');
  }
}

const RAW = { locale: 'en-US', defaultCurrency: 'USD', dateStyle: 'iso' } as const;

/** A formula field's value for a record. */
export function formulaValue(
  doc: DocModel,
  field: FormulaField,
  record: RecordEntity,
  ctx: ComputeContext,
): FormulaValue {
  const compiled = compileField(doc.fields, field);
  if (!compiled.ok) return FORMULA_ERROR;
  const { info, node } = compiled;
  // Values of formulas that read links depend on where a loop was entered.
  const cacheable = !(cutLoops && info.usesLinks) || active.length === 0;
  const hit = cacheable ? cache.get(record)?.get(field.id) : undefined;
  if (
    hit &&
    hit.fields === doc.fields &&
    (!(info.usesToday || info.usesLinks) || hit.today === ctx.today) &&
    (!info.usesLinks || hit.doc === doc)
  ) {
    if (hit.looped && active.length > 0) throw new LinkLoop();
    return hit.value;
  }

  const again = active.some(
    (a) => a.fieldId === field.id && (cutLoops || a.recordId === record.id),
  );
  if (!cutLoops && (again || active.length >= MAX_DEPTH)) throw new LinkLoop();
  const run = (): FormulaValue => {
    active.push({ fieldId: field.id, recordId: record.id });
    try {
      return evaluate(node, {
        today: ctx.today,
        fields: doc.fields,
        value: (f) => (again && f.type === 'link' ? null : inputValue(doc, record, f, ctx)),
        linkCount: (f) => (f.type === 'link' ? ctx.linked(f, record.id).length : 0),
      });
    } catch (err) {
      if (!(err instanceof EvalError)) throw err;
      return FORMULA_ERROR;
    } finally {
      active.pop();
    }
  };
  let value: FormulaValue;
  let looped = false;
  try {
    value = run();
  } catch (err) {
    if (!(err instanceof LinkLoop) || active.length > 0) throw err;
    looped = true;
    cutLoops = true;
    try {
      value = run();
    } finally {
      cutLoops = false;
    }
  }
  if (!cacheable) return value;
  let byField = cache.get(record);
  if (!byField) cache.set(record, (byField = new Map<Id, Entry>()));
  byField.set(field.id, {
    fields: doc.fields,
    today: ctx.today,
    doc: info.usesLinks ? doc : undefined,
    value,
    looped,
  });
  return value;
}

export type { FormulaType };
