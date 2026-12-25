import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { newId } from '@/lib/id';
import { commands, type CommandName, type CommandPayload, type CommandResult } from '../commands';
import { generateDemoDocument } from '../demo/generate';
import {
  countLinks,
  getRecord,
  hasLink,
  iterateLinks,
  iterateRecords,
  linkKey,
  putLink,
  putRecord,
  removeLink,
  removeRecord,
  type DocModel,
} from '../model';
import { linkedIdsInDoc, type LinkField } from '../links';
import { createEmptyDocument } from '../schema/defaults';
import type { FieldType, Link, RecordEntity } from '../schema/types';
import { serializeModel } from '@/persistence/codec/serialize';
import { parseDocument } from '../schema/document';
import { mergeDocuments } from './merge';

const clone = (d: DocModel): DocModel => structuredClone(d);
const base = generateDemoDocument({ endDate: '2026-03-31', records: 6, appVersion: 't', seed: 4 });
const people = Object.values(base.collections).find((c) => c.name === 'People')!;
const books = Object.values(base.collections).find((c) => c.name === 'Books')!;
const [p1, p2, p3] = [...iterateRecords(base, people.id)];
const nameField = people.primaryFieldId;
const friends = Object.values(base.fields).find(
  (f) => f.collectionId === people.id && f.name === 'Friends',
)!;
/** A friendship link between two people, stored the symmetric way (smaller id first). */
const friendship = (a: string, b: string, at: string): Link =>
  a < b ? [friends.id, a, b, at] : [friends.id, b, a, at];
const keysOf = (doc: DocModel, link: Link) => (hasLink(doc, linkKey(link)) ? [linkKey(link)] : []);

function edit(doc: DocModel, r: RecordEntity, values: object, at: string) {
  const current = getRecord(doc, r.collectionId, r.id)!;
  putRecord(doc, { ...current, values: { ...current.values, ...values }, updatedAt: at });
}

function addLink(doc: DocModel, link: Link) {
  putLink(doc, link);
}

describe('mergeDocuments (with a base)', () => {
  it('combines independent edits from both devices', () => {
    const local = clone(base);
    const remote = clone(base);
    edit(local, p1!, { [nameField]: 'Local name' }, '2026-04-01T10:00:00.000Z');
    edit(remote, p2!, { [nameField]: 'Remote name' }, '2026-04-01T11:00:00.000Z');
    remote.collections[books.id] = {
      ...books,
      name: 'Reading',
      updatedAt: '2026-04-01T11:00:00.000Z',
    };

    const { merged, conflicts } = mergeDocuments(base, local, remote);
    expect(conflicts).toEqual([]);
    expect(getRecord(merged, people.id, p1!.id)?.values[nameField]).toBe('Local name');
    expect(getRecord(merged, people.id, p2!.id)?.values[nameField]).toBe('Remote name');
    expect(merged.collections[books.id]?.name).toBe('Reading');
  });

  it('applies deletions from either side', () => {
    const local = clone(base);
    const remote = clone(base);
    removeRecord(remote, people.id, p3!.id);
    const { merged } = mergeDocuments(base, local, remote);
    expect(getRecord(merged, people.id, p3!.id)).toBeUndefined();
  });

  it('resolves conflicting edits by the newer edit and reports them', () => {
    const local = clone(base);
    const remote = clone(base);
    edit(local, p1!, { [nameField]: 'Older' }, '2026-04-01T10:00:00.000Z');
    edit(remote, p1!, { [nameField]: 'Newer' }, '2026-04-01T12:00:00.000Z');
    const { merged, conflicts } = mergeDocuments(base, local, remote);
    expect(getRecord(merged, people.id, p1!.id)?.values[nameField]).toBe('Newer');
    expect(conflicts).toEqual([
      expect.objectContaining({ collection: 'records', id: p1!.id, resolution: 'kept-remote' }),
    ]);
  });

  it('keeps an edit over a deletion', () => {
    const local = clone(base);
    const remote = clone(base);
    edit(local, p2!, { [nameField]: 'Still here' }, '2026-04-01T10:00:00.000Z');
    removeRecord(remote, people.id, p2!.id);
    const { merged, conflicts } = mergeDocuments(base, local, remote);
    expect(getRecord(merged, people.id, p2!.id)?.values[nameField]).toBe('Still here');
    expect(conflicts[0]?.resolution).toBe('kept-edit-over-delete');
  });

  it('merges links as a set: additions and removals from both sides', () => {
    const withLink = clone(base);
    const existing = friendship(p1!.id, p2!.id, '2026-03-01T00:00:00.000Z');
    const added = friendship(p2!.id, p3!.id, '2026-04-01T00:00:00.000Z');
    removeLink(withLink, linkKey(added));
    addLink(withLink, existing);
    const local = clone(withLink);
    const remote = clone(withLink);
    addLink(local, added);
    removeLink(remote, linkKey(existing));

    const { merged } = mergeDocuments(withLink, local, remote);
    expect(keysOf(merged, added)).toEqual([linkKey(added)]);
    expect(keysOf(merged, existing)).toEqual([]);
    // Links neither side touched are untouched.
    expect(countLinks(merged)).toBe(countLinks(withLink));
  });

  it('drops values, view columns and links that point at things the other side deleted', () => {
    const local = clone(base);
    const remote = clone(base);
    const relationship = Object.values(base.fields).find(
      (f) => f.collectionId === people.id && f.name === 'Email',
    )!;
    Reflect.deleteProperty(remote.fields, relationship.id);
    edit(local, p1!, { [relationship.id]: 'new@example.com' }, '2026-04-01T10:00:00.000Z');
    const link = friendship(p1!.id, p3!.id, '2026-04-01T00:00:00.000Z');
    addLink(local, link);
    removeRecord(remote, people.id, p3!.id);

    const { merged } = mergeDocuments(base, local, remote);
    expect(merged.fields[relationship.id]).toBeUndefined();
    expect(getRecord(merged, people.id, p1!.id)?.values).not.toHaveProperty(relationship.id);
    for (const view of Object.values(merged.views))
      expect(view.fields.map((f) => f.fieldId)).not.toContain(relationship.id);
    expect([...iterateLinks(merged)].some(([key]) => key.includes(p3!.id))).toBe(false);
  });
});

describe('mergeDocuments (without a base)', () => {
  it('keeps records from both sides unless the other side deleted them later', () => {
    const local = clone(base);
    const remote = clone(base);
    removeRecord(remote, people.id, p1!.id);
    remote.tombstones.push({ id: p1!.id, deletedAt: '2027-01-01T00:00:00.000Z' });
    removeRecord(local, people.id, p2!.id); // no tombstone: just missing locally

    const { merged } = mergeDocuments(null, local, remote);
    expect(getRecord(merged, people.id, p1!.id)).toBeUndefined();
    expect(getRecord(merged, people.id, p2!.id)).toBeDefined();
  });
});

describe('mergeDocuments: per-field merging', () => {
  const email = Object.values(base.fields).find(
    (f) => f.collectionId === people.id && f.type === 'email',
  )!;
  const relationship = Object.values(base.fields).find(
    (f) => f.collectionId === people.id && f.type === 'multiSelect',
  )!;

  it('keeps edits to different fields of the same record from both devices', () => {
    const local = clone(base);
    const remote = clone(base);
    edit(local, p1!, { [nameField]: 'New name' }, '2026-04-01T10:00:00.000Z');
    edit(remote, p1!, { [email.id]: 'new@example.com' }, '2026-04-01T11:00:00.000Z');
    const { merged, conflicts } = mergeDocuments(base, local, remote);
    const r = getRecord(merged, people.id, p1!.id)!;
    expect(r.values[nameField]).toBe('New name');
    expect(r.values[email.id]).toBe('new@example.com');
    expect(r.updatedAt).toBe('2026-04-01T11:00:00.000Z');
    expect(conflicts).toEqual([]);
  });

  it('reports a field edited differently on both, keeping the newer edit', () => {
    const local = clone(base);
    const remote = clone(base);
    edit(
      local,
      p1!,
      { [nameField]: 'Mine', [email.id]: 'a@example.com' },
      '2026-04-01T12:00:00.000Z',
    );
    edit(remote, p1!, { [nameField]: 'Theirs' }, '2026-04-01T11:00:00.000Z');
    const { merged, conflicts } = mergeDocuments(base, local, remote);
    expect(getRecord(merged, people.id, p1!.id)!.values[nameField]).toBe('Mine');
    expect(conflicts).toMatchObject([
      { resolution: 'kept-local', collectionId: people.id, details: ['Name'] },
    ]);
  });

  it('merges select options added, renamed and recolored on different devices', () => {
    const local = clone(base);
    const remote = clone(base);
    if (relationship.type !== 'multiSelect') throw new Error('expected a multi select');
    const [first, second] = relationship.config.options;
    local.fields[relationship.id] = {
      ...relationship,
      config: {
        options: [
          ...relationship.config.options.map((o) =>
            o.id === first!.id ? { ...o, name: 'Kin' } : o,
          ),
          { id: 'opt_localnew', name: 'Club', color: 'teal', order: 99 },
        ],
      },
      updatedAt: '2026-04-01T10:00:00.000Z',
    };
    remote.fields[relationship.id] = {
      ...relationship,
      config: {
        options: [
          ...relationship.config.options.map((o) =>
            o.id === second!.id ? { ...o, color: 'red' as const } : o,
          ),
          { id: 'opt_remotenew', name: 'Team', color: 'blue', order: 99 },
        ],
      },
      updatedAt: '2026-04-01T11:00:00.000Z',
    };
    const { merged, conflicts } = mergeDocuments(base, local, remote);
    const field = merged.fields[relationship.id];
    if (field?.type !== 'multiSelect') throw new Error('expected a multi select');
    const options = field.config.options;
    expect(options.find((o) => o.id === first!.id)?.name).toBe('Kin');
    expect(options.find((o) => o.id === second!.id)?.color).toBe('red');
    expect(options.map((o) => o.id)).toEqual(
      expect.arrayContaining(['opt_localnew', 'opt_remotenew']),
    );
    expect(options.map((o) => o.order)).toEqual(options.map((_, i) => i));
    expect(conflicts).toEqual([]);
    const parsed = parseDocument(serializeModel(merged));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
    expect(parsed.integrityIssues).toEqual([]);
  });
});

const EMPTY = createEmptyDocument({ appVersion: 't', now: '2026-01-01T00:00:00.000Z' });

/** A device editing its own copy, its clock moving a second per command. */
function device(doc: DocModel, start: string) {
  let at = Date.parse(start);
  return {
    get doc() {
      return doc;
    },
    run<K extends CommandName>(name: K, payload: CommandPayload<K>): CommandResult<K> {
      let result: unknown;
      const ctx = { now: new Date((at += 1000)).toISOString(), newId };
      doc = produce(doc, (draft) => {
        result = commands[name].run(draft, payload as never, ctx);
      });
      return result as CommandResult<K>;
    },
  };
}
type Device = ReturnType<typeof device>;

function expectReopens(doc: DocModel) {
  const result = parseDocument(serializeModel(doc));
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  expect(result.integrityIssues).toEqual([]);
  expect(result.repairs).toEqual([]);
}

/** Two collections (A with a record `r`), then both devices' edits, merged. The remote is newer. */
function merged<T>(
  prepare: (d: Device, a: string, b: string) => T,
  local: (d: Device, made: T & { a: string; b: string; r: string }) => void,
  remote: (d: Device, made: T & { a: string; b: string; r: string }) => void,
) {
  const start = device(EMPTY, '2026-01-01T00:00:00.000Z');
  const a = start.run('createCollection', { name: 'A' });
  const b = start.run('createCollection', { name: 'B' });
  const r = start.run('createRecord', { collectionId: a });
  const made = { ...prepare(start, a, b), a, b, r };
  const mine = device(start.doc, '2026-01-02T00:00:00.000Z');
  const theirs = device(start.doc, '2026-01-03T00:00:00.000Z');
  local(mine, made);
  remote(theirs, made);
  const result = mergeDocuments(start.doc, mine.doc, theirs.doc);
  expectReopens(result.merged);
  return {
    ...made,
    ...result,
    value: (field: string, id = r) => getRecord(result.merged, a, id)?.values[field],
    links: (field: string, id = r) =>
      linkedIdsInDoc(result.merged, result.merged.fields[field] as LinkField, id),
  };
}

describe('mergeDocuments: edits that clash', () => {
  const field = (d: Device, collectionId: string, type: FieldType, config?: unknown) =>
    d.run('createField', { collectionId, name: 'F', type, config });

  it('replaces a value as a whole when both edited it', () => {
    const range = (start: string, end: string) => ({ start, end });
    const m = merged(
      (d, a) => {
        const f = field(d, a, 'dateRange');
        const values = { [f]: range('2026-06-01', '2026-06-10') };
        return { f, id: d.run('createRecord', { collectionId: a, values }) };
      },
      (d, { a, id, f }) => {
        d.run('setRecordValues', {
          collectionId: a,
          id,
          values: { [f]: range('2026-06-08', '2026-06-10') },
        });
      },
      (d, { a, id, f }) => {
        d.run('setRecordValues', {
          collectionId: a,
          id,
          values: { [f]: range('2026-06-01', '2026-06-05') },
        });
      },
    );
    expect(m.value(m.f, m.id)).toEqual(range('2026-06-01', '2026-06-05'));
    expect(m.conflicts).toMatchObject([{ resolution: 'kept-remote', details: ['F'] }]);
  });

  it('restores a deleted collection, or record, in full when the other device edited it', () => {
    const linkTo = (d: Device, a: string, b: string) => {
      const { fieldId: f } = d.run('createLinkField', {
        collectionId: a,
        name: 'L',
        targetCollectionId: b,
      });
      const target = d.run('createRecord', { collectionId: b });
      const id = d.run('createRecord', { collectionId: a, links: { [f]: [target] } });
      return { f, target, id };
    };
    for (const deletion of ['deleteCollection', 'deleteRecords'] as const) {
      const m = merged(
        linkTo,
        (d, { a, id }) => {
          const title = d.doc.collections[a]!.primaryFieldId;
          d.run('setRecordValues', { collectionId: a, id, values: { [title]: 'Edited' } });
        },
        (d, { a, id }) => {
          if (deletion === 'deleteCollection') d.run('deleteCollection', { id: a });
          else d.run('deleteRecords', { collectionId: a, ids: [id] });
        },
      );
      expect(m.links(m.f, m.id)).toEqual([m.target]);
      expect(Object.values(m.merged.views).filter((v) => v.collectionId === m.a)).toHaveLength(1);
      expect(m.conflicts).toMatchObject([{ resolution: 'kept-edit-over-delete' }]);
    }
  });

  it('keeps one link in a single-link field, and links made while a backlink was added', () => {
    const setup = (d: Device, a: string, b: string) => {
      const link = { collectionId: a, targetCollectionId: b, backlink: false };
      const one = d.run('createLinkField', { ...link, name: 'One', multiple: false }).fieldId;
      const many = d.run('createLinkField', { ...link, name: 'Many' }).fieldId;
      const [x, y] = [1, 2].map(() => d.run('createRecord', { collectionId: b }));
      return { one, many, x: x!, y: y! };
    };
    const m = merged(
      setup,
      (d, { one, many, r, x }) => {
        d.run('setLinks', { fieldId: one, recordId: r, targetIds: [x] });
        d.run('addBacklink', { fieldId: many });
      },
      (d, { one, many, r, y }) => {
        d.run('setLinks', { fieldId: one, recordId: r, targetIds: [y] });
        d.run('setLinks', { fieldId: many, recordId: r, targetIds: [y] });
      },
    );
    expect(m.links(m.one)).toEqual([m.y]);
    expect(m.links(m.many)).toEqual([m.y]);
    expect(m.conflicts).toMatchObject([{ id: m.r, resolution: 'kept-remote', details: ['One'] }]);
  });

  it('folds options added with the same name on both devices into one', () => {
    const add = (d: Device, { a, r, f }: { a: string; r: string; f: string }) =>
      d.run('setFromText', {
        collectionId: a,
        rows: [{ id: r, texts: { [f]: 'New' } }],
        parse: { locale: 'en-US', today: '2026-01-02' },
      });
    const m = merged((d, a) => ({ f: field(d, a, 'multiSelect') }), add, add);
    const select = m.merged.fields[m.f];
    if (select?.type !== 'multiSelect') throw new Error('expected a multi select');
    expect(select.config.options.map((o) => o.name)).toEqual(['New']);
    expect(m.value(m.f)).toEqual([select.config.options[0]!.id]);
    expect(m.conflicts).toEqual([]);
  });

  it('converts values entered while the other device changed the field’s type', () => {
    const enter = (text: string) => (d: Device, m: { a: string; r: string; f: string }) => {
      d.run('setRecordValues', { collectionId: m.a, id: m.r, values: { [m.f]: text } });
    };
    const toNumber = (d: Device, m: { f: string }) =>
      d.run('changeFieldType', { id: m.f, type: 'number' });
    const text = (d: Device, a: string) => ({ f: field(d, a, 'text') });
    const converted = merged(text, toNumber, enter('42'));
    expect(converted.value(converted.f)).toBe(42);
    expect(converted.conflicts).toEqual([]);
    const lost = merged(text, toNumber, enter('soon'));
    expect(lost.value(lost.f)).toBeUndefined();
    expect(lost.conflicts).toMatchObject([
      { id: lost.r, resolution: 'kept-local', details: ['F'] },
    ]);
  });

  it('keeps one version of a field, view or setting both devices changed', () => {
    const m = merged(
      (d, a) => {
        const f = field(d, a, 'text');
        const v1 = Object.values(d.doc.views).find((v) => v.collectionId === a)!.id;
        d.run('setRecordValues', {
          collectionId: a,
          id: [...iterateRecords(d.doc, a)][0]!.id,
          values: { [f]: '4' },
        });
        return { f, v1, v2: d.run('duplicateView', { id: v1 }) };
      },
      (d, { f, v1 }) => {
        d.run('changeFieldType', { id: f, type: 'rating' });
        d.run('deleteView', { id: v1 });
        d.run('updateSettings', { defaultCurrency: 'EUR' });
      },
      (d, { f, v2 }) => {
        d.run('changeFieldType', { id: f, type: 'singleSelect' });
        d.run('deleteView', { id: v2 });
        d.run('updateSettings', { defaultCurrency: 'GBP' });
      },
    );
    expect(m.merged.fields[m.f]?.type).toBe('singleSelect');
    expect(m.value(m.f)).toBeDefined();
    expect(Object.values(m.merged.views).filter((v) => v.collectionId === m.a)).toHaveLength(1);
    expect(m.merged.settings.defaultCurrency).toBe('GBP');
    expect(m.conflicts.map((c) => c.collection).sort()).toEqual(['fields', 'settings', 'views']);
  });

  it('always gives a file that opens without problems', () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    const types: FieldType[] = ['text', 'number', 'rating', 'singleSelect', 'multiSelect'];
    types.push('date', 'dateRange', 'formula', 'checkbox', 'location');

    const step = (d: Device) => {
      const { fields, collections, views } = d.doc;
      if (Object.keys(collections).length === 0) return;
      const c = pick(Object.values(collections));
      const own = Object.values(fields).filter((f) => f.collectionId === c.id);
      const f = pick(own);
      const link = pick(own.filter((x): x is LinkField => x.type === 'link'));
      const ids = [...iterateRecords(d.doc, c.id)].map((r) => r.id);
      const id = pick(ids);
      const view = pick(Object.values(views).filter((v) => v.collectionId === c.id));
      const row = { [f.id]: pick(['a', 'a, b', '3', '2026-05-01']) };
      const parse = { locale: 'en-US', today: '2026-01-01' };
      const target = pick(Object.keys(collections));
      const multiple = random() < 0.5;
      const actions = [
        () => d.run('createField', { collectionId: c.id, name: newId('field'), type: pick(types) }),
        () => d.run('changeFieldType', { id: f.id, type: pick(types) }),
        () => {
          d.run('updateField', { id: f.id, changes: { name: newId('field') } });
        },
        () => {
          d.run('deleteField', { id: f.id });
        },
        () => {
          d.run('setPrimaryField', { collectionId: c.id, fieldId: f.id });
        },
        () =>
          d.run('createLinkField', {
            collectionId: c.id,
            name: newId('field'),
            targetCollectionId: target,
            symmetric: target === c.id && random() < 0.5,
            backlink: random() < 0.6,
            multiple,
            inverseMultiple: random() < 0.5,
          }),
        () => d.run('addBacklink', { fieldId: link.id, multiple }),
        () => {
          d.run('removeBacklink', { fieldId: link.id });
        },
        () => {
          const to = [...iterateRecords(d.doc, link.config.targetCollectionId)].map((r) => r.id);
          d.run('setLinks', { fieldId: link.id, recordId: id, targetIds: [pick(to)] });
        },
        () => d.run('setFromText', { collectionId: c.id, rows: [{ texts: row }], parse }),
        () => d.run('setFromText', { collectionId: c.id, rows: [{ id, texts: row }], parse }),
        () => {
          d.run('deleteRecords', { collectionId: c.id, ids: [id] });
        },
        () => d.run('duplicateView', { id: view.id }),
        () => {
          d.run('deleteView', { id: view.id });
        },
        () => {
          if (random() < 0.3) d.run('deleteCollection', { id: c.id });
        },
      ];
      try {
        pick(actions)();
      } catch {
        // Not possible in this state (no link field, a duplicate name, …).
      }
    };

    for (let round = 0; round < 150; round++) {
      const start = device(EMPTY, '2026-01-01T00:00:00.000Z');
      for (const name of ['A', 'B', 'C']) {
        const collectionId = start.run('createCollection', { name });
        for (let i = 0; i < 3; i++) start.run('createRecord', { collectionId });
      }
      for (let i = 0; i < 25; i++) step(start);
      const mine = device(start.doc, '2026-01-02T00:00:00.000Z');
      const theirs = device(start.doc, '2026-01-03T00:00:00.000Z');
      for (let i = 0; i < 5; i++) {
        step(mine);
        step(theirs);
      }
      expectReopens(mergeDocuments(start.doc, mine.doc, theirs.doc).merged);
      expectReopens(mergeDocuments(null, mine.doc, theirs.doc).merged);
    }
  });
});
