import { produce } from 'immer';
import type { DocIndex } from '@/domain/aggregates/docIndex';
import { CommandError, commands, type FieldChanges } from '@/domain/commands';
import { countLinks, getRecord, iterateRecords, type DocModel } from '@/domain/model';
import type { Id, Value } from '@/domain/schema/types';
import { newId } from '@/lib/id';

/** What saving a field's new settings would remove. */
export interface SettingsLoss {
  /** Records whose value is cleared, or loses some of its options. */
  records: number;
  /** Links removed because the field now links to one record. */
  links: number;
}

/**
 * Tries `updateField` on a copy of the document to see what it removes, so the user can be asked
 * first. Changes the command rejects remove nothing (saving them shows the reason).
 */
export function settingsLoss(
  doc: DocModel,
  index: DocIndex,
  id: Id,
  changes: FieldChanges,
): SettingsLoss {
  const loss = { records: 0, links: 0 };
  let after: DocModel;
  try {
    after = produce(doc, (draft) => {
      commands.updateField.run(
        draft,
        { id, changes },
        { now: new Date().toISOString(), newId, links: { index, added: new Map() } },
      );
    });
  } catch (err) {
    if (err instanceof CommandError) return loss;
    throw err;
  }
  loss.links = countLinks(doc) - countLinks(after);
  const size = (value: Value | undefined) =>
    value === undefined ? 0 : Array.isArray(value) ? value.length : 1;
  for (const record of iterateRecords(doc, doc.fields[id]?.collectionId ?? '')) {
    const kept = getRecord(after, record.collectionId, record.id);
    if (size(kept?.values[id]) < size(record.values[id])) loss.records++;
  }
  return loss;
}
