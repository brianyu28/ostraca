import { beforeEach, describe, expect, it } from 'vitest';
import type { ImportColumn } from '@/domain/commands';
import { inferType } from '@/domain/import';
import { iterateRecords, type DocModel } from '@/domain/model';
import { createEmptyDocument } from '@/domain/schema/defaults';
import { columnNames, mappingProblems } from '@/features/import/mappings';
import { parseCsv } from '@/lib/csv';
import { createDocStore } from './docStore';

const parse = { locale: 'en-US', today: '2026-11-26' };
let store: ReturnType<typeof createDocStore>;
const doc = (): DocModel => store.getState().doc!;

beforeEach(() => {
  store = createDocStore();
  store.getState().load(createEmptyDocument({ appVersion: 'test' }));
});

describe('inferType', () => {
  it('guesses the most specific type', () => {
    expect(inferType(['1', '2,500', ''], parse).type).toBe('number');
    expect(inferType(['$4.50', '$12'], parse).config).toMatchObject({ style: 'currency' });
    expect(inferType(['2024-03-01', 'Mar 2019'], parse)).toEqual({
      type: 'date',
      config: { partial: true },
    });
    expect(inferType(['yes', 'no', ''], parse).type).toBe('checkbox');
    expect(inferType(['a@b.co', 'c@d.org'], parse).type).toBe('email');
    expect(inferType(['https://a.com', 'www.b.org'], parse).type).toBe('url');
    expect(inferType(['Read', 'To read', 'Read', 'Read', 'To read', 'Read'], parse).type).toBe(
      'singleSelect',
    );
    expect(inferType(['a, b', 'b', 'a', 'c, a'], parse).type).toBe('multiSelect');
    expect(inferType(['one', 'two', 'three', 'four'], parse).type).toBe('text');
  });

  it('leaves codes, phone numbers, times and dates out of number fields', () => {
    expect(inferType(['11/26/2026', '1/2/2026'], parse).type).toBe('date');
    for (const column of [
      ['02139', '10001'],
      ['7:30'],
      ['B12'],
      ['555 123 4567'],
      ['+15550100199'],
    ])
      expect(inferType(column, parse).type, column[0]).toBe('text');
  });

  it('keeps the currency amounts are written in', () => {
    const config = (values: string[], defaultCurrency = 'USD') =>
      inferType(values, { ...parse, defaultCurrency }).config;
    expect(config(['€12', '€0.125'])).toMatchObject({ currency: 'EUR', decimals: 3 });
    expect(config(['$12'], 'CAD')).toMatchObject({ currency: 'CAD' });
    expect(inferType(['€12', '$5'], parse).type).toBe('text');
  });
});

describe('importRecords', () => {
  it('creates a collection, its fields and records, linking by title, as one undo step', () => {
    const people = store.getState().dispatch('createCollection', { name: 'People' });
    const personName = doc().collections[people]!.primaryFieldId;
    store
      .getState()
      .dispatch('createRecord', { collectionId: people, values: { [personName]: 'Ana' } });
    // An existing collection to import into, with a link field.
    const visits = store.getState().dispatch('createCollection', { name: 'Visits' });
    const { fieldId: withField } = store.getState().dispatch('createLinkField', {
      collectionId: visits,
      name: 'With',
      targetCollectionId: people,
      backlink: false,
    });
    const rows = parseCsv('Place,Spent,With\nCafe,$12,Ana\nDiner,oops,"Ana, Bo"\n').slice(1);
    const result = store.getState().dispatch('importRecords', {
      collectionId: visits,
      columns: [
        { target: { kind: 'primary', name: 'Place' } },
        {
          target: {
            kind: 'new',
            name: 'Spent',
            type: 'number',
            config: { style: 'currency', decimals: 2 },
          },
        },
        { target: { kind: 'field', fieldId: withField } },
      ],
      rows,
      createMissingLinks: true,
      parse,
    });
    expect(result).toMatchObject({ invalid: 1, linkedCreated: 1 });
    expect(result.created).toHaveLength(2);
    const names = [...iterateRecords(doc(), people)].map((r) => r.values[personName]).sort();
    expect(names).toEqual(['Ana', 'Bo']);
    const diner = [...iterateRecords(doc(), visits)].find((r) =>
      Object.values(r.values).includes('Diner'),
    )!;
    expect(store.getState().index!.linked(doc().fields[withField] as never, diner.id)).toHaveLength(
      2,
    );

    store.getState().undo();
    expect([...iterateRecords(doc(), visits)]).toHaveLength(0);
    expect([...iterateRecords(doc(), people)]).toHaveLength(1);
  });

  it('reads a column of decimal points in a file with decimal commas', () => {
    const result = store.getState().dispatch('importRecords', {
      newCollection: { name: 'Books' },
      columns: [
        { target: { kind: 'primary' } },
        { target: { kind: 'new', name: 'Raw', type: 'number' } },
        { target: { kind: 'new', name: 'Typed', type: 'number' } },
      ],
      rows: [
        ['A', '1234.5', '1234,5'],
        ['B', '1.234', '1.234'],
      ],
      createMissingLinks: false,
      parse: { ...parse, locale: 'de-DE' },
    });
    const values = [...iterateRecords(doc(), result.collectionId)].map((r) =>
      Object.values(r.values).slice(1),
    );
    expect(result.invalid).toBe(0);
    expect(values.sort()).toEqual([
      [1.234, 1234],
      [1234.5, 1234.5],
    ]);
  });

  it('gives the title its name before other columns, and each field one column', () => {
    const run = (targets: ImportColumn['target'][]) =>
      store.getState().dispatch('importRecords', {
        newCollection: { name: 'Books' },
        columns: targets.map((target) => ({ target })),
        rows: [['1', 'Dune']],
        createMissingLinks: false,
        parse,
      });
    const { collectionId } = run([
      { kind: 'new', name: 'Name', type: 'text' },
      { kind: 'primary', name: 'Title' },
    ]);
    const names = Object.values(doc().fields).filter((f) => f.collectionId === collectionId);
    expect(names.map((f) => f.name).sort()).toEqual(['Name', 'Title']);
    expect(() => run([{ kind: 'primary' }, { kind: 'primary' }])).toThrow(/same field/);

    const headers = columnNames(['Email', 'email', '', 'x'.repeat(300)], 4);
    expect(headers.slice(0, 3)).toEqual(['Email', 'email 2', 'Column 3']);
    expect(headers[3]).toHaveLength(200);
    const mapped = headers.map((name) => ({ target: 'new', name, type: 'text' as const }));
    expect(mappingProblems(mapped, ['email']).map(Boolean)).toEqual([true, false, false, false]);
  });

  it('imports into a new collection', () => {
    const result = store.getState().dispatch('importRecords', {
      newCollection: { name: 'Books' },
      columns: [{ target: { kind: 'primary', name: 'Title' } }, { target: { kind: 'skip' } }],
      rows: [
        ['Dune', 'x'],
        ['Emma', 'y'],
      ],
      createMissingLinks: false,
      parse,
    });
    expect(doc().collections[result.collectionId]?.name).toBe('Books');
    const titles = [...iterateRecords(doc(), result.collectionId)]
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .map((r) => Object.values(r.values)[0]);
    expect(titles).toEqual(['Dune', 'Emma']);
  });
});
