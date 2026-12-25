/**
 * Unsaved filter, sort and group changes to views. Changing a view's filter, sorts or grouping
 * (including which groups are collapsed) changes only how
 * it is shown right now: the view in the file stays as it is until the changes are saved to
 * it (or as a new view), and discarding them shows the saved view again. Drafts are kept per
 * view for the session, so switching views keeps them, and cleared when a file is loaded.
 */
import { useMemo } from 'react';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { Field, Id, View } from '@/domain/schema/types';
import { repairView } from '@/domain/views/repair';
import { tryDispatch, tryRun } from './actions';
import { docStore, useDocStore } from './docStore';

/** The parts of a view that change without saving. */
export type ViewDraft = Pick<View, 'filter' | 'sorts' | 'group'>;

interface DraftState {
  drafts: Readonly<Record<Id, ViewDraft>>;
}

export const viewDraftStore = createStore<DraftState>()(() => ({ drafts: {} }));

// Another file (or none): drafts belong to the views of the previous one.
docStore.subscribe((s, prev) => {
  if (s.index !== prev.index && Object.keys(viewDraftStore.getState().drafts).length)
    viewDraftStore.setState({ drafts: {} });
});

/** The view's filter, sorts and grouping, with empty ones left out. */
function partsOf(source: ViewDraft): ViewDraft {
  const parts: ViewDraft = {};
  if (source.filter?.items.length) parts.filter = source.filter;
  if (source.sorts?.length) parts.sorts = source.sorts;
  if (source.group) parts.group = source.group;
  return parts;
}

function sameParts(a: ViewDraft, b: ViewDraft): boolean {
  return JSON.stringify(partsOf(a)) === JSON.stringify(partsOf(b));
}

function without(drafts: DraftState['drafts'], viewId: Id): DraftState['drafts'] {
  return Object.fromEntries(Object.entries(drafts).filter(([id]) => id !== viewId));
}

function savedView(id: Id): View | undefined {
  return docStore.getState().doc?.views[id];
}

/** The view with its draft, repaired against the current fields (one may have been deleted since). */
function withDraft(view: View, draft: ViewDraft, fields: Readonly<Record<Id, Field>>): View {
  const shown: View = { ...view };
  delete shown.filter;
  delete shown.sorts;
  delete shown.group;
  return repairView({ ...shown, ...draft }, fields);
}

/** The draft's settings to save, as shown. */
function toSave(viewId: Id) {
  const draft = viewDraftStore.getState().drafts[viewId];
  const doc = docStore.getState().doc;
  const view = doc?.views[viewId];
  if (!draft || !view) return undefined;
  const { filter, sorts, group } = withDraft(view, draft, doc.fields);
  return { filter, sorts, group };
}

/** Whether the view has a draft that differs from the view saved in the file. */
export function hasDraft(view: View, draft: ViewDraft | undefined): draft is ViewDraft {
  return draft !== undefined && !sameParts(draft, view);
}

export const viewDrafts = {
  /** Changes the filter, sorts or grouping shown (`undefined` clears one), without saving. */
  edit(viewId: Id, changes: Partial<ViewDraft>) {
    const view = savedView(viewId);
    if (!view) return;
    const current = viewDraftStore.getState().drafts[viewId] ?? partsOf(view);
    const next = partsOf({ ...current, ...changes });
    viewDraftStore.setState((s) => ({
      drafts: sameParts(next, view) ? without(s.drafts, viewId) : { ...s.drafts, [viewId]: next },
    }));
  },

  /** Shows the view as saved again. */
  discard(viewId: Id) {
    viewDraftStore.setState((s) =>
      viewId in s.drafts ? { drafts: without(s.drafts, viewId) } : s,
    );
  },

  /** Saves the draft to the view (one undo step). */
  save(viewId: Id) {
    const changes = toSave(viewId);
    if (changes && tryRun('updateView', { id: viewId, changes })) viewDrafts.discard(viewId);
  },

  /** Saves the draft as a copy (one undo step) and leaves the view as saved; returns the copy's id. */
  saveAsNew(viewId: Id): Id | undefined {
    const changes = toSave(viewId);
    const id = changes && tryDispatch('duplicateView', { id: viewId, changes });
    if (id) viewDrafts.discard(viewId);
    return id;
  },
};

/** Ids of views with unsaved changes. */
export function useDraftedViewIds(): ReadonlySet<Id> {
  const drafts = useStore(viewDraftStore, (s) => s.drafts);
  const views = useDocStore((s) => s.doc?.views);
  return useMemo(
    () =>
      new Set(
        Object.entries(drafts)
          .filter(([id, draft]) => {
            const view = views?.[id];
            return view !== undefined && hasDraft(view, draft);
          })
          .map(([id]) => id),
      ),
    [drafts, views],
  );
}

/**
 * The view as shown: the saved view with its unsaved filter, sorts and grouping, repaired against the
 * current fields (a draft may refer to a field deleted since). `drafted` is whether it differs
 * from the saved view.
 */
export function useShownView(view: View | undefined): { view: View | undefined; drafted: boolean } {
  const draft = useStore(viewDraftStore, (s) => (view ? s.drafts[view.id] : undefined));
  const fields = useDocStore((s) => s.doc?.fields);
  return useMemo(() => {
    if (!view || !fields || !hasDraft(view, draft)) return { view, drafted: false };
    return { view: withDraft(view, draft, fields), drafted: true };
  }, [view, draft, fields]);
}
