/** Importing rows of text (CSV) into a collection: one undo step. */
import { fieldType } from '../fields/registry';
import type { ParseContext } from '../fields/model';
import { linkedTitles, readsAsRaw } from '../import';
import { iterateRecords } from '../model';
import { recordTitle } from '../records';
import type { FieldType, Id } from '../schema/types';
import { createCollection } from './collections';
import { CommandError, defineCommand, required } from './define';
import { createField } from './fields';
import { checkFieldName, computeIn } from './helpers';
import { createRecord, setFromText, type TextResult } from './records';

export interface ImportColumn {
  /** An existing field, a new field, or nothing (the column is skipped). */
  target:
    | { kind: 'field'; fieldId: Id }
    | { kind: 'new'; name: string; type: FieldType; config?: Record<string, unknown> | undefined }
    | { kind: 'primary'; name?: string | undefined }
    | { kind: 'skip' };
}

export interface ImportInput {
  /** Import into this collection, or create one with this name. */
  collectionId?: Id;
  newCollection?: { name: string; icon?: string | undefined };
  columns: readonly ImportColumn[];
  rows: readonly (readonly string[])[];
  /** For link columns: create records for titles that match nothing. */
  createMissingLinks: boolean;
  parse: ParseContext;
}

export interface ImportResult extends TextResult {
  collectionId: Id;
  /** Linked records created for unmatched titles. */
  linkedCreated: number;
}

export const importRecords = defineCommand<ImportInput, ImportResult>({
  label: 'Import records',
  run(draft, input, ctx) {
    let collectionId = input.collectionId;
    if (!collectionId) {
      if (!input.newCollection?.name.trim()) throw new CommandError('Name the new collection.');
      collectionId = createCollection.run(
        draft,
        {
          name: input.newCollection.name,
          ...(input.newCollection.icon ? { icon: input.newCollection.icon } : {}),
        },
        ctx,
      );
    }
    const collection = required(draft.collections[collectionId], 'Collection');
    // The title's new name first: it can free the name another column wants.
    for (const { target } of input.columns) {
      if (target.kind !== 'primary' || !target.name?.trim()) continue;
      const primary = required(draft.fields[collection.primaryFieldId], 'Field');
      primary.name = checkFieldName(draft, collectionId, target.name, primary.id);
    }
    const fieldIds: (Id | null)[] = input.columns.map((column) => {
      switch (column.target.kind) {
        case 'skip':
          return null;
        case 'field':
          return column.target.fieldId;
        case 'primary':
          return collection.primaryFieldId;
        case 'new':
          return createField.run(
            draft,
            {
              collectionId,
              name: column.target.name,
              type: column.target.type,
              ...(column.target.config ? { config: column.target.config } : {}),
            },
            ctx,
          );
      }
    });
    const targets = fieldIds.filter((id) => id !== null);
    if (new Set(targets).size < targets.length)
      throw new CommandError('Two columns can’t go to the same field.');

    // Link columns: titles matching nothing become new records in the target, if asked.
    let linkedCreated = 0;
    if (input.createMissingLinks) {
      fieldIds.forEach((fieldId, col) => {
        const field = fieldId ? draft.fields[fieldId] : undefined;
        if (field?.type !== 'link') return;
        const target = field.config.targetCollectionId;
        const compute = computeIn(draft, ctx);
        const known = new Set(
          [...iterateRecords(draft, target)].map((r) =>
            recordTitle(draft, r, compute).toLowerCase(),
          ),
        );
        const primary = draft.collections[target]?.primaryFieldId;
        // A title that is a formula can't be given to a new record.
        if (!primary || !fieldType(draft.fields[primary]?.type ?? 'text').stored) return;
        for (const row of input.rows) {
          const text = row[col]?.trim() ?? '';
          if (!text || known.has(text.toLowerCase())) continue;
          for (const name of linkedTitles(text, field.config.multiple === true)) {
            if (known.has(name.toLowerCase())) continue;
            known.add(name.toLowerCase());
            createRecord.run(draft, { collectionId: target, values: { [primary]: name } }, ctx);
            linkedCreated++;
          }
        }
      });
    }

    const rows = input.rows.map((row) => {
      const texts: Record<Id, string> = {};
      fieldIds.forEach((fieldId, col) => {
        if (fieldId && row[col] !== undefined) texts[fieldId] = row[col];
      });
      return { texts };
    });
    // Columns written with a decimal point, in a file with another number format.
    const raw = fieldIds.filter((fieldId, col): fieldId is Id => {
      const field = fieldId ? draft.fields[fieldId] : undefined;
      if (!field) return false;
      const values = input.rows.map((row) => row[col] ?? '');
      return readsAsRaw(values, field, input.parse);
    });
    const result = setFromText.run(draft, { collectionId, rows, parse: input.parse, raw }, ctx);
    return { ...result, collectionId, linkedCreated };
  },
});
