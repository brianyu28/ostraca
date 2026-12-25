/**
 * Repairs a file the schema refuses: text over its limit, collapsed groups and filters it can't
 * hold, field settings that don't match the field's type and unreadable values. Used only after
 * validation failed, on the migrated JSON; anything else stays an error.
 */
import type { z } from 'zod';
import { newId } from '@/lib/id';
import { isRecordLike } from '../fields/model';
import { FIELD_TYPES, fieldType } from '../fields/registry';
import { DEFAULT_SETTINGS } from './defaults';
import type { IntegrityIssue } from './integrity';
import { LIMITS } from './limits';
import type { JsonObject } from './migrations';
import type { FieldType, FileSettings } from './types';

type Report = (message: string) => void;

const SECTIONS = ['collections', 'fields', 'views', 'records'];

/** Fixes in place what `issues` point at and returns what was done, by entity. */
export function repairFile(doc: JsonObject, issues: readonly z.core.$ZodIssue[]): IntegrityIssue[] {
  const repairs: IntegrityIssue[] = [];
  const settings = { ...DEFAULT_SETTINGS, ...(doc.settings as Partial<FileSettings>) };
  const seen = new Set<string>();
  for (const { path } of issues) {
    const [section, index, key, valueKey] = path;
    if (typeof section !== 'string' || !SECTIONS.includes(section)) continue;
    const entity = (doc[section] as unknown[] | undefined)?.[index as number];
    if (!isRecordLike(entity)) continue;
    // One repair per property (or record value), however many problems it has.
    const target = [section, index, key, section === 'records' ? valueKey : ''].join('.');
    if (seen.has(target)) continue;
    seen.add(target);
    const name = typeof entity.name === 'string' ? `“${entity.name.trim().slice(0, 40)}”` : '';
    const report: Report = (message) => {
      repairs.push({
        entityId: String(entity.id),
        message: name ? `${name}: ${message}` : message,
      });
    };
    if (key === 'name' || key === 'description') {
      const max = LIMITS[key];
      if (shorten(entity, key, max)) report(`shortened the ${key} to ${String(max)} characters`);
    } else if (section === 'fields' && key === 'config') repairConfig(entity, settings, report);
    else if (section === 'views') repairViewSettings(entity, String(key), report);
    else if (section === 'records' && key === 'values')
      repairValue(entity, String(valueKey), report);
  }
  return repairs;
}

function shorten(target: Record<string, unknown>, key: string, max: number): boolean {
  const text = target[key];
  if (typeof text !== 'string' || text.length <= max) return false;
  target[key] = text.trim().slice(0, max);
  return true;
}

function repairConfig(field: Record<string, unknown>, settings: FileSettings, report: Report) {
  if (typeof field.type !== 'string' || !Object.hasOwn(FIELD_TYPES, field.type)) return;
  const def = fieldType(field.type as FieldType);
  const context = { settings, newId };
  const config = isRecordLike(field.config) ? field.config : {};
  if (Array.isArray(config.options))
    for (const option of config.options)
      if (isRecordLike(option)) shorten(option, 'name', LIMITS.optionName);
  const normalized = def.normalizeConfig(config, context);
  field.config = typeof normalized === 'string' ? def.defaultConfig(context) : normalized;
  report('repaired the field’s settings');
}

function repairViewSettings(view: Record<string, unknown>, key: string, report: Report) {
  if (key === 'group' && isRecordLike(view.group) && Array.isArray(view.group.collapsed)) {
    view.group.collapsed = view.group.collapsed.filter(
      (k) => typeof k === 'string' && k.length <= LIMITS.groupKey,
    );
    report('opened collapsed groups that couldn’t be stored');
  }
  if (key === 'filter' && isRecordLike(view.filter)) {
    repairFilterItems(view.filter);
    report('repaired its filter');
  }
}

/** Makes relative dates whole and in range, shortens text, and drops conditions without a value. */
function repairFilterItems(group: Record<string, unknown>) {
  if (!Array.isArray(group.items)) return;
  group.items = group.items.filter((item) => {
    if (!isRecordLike(item)) return false;
    if (Array.isArray(item.items)) repairFilterItems(item);
    shorten(item, 'value', LIMITS.filterText);
    if (isRecordLike(item.value)) {
      const { amount, offset } = item.value;
      if (typeof amount === 'number')
        item.value.amount = Math.min(LIMITS.rollingAmount, Math.max(1, Math.round(amount)));
      if (typeof offset === 'number')
        item.value.offset = Math.min(
          Number.MAX_SAFE_INTEGER,
          Math.max(-Number.MAX_SAFE_INTEGER, Math.round(offset)),
        );
    }
    return item.value !== null;
  });
}

function repairValue(record: Record<string, unknown>, fieldId: string, report: Report) {
  const { values } = record;
  if (!isRecordLike(values)) return;
  const value = values[fieldId];
  let shortened = shorten(values, fieldId, LIMITS.text);
  if (isRecordLike(value))
    for (const [part, max] of Object.entries(LOCATION_LIMITS))
      if (shorten(value, part, max)) shortened = true;
  if (shortened) report('shortened a value that was too long');
  else {
    Reflect.deleteProperty(values, fieldId);
    report('removed a value that couldn’t be read');
  }
}

const LOCATION_LIMITS = {
  name: LIMITS.locationLine,
  address: LIMITS.locationLine,
  city: LIMITS.locationPart,
  region: LIMITS.locationPart,
  country: LIMITS.locationPart,
};
