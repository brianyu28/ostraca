/**
 * The cells last copied from a table, with their stored values. The clipboard only holds text,
 * which can't carry everything (a location's parts and coordinates, option names with commas),
 * so pasting text that is still the last copy uses the values instead.
 */
import { INVALID } from '@/domain/fields/model';
import { fieldType } from '@/domain/fields/registry';
import { optionByName } from '@/domain/fields/types/select';
import type { Field, Id, Value } from '@/domain/schema/types';

export interface CopiedCell {
  /** The cell as clipboard text. */
  text: string;
  field: Field;
  /** The stored value; linked record ids for link fields. */
  value: Value | undefined;
}

let last: { text: string; cells: CopiedCell[][] } | null = null;

/** Clipboards may change line breaks. */
const lineBreaks = (text: string) => text.replace(/\r\n?/g, '\n');

export function rememberCopy(text: string, cells: CopiedCell[][]): void {
  last = { text: lineBreaks(text), cells };
}

/** The cells behind clipboard text, when it is what was last copied from a table. */
export function copiedCells(text: string): CopiedCell[][] | null {
  return last !== null && lineBreaks(text) === last.text ? last.cells : null;
}

function optionIds(cell: CopiedCell, field: Field): Id[] | null {
  if (cell.field.type !== 'singleSelect' && cell.field.type !== 'multiSelect') return null;
  if (field.type !== 'singleSelect' && field.type !== 'multiSelect') return null;
  const from = cell.field.config.options;
  const to = field.config.options;
  const ids: Id[] = [];
  for (const id of [cell.value].flat() as Id[]) {
    const option =
      to.find((o) => o.id === id) ?? optionByName(to, from.find((o) => o.id === id)?.name ?? '');
    if (!option) return null;
    ids.push(option.id);
  }
  return field.type === 'multiSelect' || ids.length === 1 ? ids : null;
}

/**
 * A copied cell's value for another field, or null when it has to be read from its text (the
 * types differ, or it isn't valid there). `linkable` says whether a record can be linked to.
 */
export function valueForField(
  cell: CopiedCell,
  field: Field,
  linkable: (collectionId: Id, recordId: Id) => boolean,
): { value: Value | undefined } | null {
  if (cell.text === '') return { value: undefined };
  if (cell.value === undefined) return null;
  if (field.type === 'link') {
    const from = cell.field;
    const target = field.config.targetCollectionId;
    if (from.type !== 'link' || from.config.targetCollectionId !== target) return null;
    const ids = (cell.value as Id[]).filter((id) => linkable(target, id));
    return ids.length === 0 || (ids.length > 1 && !field.config.multiple) ? null : { value: ids };
  }
  const options = optionIds(cell, field);
  if (options === null && cell.field.type !== field.type) return null;
  const input = options && field.type === 'singleSelect' ? options[0] : (options ?? cell.value);
  const value = fieldType(field).normalize(input, field);
  return value === INVALID ? null : { value };
}
