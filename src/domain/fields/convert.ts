/**
 * Changing a field's type: works out the new configuration and every record's converted value
 * before anything changes, so the UI can preview what will be kept and lost, and the command
 * applies exactly the same plan.
 *
 * Conversions go through text: what people wrote is read by the target type's `parse` in the
 * file's number format, other values are written raw and read by `parseRaw`. Some are direct,
 * where text would lose meaning (select ↔ multi-select, date ↔ date range ↔ date-time, duration →
 * number of seconds). Links convert as their records' titles, formulas as their results.
 */
import type { IdKind } from '@/lib/id';
import { quoteItem, splitList } from '@/lib/list';
import { makeLocalDateTime } from '@/lib/partialDate';
import { FORMULA_ERROR, formulaValue } from '../computed';
import { formulaResultType } from '../formulas/compile';
import { linksOf, type LinkField, type LinkLookup } from '../links';
import { getRecord, iterateRecords, type DocModel } from '../model';
import { recordTitle } from '../records';
import { LIMITS } from '../schema/limits';
import type {
  DateRangeValue,
  Field,
  FieldType,
  FileSettings,
  Id,
  RecordEntity,
  SelectOption,
  Value,
} from '../schema/types';
import { timestampDate } from '../views/dates';
import { fieldType } from './registry';
import { INVALID, RAW_FORMAT, type ConfigContext, type ParseContext } from './model';
import { normalizeOptions, optionByName } from './types/select';

export interface TypeChangePlan {
  /** The field as it will be after the change. */
  field: Field;
  /** New value per record (undefined: the value is removed). Only records that change. */
  values: Map<Id, Value | undefined>;
  /** Records whose value carried over. */
  converted: number;
  /** Of those, records whose value only partly carried over (e.g. a range's end is dropped). */
  partial: number;
  /** Records whose value can't be represented in the new type and will be cleared. */
  lost: number;
  /** A few of the values that will be lost or cut short, as text, for the preview. */
  lostExamples: string[];
}

export interface TypeChangeContext {
  settings: FileSettings;
  newId: (kind: IdKind) => Id;
  /** ISO timestamp (the command's `now`); its date part is "today" for parsing. */
  now: string;
  /** Fast link lookups (the index); without them a link field's links are scanned. */
  links?: LinkLookup;
}

const MAX_EXAMPLES = 5;

/** A value with a field whose type describes it. */
export interface TypedValue {
  field: Field;
  value: Value;
}

/**
 * A record's value as if it were stored: links read as a list of titles, formulas as their
 * result, and created and modified times as date-times. Undefined when empty.
 */
export function sourceValue(
  doc: DocModel,
  field: Field,
  record: RecordEntity,
  ctx: TypeChangeContext,
): TypedValue | undefined {
  const like = (type: FieldType, value: Value, config?: unknown): TypedValue => ({
    field: { ...field, type, config } as Field,
    value,
  });
  const reader = ctx.links && { index: ctx.links, added: new Map<Id, Set<string>>() };
  const linked = (f: LinkField, id: Id) => linksOf(doc, f, id, reader);
  const compute = { today: timestampDate(ctx.now), linked };
  switch (field.type) {
    case 'link': {
      const target = field.config.targetCollectionId;
      const options = linked(field, record.id)
        .map((id) => getRecord(doc, target, id))
        .filter((r) => r !== undefined)
        .map((r) => ({ id: r.id, name: recordTitle(doc, r, compute) }));
      const ids = options.map((o) => o.id);
      return ids.length ? like('multiSelect', ids, { options }) : undefined;
    }
    case 'formula': {
      const value = formulaValue(doc, field, record, compute);
      if (value === FORMULA_ERROR || value === null || value === '' || value === false)
        return undefined;
      if (value === true) return like('checkbox', true);
      if (typeof value === 'number')
        return like('number', value, field.config.number ?? { style: 'plain' });
      const isDate = formulaResultType(doc.fields, field) === 'date';
      return isDate ? like('date', value, {}) : like('text', value, { multiline: true });
    }
    case 'createdTime':
    case 'modifiedTime': {
      const at = field.type === 'createdTime' ? record.createdAt : record.updatedAt;
      const time = new Date(at);
      return field.config.includeTime
        ? like('dateTime', makeLocalDateTime(timestampDate(at), time.getHours(), time.getMinutes()))
        : like('date', timestampDate(at), {});
    }
    default: {
      const value = record.values[field.id];
      return value === undefined ? undefined : { field, value };
    }
  }
}

/** A value as people would write it in the file's number format. */
function readableText({ field, value }: TypedValue, locale: string): string {
  const style = field.type === 'multiSelect' || field.type === 'location' ? 'display' : 'raw';
  return fieldType(field).format(value, field, { ...RAW_FORMAT, locale }, style);
}

/** Types whose text people wrote themselves, in the file's number and date formats. */
const WRITTEN: ReadonlySet<FieldType> = new Set([
  'text',
  'richText',
  'singleSelect',
  'multiSelect',
  'location',
]);

/** A select's options by id, or else by name (after options changed along with the type). */
function sameOptions(from: SelectOption[], ids: readonly Id[], to: SelectOption[]): Id[] {
  return ids.flatMap((id) => {
    const same = to.find((o) => o.id === id);
    const name = from.find((o) => o.id === id)?.name ?? '';
    return same?.id ?? optionByName(to, name)?.id ?? [];
  });
}

/**
 * The value a field of another type takes from this one: `value` is undefined when nothing carries
 * over, and `partial` says that some of it didn't.
 */
export function convertValue(
  source: TypedValue,
  to: Field,
  ctx: ParseContext,
): { value: Value | undefined; partial?: boolean } {
  const { field: from, value } = source;
  const def = fieldType(to);
  if (!def.stored) return { value: undefined };
  const result = (converted: unknown, partial = false) => {
    const normalized = def.normalize(converted, to);
    return normalized === INVALID || normalized === undefined
      ? { value: undefined }
      : { value: normalized, partial };
  };
  const isSelect = to.type === 'singleSelect' || to.type === 'multiSelect';
  if (isSelect && (from.type === 'singleSelect' || from.type === 'multiSelect')) {
    const ids = Array.isArray(value) ? value : [value as Id];
    const kept = sameOptions(from.config.options, ids, to.config.options);
    return to.type === 'multiSelect'
      ? result(kept, kept.length < ids.length)
      : result(kept[0], ids.length > 1);
  }
  switch (`${from.type}>${to.type}`) {
    case 'date>dateRange':
      return result({ start: value });
    case 'dateRange>date':
      return result((value as DateRangeValue).start, 'end' in (value as DateRangeValue));
    case 'date>dateTime':
      return result(`${value as string}T00:00`);
    case 'dateTime>date':
    case 'dateTime>dateRange': {
      const [date, time] = (value as string).split('T');
      return result(to.type === 'date' ? date : { start: date }, time !== '00:00');
    }
    case 'duration>number':
      return result(value);
  }
  let text = readableText(source, ctx.locale);
  if (to.type === 'text' || to.type === 'richText') return result(text);
  if (WRITTEN.has(from.type)) {
    const typed = def.parse(text, to, ctx);
    if (typed !== INVALID) return { value: typed };
  }
  // Text the app wrote, or that only makes sense with a decimal point.
  if (to.type === 'multiSelect') text = quoteItem(text);
  else if (!isSelect) text = fieldType(from).format(value, from, RAW_FORMAT, 'raw');
  const raw = def.parseRaw(text, to);
  if (raw === INVALID || raw === undefined) return { value: undefined };
  return {
    value: raw,
    partial: to.type === 'rating' && typeof value === 'number' && raw !== value,
  };
}

/** Builds select options from the distinct values being converted (in first-seen order). */
function derivedOptions(sources: readonly TypedValue[], multi: boolean, ctx: ConfigContext) {
  const names = new Map<string, string>();
  for (const source of sources) {
    const text = readableText(source, ctx.settings.locale);
    const { field, value } = source;
    const found =
      multi && field.type === 'multiSelect' && Array.isArray(value)
        ? field.config.options.filter((o) => value.includes(o.id)).map((o) => o.name)
        : multi && WRITTEN.has(field.type)
          ? splitList(text)
          : [text.trim()];
    for (const name of found) {
      const key = name.toLowerCase();
      if (name && name.length <= LIMITS.optionName && !names.has(key)) names.set(key, name);
    }
  }
  const result = normalizeOptions({ options: [...names.values()].map((name) => ({ name })) }, ctx);
  return typeof result === 'string' ? { options: [] } : result;
}

/**
 * Plans changing `field` to `toType`. `config` is the new type's configuration from the user;
 * when omitted it is derived (select options from the existing values, options kept when
 * switching between select types). Returns an error message when the change isn't possible.
 */
export function planTypeChange(
  doc: DocModel,
  field: Field,
  toType: FieldType,
  config: unknown,
  ctx: TypeChangeContext,
): TypeChangePlan | string {
  if (toType === 'link') return 'To link records, add a link field instead.';
  if (toType === field.type) return 'The field already has that type.';
  const toDef = fieldType(toType);
  const collection = doc.collections[field.collectionId];
  if (collection?.primaryFieldId === field.id && !toDef.canBePrimary)
    return 'The primary field must be text or a formula.';

  const configCtx: ConfigContext = { settings: ctx.settings, newId: ctx.newId };
  // In creation order, so options derived from values come in the order they were first used.
  const sources = [...iterateRecords(doc, field.collectionId)]
    .sort((a, b) =>
      a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1,
    )
    .flatMap((record) => {
      const source = sourceValue(doc, field, record, ctx);
      return source ? [{ id: record.id, source }] : [];
    });

  let newConfig: unknown;
  if (config !== undefined) {
    newConfig = toDef.normalizeConfig(config, configCtx);
    if (typeof newConfig === 'string') return newConfig;
  } else if (
    (toType === 'singleSelect' || toType === 'multiSelect') &&
    (field.type === 'singleSelect' || field.type === 'multiSelect')
  ) {
    newConfig = field.config;
  } else if (toType === 'singleSelect' || toType === 'multiSelect') {
    newConfig = derivedOptions(
      sources.map((s) => s.source),
      toType === 'multiSelect',
      configCtx,
    );
  } else if (toType === 'text' && (field.type === 'richText' || field.type === 'location')) {
    newConfig = field.type === 'richText' ? { multiline: true } : {};
  } else if (toType === 'number' && field.type === 'formula' && field.config.number) {
    newConfig = field.config.number;
  } else {
    newConfig = toDef.defaultConfig(configCtx);
  }

  const base: Record<string, unknown> = { ...field };
  Reflect.deleteProperty(base, 'config');
  const next = (
    newConfig === undefined
      ? { ...base, type: toType }
      : { ...base, type: toType, config: newConfig }
  ) as Field;

  const parseCtx: ParseContext = {
    locale: ctx.settings.locale,
    today: timestampDate(ctx.now),
  };
  const plan: TypeChangePlan = {
    field: next,
    values: new Map(),
    converted: 0,
    partial: 0,
    lost: 0,
    lostExamples: [],
  };
  for (const { id, source } of sources) {
    const { value, partial } = convertValue(source, next, parseCtx);
    if (value === undefined) plan.lost++;
    else {
      plan.converted++;
      if (partial) plan.partial++;
    }
    if ((value === undefined || partial) && plan.lostExamples.length < MAX_EXAMPLES)
      plan.lostExamples.push(readableText(source, parseCtx.locale));
    if (value !== undefined || fieldType(field).stored) plan.values.set(id, value);
  }
  return plan;
}
