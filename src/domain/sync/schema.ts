/** Merging fields and views, and putting right what no longer fits together afterwards. */
import { deepEqual } from '@/lib/equal';
import { fieldType } from '../fields/registry';
import { optionByName } from '../fields/types/select';
import type { DocModel, EntityMap } from '../model';
import type { Collection, Field, Id, RecordEntity, SelectOption, View } from '../schema/types';
import { collectionFields, mapFilterIds, repairView } from '../views/repair';
import { keeping, type ConflictLog } from './conflicts';
import { merge3, type MergeOptions } from './merge3';

export interface Sides {
  base: DocModel | null;
  local: DocModel;
  remote: DocModel;
}

const isSelect = (f: Field) => f.type === 'singleSelect' || f.type === 'multiSelect';

/** `field` with another version's type and settings. */
function withTypeOf(field: Field, other: Field): Field {
  const next: Record<string, unknown> = { ...field, type: other.type };
  if ('config' in other) next.config = other.config;
  else Reflect.deleteProperty(next, 'config');
  return next as Field;
}

/**
 * Merges a field edited on both sides. A type goes together with its settings: a device that
 * changed the type wins over one that only changed settings, and select types share options.
 */
export function mergeField(
  base: Field | undefined,
  local: Field,
  remote: Field,
  options: MergeOptions,
): Field {
  if (local.type === remote.type || (isSelect(local) && isSelect(remote)))
    return merge3(base, local, remote, options) as Field;
  const winner =
    local.type === base?.type
      ? remote
      : remote.type === base?.type || options.prefer === 'local'
        ? local
        : remote;
  const loser = winner === local ? remote : local;
  if (loser.type !== base?.type) options.conflicts.push(['type']);
  return merge3(
    base && withTypeOf(base, winner),
    withTypeOf(local, winner),
    withTypeOf(remote, winner),
    options,
  ) as Field;
}

function withInverse(field: Field, inverseFieldId: Id | undefined): Field {
  if (field.type !== 'link') return field;
  const config = { ...field.config, inverseFieldId };
  if (inverseFieldId === undefined) Reflect.deleteProperty(config, 'inverseFieldId');
  return { ...field, config };
}

/**
 * Makes merged fields fit together again (in place): every collection has a title field, link
 * fields have a target and pair up one to one, and options have different names. Returns the ids
 * of options that were folded into another of the same name.
 */
export function reconcileFields(
  fields: EntityMap<Field>,
  collections: EntityMap<Collection>,
  sides: Sides,
  log: ConflictLog,
): Map<Id, Id> {
  const label = (f: Field) => `${collections[f.collectionId]?.name ?? 'collection'} › ${f.name}`;

  for (const c of Object.values(collections)) {
    const id = c.primaryFieldId;
    const usable = (f: Field | undefined) =>
      f?.collectionId === c.id && fieldType(f).canBePrimary ? f : undefined;
    const field = fields[id];
    if (usable(field)) continue;
    // Its type changed, or it was deleted, on the device that didn't use it as the title.
    const local = usable(sides.local.fields[id]);
    const title = local ?? usable(sides.remote.fields[id]) ?? usable(sides.base?.fields[id]);
    if (title) {
      fields[id] = field ? withTypeOf(field, title) : title;
      log.add({
        collection: 'fields',
        id,
        label: label(title),
        resolution: keeping(local ? 'local' : 'remote'),
      });
    } else {
      const other = collectionFields(fields, c.id).find(usable);
      if (other) collections[c.id] = { ...c, primaryFieldId: other.id };
    }
  }

  for (const f of Object.values(fields)) {
    const target = f.type === 'link' ? f.config.targetCollectionId : f.collectionId;
    if (!collections[f.collectionId] || !collections[target]) Reflect.deleteProperty(fields, f.id);
  }
  pairFields(fields, sides, (f, side) => {
    log.add({ collection: 'fields', id: f.id, label: label(f), resolution: keeping(side) });
  });

  const folded = new Map<Id, Id>();
  for (const f of Object.values(fields)) {
    if (f.type !== 'singleSelect' && f.type !== 'multiSelect') continue;
    const options: SelectOption[] = [];
    for (const o of f.config.options) {
      const same = optionByName(options, o.name);
      if (same) folded.set(o.id, same.id);
      else options.push(o.order === options.length ? o : { ...o, order: options.length });
    }
    if (!deepEqual(options, f.config.options))
      fields[f.id] = { ...f, config: { ...f.config, options } };
  }
  return folded;
}

/** Pairs link fields one to one, dropping a second backlink added for the same field. */
function pairFields(
  fields: EntityMap<Field>,
  { local }: Sides,
  dropped: (field: Field, kept: 'local' | 'remote') => void,
): void {
  /** A field whose pair is gone becomes one-way. */
  const unpair = () => {
    for (const f of Object.values(fields)) {
      const pairId = f.type === 'link' ? f.config.inverseFieldId : undefined;
      if (pairId !== undefined && fields[pairId]?.type !== 'link')
        fields[f.id] = withInverse(f, undefined);
    }
  };
  unpair();
  for (const id of Object.keys(fields)) {
    const f = fields[id];
    const pair = f?.type === 'link' ? fields[f.config.inverseFieldId ?? ''] : undefined;
    if (!f || pair?.type !== 'link' || pair.config.inverseFieldId === id) continue;
    if (pair.config.inverseFieldId === undefined) fields[pair.id] = withInverse(pair, id);
    else {
      Reflect.deleteProperty(fields, id);
      dropped(f, local.fields[id] ? 'remote' : 'local');
    }
  }
  unpair();
}

/** The view properties replaced as a whole when both sides changed them. */
export const atomicInView = (path: readonly string[]) =>
  path.length === 1 && (path[0] === 'filter' || path[0] === 'sorts');

/** Makes merged views fit the merged fields (in place), with at least one view per collection. */
export function reconcileViews(
  doc: Pick<DocModel, 'collections' | 'fields' | 'views'>,
  records: EntityMap<RecordEntity>,
  sides: Sides,
  folded: ReadonlyMap<Id, Id>,
  log: ConflictLog,
): void {
  const { collections, fields, views } = doc;
  for (const v of Object.values(views))
    if (!collections[v.collectionId]) Reflect.deleteProperty(views, v.id);

  const shown = new Set(Object.values(views).map((v) => v.collectionId));
  for (const c of Object.values(collections)) {
    if (shown.has(c.id)) continue;
    // Each device deleted the views the other one kept.
    const first = (d: DocModel) =>
      Object.values(d.views)
        .filter((v) => v.collectionId === c.id)
        .sort((a, b) => a.order - b.order)[0];
    const local = first(sides.local);
    const view = local ?? first(sides.remote);
    if (!view) continue;
    views[view.id] = view;
    log.add({
      collection: 'views',
      id: view.id,
      label: `${c.name} › ${view.name}`,
      resolution: keeping(local ? 'local' : 'remote'),
    });
  }

  const options = new Set(
    Object.values(fields).flatMap((f) =>
      f.type === 'singleSelect' || f.type === 'multiSelect'
        ? f.config.options.map((o) => o.id)
        : [],
    ),
  );
  for (const v of Object.values(views)) {
    let view: View = v;
    if (view.filter) {
      const filter = mapFilterIds(view.filter, (id) =>
        records[id] || options.has(id) ? id : folded.get(id),
      );
      if (filter !== view.filter) {
        view = { ...view };
        if (filter) view.filter = filter;
        else Reflect.deleteProperty(view, 'filter');
      }
    }
    const listed = new Set(view.fields.map((f) => f.fieldId));
    const missing = collectionFields(fields, view.collectionId).filter((f) => !listed.has(f.id));
    if (missing.length) {
      const before = [sides.local, sides.remote].flatMap((d) => d.views[v.id]?.fields ?? []);
      const added = missing.map(
        (f) => before.find((e) => e.fieldId === f.id) ?? { fieldId: f.id, hidden: true as const },
      );
      view = { ...view, fields: [...view.fields, ...added] };
    }
    const repaired = repairView(view, fields);
    if (repaired !== v) views[v.id] = repaired;
  }
}
