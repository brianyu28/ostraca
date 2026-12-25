/**
 * Entity-level merge of two versions of a document that diverged (edited on two devices).
 *
 * With a common base (the version both started from), each entity is compared on both
 * sides:
 *   - changed on one side only → that side's version (including deletions)
 *   - changed on both → merged property by property (a record's values field by field, a
 *     select's options by id): edits to different fields both survive. Only a property changed
 *     differently on both sides is a conflict; the more recent edit (updatedAt) wins it and
 *     it's reported for review.
 *   - edited on one side, deleted on the other → the edit wins (see `revive.ts`)
 * Without a base (first sync between devices), records present on one side are kept,
 * unless the other side's tombstone shows a deletion newer than the record's last edit.
 *
 * The schema merges first, then records and links are read through the merged fields: values
 * convert when the other device changed a field's type, and links move to the side their pair
 * now stores them on.
 */
import { deepEqual } from '@/lib/equal';
import {
  iterateLinks,
  iterateRecords,
  putLink,
  putRecord,
  type DocModel,
  type EntityMap,
} from '../model';
import type { Field, FileSettings, Id } from '../schema/types';
import { SETTINGS } from '../settings/registry';
import { ConflictLog, keeping, type MergeConflict } from './conflicts';
import {
  contentOf,
  mergeLinks,
  reconcileRecords,
  recordConflict,
  reviveContent,
  type ContentContext,
} from './content';
import { merge3, type MergeOptions } from './merge3';
import { reviveSchema } from './revive';
import { atomicInView, mergeField, reconcileFields, reconcileViews, type Sides } from './schema';

export type { MergeConflict } from './conflicts';

export interface MergeResult {
  merged: DocModel;
  conflicts: MergeConflict[];
  /** Records taken from the other device's version. */
  fromRemote: number;
}

type Stamped = { id: Id; updatedAt: string };

interface MapOptions<T> {
  /** Describes an entity in a reported conflict. */
  conflict: (item: T) => Omit<MergeConflict, 'resolution'>;
  /** Merges an entity edited on both sides (default: `merge3`). */
  combine?: (base: T | undefined, local: T, remote: T, options: MergeOptions) => T;
  atomic?: MergeOptions['atomic'];
  /** Describes the properties in conflict. */
  details?: (paths: readonly string[][]) => string[];
  /** Keep an edited entity the other side deleted (otherwise `revive.ts` has put it back). */
  keepEdited?: boolean;
}

class Merger {
  readonly log = new ConflictLog();
  fromRemote = 0;
  private readonly hasBase: boolean;
  /** When each side deleted what it deleted (for merging without a base). */
  private readonly deleted: Record<'local' | 'remote', ReadonlyMap<string, string>>;

  constructor({ base, local, remote }: Sides) {
    const deletions = (doc: DocModel) => new Map(doc.tombstones.map((t) => [t.id, t.deletedAt]));
    this.hasBase = base !== null;
    this.deleted = { local: deletions(local), remote: deletions(remote) };
  }

  map<T extends Stamped>(
    base: EntityMap<T> | undefined,
    local: EntityMap<T>,
    remote: EntityMap<T>,
    options: MapOptions<T>,
  ): EntityMap<T> {
    const out: EntityMap<T> = {};
    for (const id of new Set([...Object.keys(local), ...Object.keys(remote)])) {
      const l = local[id];
      const pick = this.pick(base?.[id], l, remote[id], options);
      if (pick) {
        out[id] = pick;
        if (pick !== l && !deepEqual(pick, l)) this.fromRemote++;
      } else if (l) this.fromRemote++; // a remote deletion applied here
    }
    return out;
  }

  private pick<T extends Stamped>(
    b: T | undefined,
    l: T | undefined,
    r: T | undefined,
    { conflict, combine, atomic, details, keepEdited }: MapOptions<T>,
  ): T | undefined {
    const kept = l ?? r;
    if (!kept) return undefined;
    if (!(l && r)) {
      if (!this.hasBase) {
        // Deleted on the other side after this side's last edit → deleted.
        const deleted = this.deleted[l ? 'remote' : 'local'].get(kept.id);
        return deleted && deleted > kept.updatedAt ? undefined : kept;
      }
      if (!b) return kept;
      if (!keepEdited || deepEqual(b, kept)) return undefined;
      this.log.add({ ...conflict(kept), resolution: 'kept-edit-over-delete' });
      return kept;
    }
    if (deepEqual(l, r)) return l;
    const newer = r.updatedAt > l.updatedAt ? 'remote' : 'local';
    if (!this.hasBase) {
      this.log.add({ ...conflict(l), resolution: keeping(newer) });
      return newer === 'remote' ? r : l;
    }
    if (deepEqual(b, l)) return r;
    if (deepEqual(b, r)) return l;
    const paths: string[][] = [];
    const how: MergeOptions = { prefer: newer, conflicts: paths, ...(atomic ? { atomic } : {}) };
    const merged = combine ? combine(b, l, r, how) : (merge3(b, l, r, how) as T);
    const real = paths.filter((p) => p[0] !== 'updatedAt');
    if (real.length)
      this.log.add({
        ...conflict(l),
        resolution: keeping(newer),
        ...(details ? { details: [...new Set(details(real))] } : {}),
      });
    return { ...merged, updatedAt: newer === 'remote' ? r.updatedAt : l.updatedAt };
  }
}

/** When a version was last edited or saved. */
function lastChange(doc: DocModel): string {
  let last = doc.meta.savedAt ?? doc.meta.createdAt;
  const see = (at: string) => {
    if (at > last) last = at;
  };
  for (const map of [doc.collections, doc.fields, doc.views])
    for (const e of Object.values<Stamped>(map)) see(e.updatedAt);
  for (const r of iterateRecords(doc)) see(r.updatedAt);
  for (const [, link] of iterateLinks(doc)) see(link[3]);
  for (const t of doc.tombstones) see(t.deletedAt);
  return last;
}

/**
 * Settings merge one by one. They have no timestamps, so one changed on both sides takes the
 * version that was edited last.
 */
function mergeSettings({ base, local, remote }: Sides, log: ConflictLog): FileSettings {
  const paths: string[][] = [];
  const merge = (prefer: 'local' | 'remote') =>
    merge3(base?.settings, local.settings, remote.settings, {
      prefer,
      conflicts: paths,
    }) as FileSettings;
  const settings = merge('local');
  if (paths.length === 0) return settings;
  const newer = lastChange(remote) > lastChange(local) ? 'remote' : 'local';
  for (const [key = ''] of paths)
    log.add({
      collection: 'settings',
      id: key,
      label: `Settings › ${SETTINGS.find((s) => s.key === key)?.label ?? key}`,
      resolution: keeping(newer),
    });
  return newer === 'local' ? settings : merge('remote');
}

/** Both sides' tombstones, without those of things the merge kept. */
function mergeTombstones(merged: DocModel, { local, remote }: Sides): DocModel['tombstones'] {
  const latest = new Map<string, DocModel['tombstones'][number]>();
  for (const t of [...remote.tombstones, ...local.tombstones])
    if (t.deletedAt > (latest.get(t.id)?.deletedAt ?? '')) latest.set(t.id, t);
  for (const map of [merged.collections, merged.fields, merged.views])
    for (const id of Object.keys(map)) latest.delete(id);
  for (const r of iterateRecords(merged)) latest.delete(r.id);
  for (const [key] of iterateLinks(merged)) latest.delete(key);
  return [...latest.values()];
}

/** `now` is what relative dates in converted text are read against. */
export function mergeDocuments(
  base: DocModel | null,
  local: DocModel,
  remote: DocModel,
  now = new Date().toISOString(),
): MergeResult {
  const sides: Sides = { base, local, remote };
  const merger = new Merger(sides);
  const { log } = merger;

  const inLocal = base && reviveSchema(base, remote, local, log);
  const inRemote = base && reviveSchema(base, local, remote, log);
  const l = inLocal?.doc ?? local;
  const r = inRemote?.doc ?? remote;
  const collections = merger.map(base?.collections, l.collections, r.collections, {
    conflict: (c) => ({ collection: 'collections', id: c.id, label: c.name }),
  });
  const nameOf = (id: Id) => collections[id]?.name ?? 'collection';
  const fields = merger.map<Field>(base?.fields, l.fields, r.fields, {
    conflict: (f) => ({
      collection: 'fields',
      id: f.id,
      label: `${nameOf(f.collectionId)} › ${f.name}`,
    }),
    combine: mergeField,
  });
  const folded = reconcileFields(fields, collections, sides, log);
  const views = merger.map(base?.views, l.views, r.views, {
    conflict: (v) => ({
      collection: 'views',
      id: v.id,
      label: `${nameOf(v.collectionId)} › ${v.name}`,
    }),
    atomic: atomicInView,
    keepEdited: true,
  });

  const settings = mergeSettings(sides, log);
  const ctx: ContentContext = { sides, merged: { collections, fields, settings }, folded, now };
  const before = base ? contentOf(base, ctx) : undefined;
  const mine = contentOf(local, ctx);
  const theirs = contentOf(remote, ctx);
  if (before && inLocal && inRemote) {
    // Both compare against the versions as they were, so neither sees the other's revivals.
    const original = { ...theirs, records: { ...theirs.records } };
    reviveContent(before, mine, theirs, inRemote.revived, ctx, log);
    reviveContent(before, original, mine, inLocal.revived, ctx, log);
  }
  const records = merger.map(before?.records, mine.records, theirs.records, {
    conflict: (record) => recordConflict(ctx, record),
    atomic: (path) => path[0] === 'values' && path.length === 2,
    details: (paths) =>
      paths.map(([key, id = '']) =>
        key === 'values' ? (fields[id]?.name ?? 'a field') : (key ?? ''),
      ),
  });
  reconcileRecords(records, before, mine, theirs, ctx, log);
  reconcileViews({ collections, fields, views }, records, sides, folded, log);
  const links = mergeLinks(before, mine, theirs, ctx, log, records);
  for (const key of links.keys()) if (!mine.links[key]) merger.fromRemote++;
  for (const key of Object.keys(mine.links)) if (!links.has(key)) merger.fromRemote++;

  const merged: DocModel = {
    meta: { ...local.meta, revision: Math.max(local.meta.revision, remote.meta.revision) },
    settings,
    collections,
    fields,
    views,
    records: {},
    links: {},
    tombstones: [],
  };
  for (const record of Object.values(records)) putRecord(merged, record);
  for (const link of links.values()) putLink(merged, link);
  merged.tombstones = mergeTombstones(merged, sides);
  return { merged, conflicts: log.all, fromRemote: merger.fromRemote };
}
