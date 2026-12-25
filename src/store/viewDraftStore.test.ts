import { beforeEach, describe, expect, it } from 'vitest';
import { createEmptyDocument } from '@/domain/schema/defaults';
import type { Id, View } from '@/domain/schema/types';
import { docStore, selectIsDirty } from './docStore';
import { viewDraftStore, viewDrafts } from './viewDraftStore';

let viewId: Id;
let fieldId: Id;

const view = (): View => docStore.getState().doc!.views[viewId]!;
const draft = () => viewDraftStore.getState().drafts[viewId];

beforeEach(() => {
  docStore.getState().load(createEmptyDocument({ appVersion: 'test' }));
  const collectionId = docStore.getState().dispatch('createCollection', { name: 'Places' });
  const doc = docStore.getState().doc!;
  fieldId = doc.collections[collectionId]!.primaryFieldId;
  viewId = Object.values(doc.views).find((v) => v.collectionId === collectionId)!.id;
  docStore.getState().markSaved(docStore.getState().contentId);
});

describe('view drafts', () => {
  it('changes what is shown without editing the document, until it matches again', () => {
    viewDrafts.edit(viewId, { sorts: [{ fieldId, dir: 'desc' }] });
    expect(draft()).toEqual({ sorts: [{ fieldId, dir: 'desc' }] });
    expect(view().sorts).toBeUndefined();
    expect(selectIsDirty(docStore.getState())).toBe(false);
    viewDrafts.edit(viewId, { sorts: [] });
    expect(draft()).toBeUndefined();
  });

  it('saves the draft to the view as one undo step', () => {
    viewDrafts.edit(viewId, { sorts: [{ fieldId, dir: 'asc' }] });
    viewDrafts.edit(viewId, { group: { fieldId, dir: 'asc' } });
    viewDrafts.save(viewId);
    expect(draft()).toBeUndefined();
    expect(view()).toMatchObject({
      sorts: [{ fieldId, dir: 'asc' }],
      group: { fieldId, dir: 'asc' },
    });
    docStore.getState().undo();
    expect(view().sorts).toBeUndefined();
    expect(view().group).toBeUndefined();
  });

  it('saves the draft as a new view in one undo step', () => {
    viewDrafts.edit(viewId, { sorts: [{ fieldId, dir: 'asc' }] });
    const id = viewDrafts.saveAsNew(viewId)!;
    expect(draft()).toBeUndefined();
    expect(view().sorts).toBeUndefined();
    expect(docStore.getState().doc!.views[id]).toMatchObject({ sorts: [{ fieldId, dir: 'asc' }] });
    docStore.getState().undo();
    expect(Object.keys(docStore.getState().doc!.views)).toEqual([viewId]);
  });

  it('clears drafts when another file is loaded', () => {
    viewDrafts.edit(viewId, { sorts: [{ fieldId, dir: 'desc' }] });
    docStore.getState().load(createEmptyDocument({ appVersion: 'test' }));
    expect(viewDraftStore.getState().drafts).toEqual({});
  });
});
