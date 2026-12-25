import { RAW_FORMAT } from '@/domain/fields/model';
import { fieldType } from '@/domain/fields/registry';
import type { EditorProps } from './types';

/** The text a value is edited as: every digit and part of it, as `parse` reads it in the locale. */
export function editText(
  props: Pick<EditorProps, 'field' | 'value' | 'initial' | 'parse'>,
): string {
  const { field, value, initial, parse } = props;
  if (initial !== undefined) return initial;
  if (value === undefined) return '';
  return fieldType(field).format(value, field, { ...RAW_FORMAT, locale: parse.locale }, 'raw');
}
