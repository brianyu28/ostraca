/** What a merge decided on its own, for the user to review. */
import type { Id } from '../schema/types';

export interface MergeConflict {
  collection: string;
  id: Id;
  /** Human-readable description of the item (e.g. collection and title). */
  label: string;
  resolution: 'kept-local' | 'kept-remote' | 'kept-edit-over-delete';
  /** For records: the collection, so the review can open the record. */
  collectionId?: Id;
  /** What was edited differently on both sides (field names for records). */
  details?: string[];
}

/** Collects conflicts, one per item and resolution with all of its details. */
export class ConflictLog {
  readonly all: MergeConflict[] = [];

  add(conflict: MergeConflict): void {
    const { collection, id, resolution, details } = conflict;
    const same = this.all.find(
      (c) => c.id === id && c.collection === collection && c.resolution === resolution,
    );
    if (!same) this.all.push(conflict);
    else if (details) same.details = [...new Set([...(same.details ?? []), ...details])];
  }
}

/** The resolution that keeps one side. */
export const keeping = (side: 'local' | 'remote'): MergeConflict['resolution'] =>
  side === 'local' ? 'kept-local' : 'kept-remote';
