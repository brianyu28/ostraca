import { useEffect, useRef } from 'react';
import { trackPendingEdit } from '@/store/pendingEdits';
import { toast } from '@/store/toastStore';
import type { EditorChange, EditorExit } from './types';

function sayNotSaved(text: string): void {
  const shown = text.trim().length > 40 ? `${text.trim().slice(0, 40)}…` : text.trim();
  toast(`“${shown}” isn’t a valid value, so it wasn’t saved.`, { kind: 'error' });
}

/**
 * Tracks an editor's pending change and commits it if the editor goes away without an explicit
 * commit or cancel (a click on another cell, scrolling, navigating). The commit is deferred a
 * microtask so React's development remount doesn't count as leaving. With `saveOnClose` false
 * (bulk "Set field") only an explicit commit saves.
 */
export function useEditorSession(
  /** The change to save if the editor closes without Enter or Esc (null: nothing). */
  change: EditorChange | null,
  onCommit: (change: EditorChange | null, exit: EditorExit) => void,
  onCancel: () => void,
  saveOnClose = true,
  /** Text that can't be saved, said when the editor closes on it. */
  invalid: string | null = null,
) {
  const pending = useRef<EditorChange | null>(null);
  const finished = useRef(false);
  const alive = useRef(true);
  const commitRef = useRef(onCommit);
  const saveRef = useRef(saveOnClose);
  const invalidRef = useRef(invalid);
  useEffect(() => {
    commitRef.current = onCommit;
    saveRef.current = saveOnClose;
    pending.current = change;
    invalidRef.current = invalid;
  });
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      queueMicrotask(() => {
        if (alive.current || finished.current) return;
        finished.current = true;
        if (!saveRef.current) return;
        if (invalidRef.current !== null) sayNotSaved(invalidRef.current);
        if (pending.current) commitRef.current(pending.current, null);
      });
    };
  }, []);
  useEffect(
    () =>
      trackPendingEdit(() => {
        if (finished.current || !saveRef.current) return true;
        if (invalidRef.current !== null) {
          sayNotSaved(invalidRef.current);
          return false;
        }
        if (pending.current) {
          finished.current = true;
          commitRef.current(pending.current, null);
        }
        return true;
      }),
    [],
  );
  const commit = (next: EditorChange | null, exit: EditorExit = null) => {
    if (finished.current) return;
    finished.current = true;
    onCommit(next, exit);
  };
  const cancel = () => {
    if (finished.current) return;
    finished.current = true;
    onCancel();
  };
  return {
    commit,
    cancel,
    /** A click elsewhere saves; with `saveOnClose` false it does nothing. */
    clickAway() {
      if (!saveOnClose) return;
      if (invalid !== null && !finished.current) sayNotSaved(invalid);
      commit(change);
    },
    /** Esc where picks are deliberate saves them; with `saveOnClose` false it cancels. */
    keepAndClose() {
      if (saveOnClose) commit(change);
      else cancel();
    },
  };
}

/** Exit direction for a key that ends editing, or undefined for other keys. */
export function exitKey(e: { key: string; shiftKey: boolean }): EditorExit | undefined {
  if (e.key === 'Tab') return e.shiftKey ? 'left' : 'right';
  if (e.key === 'Enter') return null;
  return undefined;
}
