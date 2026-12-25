/** Which field each column of an imported file goes to, and what stops the import. */
import type { FieldType } from '@/domain/schema/types';
import { LIMITS, withSuffix } from '@/domain/schema/limits';

export interface Mapping {
  /** 'skip', 'primary', 'new' or an existing field id. */
  target: string;
  name: string;
  type: FieldType;
  config?: Record<string, unknown> | undefined;
}

/** Field names from a file's headers: never empty or too long, and numbered when repeated. */
export function columnNames(headers: readonly string[], width: number): string[] {
  const used = new Set<string>();
  return Array.from({ length: width }, (_, col) => {
    const base = withSuffix((headers[col] ?? '').trim() || `Column ${String(col + 1)}`, '');
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = withSuffix(base, ` ${String(n)}`);
    used.add(name.toLowerCase());
    return name;
  });
}

/**
 * What must change before importing, by column. `existing` holds the collection's field names, or
 * is undefined for a new collection.
 */
export function mappingProblems(
  mappings: readonly Mapping[],
  existing: readonly string[] | undefined,
): string[] {
  const taken = new Set((existing ?? []).map((n) => n.toLowerCase()));
  // A new collection's title is called "Name" unless a column gives it another name.
  if (!existing)
    taken.add((mappings.find((m) => m.target === 'primary')?.name ?? 'Name').trim().toLowerCase());
  const targets = new Set<string>();
  return mappings.map((m) => {
    if (m.target === 'skip') return '';
    if (m.target !== 'new') {
      if (targets.has(m.target)) return 'Another column already goes to this field.';
      targets.add(m.target);
      return '';
    }
    const name = m.name.trim();
    if (!name) return 'Name this field.';
    if (name.length > LIMITS.name) return 'This name is too long.';
    if (taken.has(name.toLowerCase())) return `There’s already a field named “${name}”.`;
    taken.add(name.toLowerCase());
    return '';
  });
}
