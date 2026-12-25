/**
 * An edit beats a deletion: before two versions merge, what one device deleted and the other
 * edited is put back as it was in the base, and the edit then applies on top. Deleting a
 * collection, field or record also deletes what belongs to it (values, views, links, paired
 * fields), so all of that comes back too.
 */
import { deepEqual } from '@/lib/equal';
import {
  getRecord,
  hasLink,
  iterateLinks,
  iterateRecords,
  type DocModel,
  type EntityMap,
} from '../model';
import type { Field, Id, View } from '../schema/types';
import type { ConflictLog } from './conflicts';

/** What `reviveSchema` put back, whose records, values and links come back with it. */
export interface Revived {
  collections: Set<Id>;
  fields: Set<Id>;
  /** The revived link fields whose links had all been deleted. */
  linkFields: Set<Id>;
}

function changedIn<T extends { id: Id }>(base: EntityMap<T>, now: EntityMap<T>): T[] {
  return Object.values(now).filter((x) => !deepEqual(base[x.id], x));
}

/** The collections among `gone` in which `kept` added or edited anything. */
function editedCollections(base: DocModel, kept: DocModel, gone: ReadonlySet<Id>): Set<Id> {
  const edited = new Set<Id>();
  const add = (id: Id) => {
    if (gone.has(id)) edited.add(id);
  };
  const addField = (f: Field | undefined) => {
    if (!f) return;
    add(f.collectionId);
    if (f.type === 'link') add(f.config.targetCollectionId);
  };
  for (const c of changedIn(base.collections, kept.collections)) add(c.id);
  for (const f of changedIn(base.fields, kept.fields)) addField(f);
  for (const v of changedIn<View>(base.views, kept.views)) add(v.collectionId);
  for (const id of gone)
    for (const r of iterateRecords(kept, id))
      if (getRecord(base, id, r.id)?.updatedAt !== r.updatedAt) {
        add(id);
        break;
      }
  for (const [key, [fieldId]] of iterateLinks(kept))
    if (!hasLink(base, key)) addField(kept.fields[fieldId]);
  return edited;
}

/** `deleted` with the collections, fields and views back that `kept` edited. */
export function reviveSchema(
  base: DocModel,
  kept: DocModel,
  deleted: DocModel,
  log: ConflictLog,
): { doc: DocModel; revived: Revived } {
  const doc: DocModel = {
    ...deleted,
    collections: { ...deleted.collections },
    fields: { ...deleted.fields },
    views: { ...deleted.views },
  };
  const gone = new Set(
    Object.keys(base.collections).filter((id) => kept.collections[id] && !deleted.collections[id]),
  );
  const collections = gone.size ? editedCollections(base, kept, gone) : gone;
  for (const c of Object.values(base.collections)) {
    if (!collections.has(c.id)) continue;
    doc.collections[c.id] = c;
    log.add({
      collection: 'collections',
      id: c.id,
      label: c.name,
      resolution: 'kept-edit-over-delete',
    });
  }
  for (const v of Object.values(base.views))
    if (collections.has(v.collectionId)) doc.views[v.id] = v;

  const titles = new Set(
    Object.values(kept.collections)
      .filter((c) => c.primaryFieldId !== base.collections[c.id]?.primaryFieldId)
      .map((c) => c.primaryFieldId),
  );
  const fields = new Set<Id>();
  for (const f of Object.values(base.fields)) {
    const now = kept.fields[f.id];
    const owner = doc.collections[f.collectionId];
    if (doc.fields[f.id] || !owner) continue;
    const target = f.type === 'link' ? f.config.targetCollectionId : f.collectionId;
    if (!doc.collections[target]) continue;
    if (!collections.has(owner.id) && !collections.has(target)) {
      if (!now || (deepEqual(f, now) && !titles.has(f.id))) continue;
      log.add({
        collection: 'fields',
        id: f.id,
        label: `${owner.name} › ${now.name}`,
        resolution: 'kept-edit-over-delete',
      });
    }
    fields.add(f.id);
  }

  const linkFields = new Set<Id>();
  for (const id of [...fields]) {
    const f = base.fields[id];
    if (!f) continue;
    doc.fields[id] = f;
    if (f.type !== 'link') continue;
    const pairId = f.config.inverseFieldId ?? id;
    const pair = deleted.fields[pairId];
    if (pair?.type === 'link') {
      // Only this side of the pair was deleted; the links stayed under the other.
      doc.fields[pairId] = { ...pair, config: { ...pair.config, inverseFieldId: id } };
      continue;
    }
    linkFields.add(id).add(pairId);
    const basePair = base.fields[pairId];
    if (!pair && basePair) {
      doc.fields[pairId] = basePair;
      fields.add(pairId);
    }
  }
  return { doc, revived: { collections, fields, linkFields } };
}
