/**
 * Board layout: a view's records split into columns by one field (single select, checkbox or
 * rating), with an "empty" column, in manual card order while the view isn't sorted.
 */
import type { Field, Id, RecordEntity, View } from '../schema/types';

export interface BoardColumn {
  /** Option id, 'true'/'false', a rating, or '' for no value. */
  key: string;
  records: RecordEntity[];
}

/** The column keys a field gives, in order (the empty column first). */
export function columnKeys(field: Field): string[] {
  switch (field.type) {
    case 'singleSelect':
      return ['', ...field.config.options.map((o) => o.id)];
    case 'checkbox':
      return ['false', 'true'];
    case 'rating':
      return ['', ...Array.from({ length: field.config.max }, (_, i) => String(i + 1))];
    default:
      return [''];
  }
}

/** A record's column key. */
export function columnOf(record: RecordEntity, field: Field): string {
  const v = record.values[field.id];
  if (field.type === 'checkbox') return v === true ? 'true' : 'false';
  if (field.type === 'rating') return typeof v === 'number' ? String(v) : '';
  return typeof v === 'string' ? v : '';
}

/** The value a card takes when dropped in a column. */
export function columnValue(field: Field, key: string): unknown {
  if (field.type === 'checkbox') return key === 'true' ? true : undefined;
  if (field.type === 'rating') return key ? Number(key) : undefined;
  return key || undefined;
}

/** Records in the board's manual card order; those not in it follow in their own order. */
export function inCardOrder(view: View, records: readonly RecordEntity[]): readonly RecordEntity[] {
  const cardOrder = view.board?.cardOrder;
  if (!cardOrder?.length) return records;
  const position = new Map(cardOrder.map((id, i) => [id, i]));
  const placed = records.filter((r) => position.has(r.id));
  placed.sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
  return [...placed, ...records.filter((r) => !position.has(r.id))];
}

/**
 * Splits records (already filtered and, if the view is sorted, in sort order) into columns. An
 * unsorted view keeps the board's manual card order.
 */
export function boardColumns(
  view: View,
  field: Field,
  records: readonly RecordEntity[],
): BoardColumn[] {
  const board = view.board;
  const ordered = view.sorts?.length ? records : inCardOrder(view, records);
  const columns = new Map<string, RecordEntity[]>(columnKeys(field).map((k) => [k, []]));
  for (const r of ordered) {
    const key = columnOf(r, field);
    let list = columns.get(key);
    if (!list) columns.set(key, (list = [])); // a value no longer in the options
    list.push(r);
  }
  return (
    [...columns]
      // The no-value column shows only when it has cards (and never with hideEmpty).
      .filter(([key, list]) => !(key === '' && (board?.hideEmpty || list.length === 0)))
      .map(([key, list]) => ({ key, records: list }))
  );
}

/**
 * The board's card order after moving a card before another, or to the end of its column when
 * `beforeId` is null. `order` is every card of the collection, also those a filter or search
 * hides, so they keep their places; `column` is the target column's visible cards.
 */
export function movedOrder(
  order: readonly Id[],
  column: readonly Id[],
  recordId: Id,
  beforeId: Id | null,
): Id[] {
  const ids = order.filter((id) => id !== recordId);
  const last = column.filter((id) => id !== recordId).at(-1);
  let at = beforeId === null ? -1 : ids.indexOf(beforeId);
  if (at < 0) at = last === undefined ? ids.length : ids.indexOf(last) + 1;
  ids.splice(at, 0, recordId);
  return ids;
}
