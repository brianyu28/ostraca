/** Three-way merge of JSON values, property by property. */
import { deepEqual } from '@/lib/equal';

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Lists merged item by item: select options (by id) and a view's columns (by field). */
function keyedList(v: unknown): Map<string, unknown> | undefined {
  if (!Array.isArray(v)) return undefined;
  const items = new Map<string, unknown>();
  for (const x of v) {
    const key = isObject(x) ? (x.id ?? x.fieldId) : undefined;
    if (typeof key !== 'string') return undefined;
    items.set(key, x);
  }
  return items;
}

/** The keys of both lists: in the order of the side that rearranged them, with the rest added. */
function mergedOrder(
  base: readonly string[],
  local: readonly string[],
  remote: readonly string[],
  prefer: 'local' | 'remote',
): string[] {
  const moved = (side: readonly string[]) =>
    !deepEqual(
      base.filter((k) => side.includes(k)),
      side.filter((k) => base.includes(k)),
    );
  const first =
    moved(remote) && (!moved(local) || prefer === 'remote') ? [remote, local] : [local, remote];
  return [...new Set(first.flat())];
}

export interface MergeOptions {
  /** The side that wins what both changed. */
  prefer: 'local' | 'remote';
  /** Whether the value at a path is replaced as a whole, never merged inside. */
  atomic?: (path: readonly string[]) => boolean;
  /** Collects the paths changed differently on both sides. */
  conflicts: string[][];
}

/**
 * A side that didn't change from the base gives way to the other; objects merge key by key and
 * keyed lists item by item. Anything changed differently on both sides takes the preferred side
 * and its path is recorded in `conflicts`.
 */
export function merge3(
  base: unknown,
  local: unknown,
  remote: unknown,
  options: MergeOptions,
  path: string[] = [],
): unknown {
  if (deepEqual(local, remote)) return local;
  if (deepEqual(base, local)) return remote;
  if (deepEqual(base, remote)) return local;
  if (!options.atomic?.(path)) {
    if (isObject(local) && isObject(remote)) {
      const b = isObject(base) ? base : {};
      const out: Record<string, unknown> = {};
      for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
        if (key === '__proto__') continue; // never a schema key; assigning it would swap `out`'s prototype
        const value = merge3(b[key], local[key], remote[key], options, [...path, key]);
        if (value !== undefined) out[key] = value;
      }
      return out;
    }
    const l = keyedList(local);
    const r = keyedList(remote);
    if (l && r) {
      const b = keyedList(base) ?? new Map<string, unknown>();
      const out: unknown[] = [];
      for (const key of mergedOrder([...b.keys()], [...l.keys()], [...r.keys()], options.prefer)) {
        const [was, mine, theirs] = [b.get(key), l.get(key), r.get(key)];
        let value: unknown;
        if (was === undefined || (mine !== undefined && theirs !== undefined))
          value = merge3(was, mine, theirs, options, [...path, key]);
        else {
          // Removed on one side: gone, unless the other side edited it.
          const kept = mine ?? theirs;
          if (kept === undefined || deepEqual(was, kept)) continue;
          options.conflicts.push([...path, key]);
          value = kept;
        }
        if (value !== undefined) out.push(value);
      }
      return out;
    }
  }
  options.conflicts.push(path);
  return options.prefer === 'local' ? local : remote;
}
