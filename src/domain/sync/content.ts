/** Merging records and links, read through the fields as they are after the merge. */
import { deepEqual } from '@/lib/equal';
import { DocIndex } from '../aggregates/docIndex';
import { convertValue, sourceValue } from '../fields/convert';
import { fieldType, keepValid } from '../fields/registry';
import { compareLinkOrder, isSymmetric, parseLinkKey, storedLink } from '../links';
import { iterateLinks, iterateRecords, linkKey, type DocModel, type EntityMap } from '../model';
import type { Field, Id, Link, RecordEntity, Value } from '../schema/types';
import { timestampDate } from '../views/dates';
import { keeping, type ConflictLog, type MergeConflict } from './conflicts';
import type { Revived } from './revive';
import type { Sides } from './schema';

/** One version's records and links, with values and link keys as the merged fields need them. */
export interface Content {
  records: EntityMap<RecordEntity>;
  links: Record<string, Link>;
  /** When each deleted record or link was deleted. */
  deleted: Map<string, string>;
  /** Values that didn't survive a type change made on the other device (or only partly). */
  lost: { recordId: Id; fieldId: Id }[];
}

export interface ContentContext {
  sides: Sides;
  /** The merged document's fields and settings. */
  merged: Pick<DocModel, 'fields' | 'settings' | 'collections'>;
  /** Select options folded into another of the same name. */
  folded: ReadonlyMap<Id, Id>;
  now: string;
}

/** A link as stored under the merged fields (undefined when its field is gone). */
function linkIn({ sides, merged }: ContentContext, stored: readonly [Id, Id, Id]) {
  const [fieldId, from, to] = stored;
  const own = merged.fields[fieldId];
  if (own?.type === 'link') return storedLink(own, from, to);
  for (const doc of [sides.base, sides.local, sides.remote]) {
    const field = doc?.fields[fieldId];
    const pairId = field?.type === 'link' ? field.config.inverseFieldId : undefined;
    const pair = pairId === undefined ? undefined : merged.fields[pairId];
    if (pair?.type === 'link') return storedLink(pair, to, from);
  }
  return undefined;
}

export function contentOf(doc: DocModel, ctx: ContentContext): Content {
  const { merged, folded, now } = ctx;
  const content: Content = { records: {}, links: {}, deleted: new Map(), lost: [] };
  const retyped = Object.values(doc.fields).filter((f) => {
    const type = merged.fields[f.id]?.type;
    return type !== undefined && type !== f.type;
  });
  const links = retyped.some((f) => f.type === 'link') ? DocIndex.build(doc) : undefined;
  const convert = { settings: merged.settings, newId: () => '', now, ...(links ? { links } : {}) };
  const parse = { locale: merged.settings.locale, today: timestampDate(now) };

  for (const r of iterateRecords(doc)) {
    let { values } = r;
    const set = (id: Id, value: Value | undefined) => {
      if (values === r.values) values = { ...values };
      if (value === undefined) Reflect.deleteProperty(values, id);
      else values[id] = value;
    };
    if (folded.size)
      for (const [id, value] of Object.entries(values)) {
        const type = doc.fields[id]?.type;
        if (type === 'singleSelect' && folded.has(value as Id)) set(id, folded.get(value as Id));
        else if (type === 'multiSelect' && (value as Id[]).some((o) => folded.has(o)))
          set(id, [...new Set((value as Id[]).map((o) => folded.get(o) ?? o))]);
      }
    for (const from of retyped) {
      const to = merged.fields[from.id];
      if (from.collectionId !== r.collectionId || !to) continue;
      const source = sourceValue(doc, from, r, convert);
      const { value, partial } = source ? convertValue(source, to, parse) : { value: undefined };
      if (source && fieldType(from).stored && (value === undefined || partial))
        content.lost.push({ recordId: r.id, fieldId: from.id });
      set(from.id, value);
    }
    content.records[r.id] = values === r.values ? r : { ...r, values };
  }

  for (const [, link] of iterateLinks(doc)) {
    const stored = linkIn(ctx, [link[0], link[1], link[2]]);
    if (!stored) continue;
    const key = linkKey(stored);
    const [first] = [link[3], content.links[key]?.[3] ?? link[3]].sort();
    content.links[key] = [...stored, first ?? link[3]];
  }
  for (const { id, deletedAt } of doc.tombstones) {
    const stored = id.includes('|') ? linkIn(ctx, parseLinkKey(id)) : undefined;
    const key = stored ? linkKey(stored) : id;
    if (deletedAt > (content.deleted.get(key) ?? '')) content.deleted.set(key, deletedAt);
  }
  return content;
}

/** Puts back into `deleted` (in place) what `reviveSchema` and edits to records call for. */
export function reviveContent(
  base: Content,
  kept: Content,
  deleted: Content,
  { collections, fields, linkFields }: Revived,
  ctx: ContentContext,
  log: ConflictLog,
): void {
  const revived = new Set<Id>();
  const valueFields = [...fields].filter((id) => {
    const field = ctx.merged.fields[id];
    return field && !collections.has(field.collectionId) && fieldType(field).stored;
  });
  for (const r of Object.values(base.records)) {
    if (!ctx.merged.collections[r.collectionId]) continue;
    const there = deleted.records[r.id];
    if (there) {
      const values = { ...there.values };
      for (const id of valueFields) {
        const value = r.values[id];
        if (value !== undefined) values[id] ??= value;
      }
      if (Object.keys(values).length > Object.keys(there.values).length)
        deleted.records[r.id] = { ...there, values };
      continue;
    }
    const now = kept.records[r.id];
    const edited = now !== undefined && now.updatedAt !== r.updatedAt;
    if (!edited && !collections.has(r.collectionId)) continue;
    deleted.records[r.id] = r;
    revived.add(r.id);
    if (edited && !collections.has(r.collectionId))
      log.add({ ...recordConflict(ctx, now), resolution: 'kept-edit-over-delete' });
  }
  if (revived.size || linkFields.size)
    for (const [key, link] of Object.entries(base.links))
      if (linkFields.has(link[0]) || revived.has(link[1]) || revived.has(link[2]))
        deleted.links[key] ??= link;
}

/** Links never change, only appear and disappear, so they merge as a set. */
export function mergeLinks(
  base: Content | undefined,
  local: Content,
  remote: Content,
  ctx: ContentContext,
  log: ConflictLog,
  records: EntityMap<RecordEntity>,
): Map<string, Link> {
  const { fields } = ctx.merged;
  const out = new Map<string, Link>();
  const report = (record: RecordEntity | undefined, field: Field | undefined, dropped: string) => {
    if (!record || !field) return;
    log.add({
      ...recordConflict(ctx, record),
      resolution: keeping(local.links[dropped] ? 'remote' : 'local'),
      details: [field.name],
    });
  };
  /** The field as seen from a link's other end (none when one-way). */
  const inverseOf = (field: Field & { type: 'link' }) => {
    const inverse = fields[field.config.inverseFieldId ?? ''];
    return inverse?.type === 'link' ? inverse : undefined;
  };

  for (const key of new Set([...Object.keys(local.links), ...Object.keys(remote.links)])) {
    const l = local.links[key];
    const r = remote.links[key];
    const link = l ?? r;
    if (!link) continue;
    if (!(l && r)) {
      const deletedAt = (l ? remote : local).deleted.get(key);
      if (base ? base.links[key] : deletedAt && deletedAt > link[3]) continue;
    }
    const field = fields[link[0]];
    if (field?.type !== 'link') continue;
    const from = records[link[1]];
    const to = records[link[2]];
    if (from && to) out.set(key, link);
    // Linked on one device to a record the other deleted.
    else if (base && !base.links[key]) report(from ?? to, from ? field : inverseOf(field), key);
  }

  // A field that links to one record keeps the newest link.
  const taken = new Set<string>();
  const single = [...out].flatMap(([key, link]) => {
    const field = fields[link[0]];
    if (field?.type !== 'link') return [];
    const inverse = isSymmetric(field) ? field : inverseOf(field);
    const ends: { field: Field; recordId: Id }[] = [];
    if (!field.config.multiple) ends.push({ field, recordId: link[1] });
    if (inverse && !inverse.config.multiple) ends.push({ field: inverse, recordId: link[2] });
    return ends.length ? [{ key, link, ends }] : [];
  });
  single.sort((a, b) => compareLinkOrder(b.link[3], b.key, a.link[3], a.key));
  for (const { key, ends } of single) {
    const slots = ends.map((e) => ({ ...e, slot: `${e.field.id}|${e.recordId}` }));
    const full = slots.find((e) => taken.has(e.slot));
    if (full) {
      out.delete(key);
      report(records[full.recordId], full.field, key);
    } else for (const { slot } of slots) taken.add(slot);
  }
  return out;
}

/**
 * Removes values the merged fields can't hold (the field or option was deleted on the other
 * device), reporting those edited since the base.
 */
export function reconcileRecords(
  records: EntityMap<RecordEntity>,
  base: Content | undefined,
  local: Content,
  remote: Content,
  ctx: ContentContext,
  log: ConflictLog,
): void {
  const { fields, collections } = ctx.merged;
  const { sides } = ctx;
  const nameOf = (id: Id) =>
    (fields[id] ?? sides.local.fields[id] ?? sides.remote.fields[id])?.name;
  const report = (r: RecordEntity, fieldId: Id, side: 'local' | 'remote') => {
    log.add({
      ...recordConflict(ctx, r),
      resolution: keeping(side),
      details: [nameOf(fieldId) ?? 'a field'],
    });
  };
  for (const r of Object.values(records)) {
    if (!collections[r.collectionId]) {
      Reflect.deleteProperty(records, r.id);
      continue;
    }
    let values: RecordEntity['values'] | null = null;
    for (const [id, value] of Object.entries(r.values)) {
      const field = fields[id];
      const known = field?.collectionId === r.collectionId;
      if (known && fieldType(field).isValid(value, field)) continue;
      values ??= { ...r.values };
      const kept = known ? keepValid(value, field) : undefined;
      if (kept === undefined) Reflect.deleteProperty(values, id);
      else values[id] = kept;
      if (base && !deepEqual(base.records[r.id]?.values[id], value))
        report(r, id, deepEqual(local.records[r.id]?.values[id], value) ? 'remote' : 'local');
    }
    if (values) records[r.id] = { ...r, values };
  }
  if (!base) return;
  const before = originals(sides.base);
  for (const [side, content] of [
    ['local', local],
    ['remote', remote],
  ] as const) {
    if (!content.lost.length) continue;
    const mine = originals(sides[side]);
    for (const { recordId, fieldId } of content.lost) {
      const r = records[recordId];
      const value = mine.get(recordId)?.values[fieldId];
      if (r && !deepEqual(before.get(recordId)?.values[fieldId], value))
        report(r, fieldId, side === 'local' ? 'remote' : 'local');
    }
  }
}

const originals = (doc: DocModel | null) =>
  new Map(doc ? [...iterateRecords(doc)].map((r) => [r.id, r]) : []);

/** "Restaurants › Cafe Luna" (the record's title, when it is text). */
export function recordConflict(
  { merged }: Pick<ContentContext, 'merged'>,
  r: RecordEntity,
): Omit<MergeConflict, 'resolution'> {
  const collection = merged.collections[r.collectionId];
  const title = collection ? r.values[collection.primaryFieldId] : undefined;
  const name = typeof title === 'string' && title.trim() ? title : 'record';
  return {
    collection: 'records',
    id: r.id,
    label: `${collection?.name ?? 'collection'} › ${name}`,
    collectionId: r.collectionId,
  };
}
