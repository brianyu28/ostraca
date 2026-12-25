import { useVirtualizer } from '@tanstack/react-virtual';
import { clsx } from 'clsx';
import { IconPlus } from '@tabler/icons-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { recordPath } from '@/app/routes';
import { getRecord } from '@/domain/model';
import { DEFAULT_SETTINGS } from '@/domain/schema/defaults';
import type { Collection, Field, Id, RecordEntity, View } from '@/domain/schema/types';
import type { ViewContext } from '@/domain/views/filter';
import { collapsedKey, type RecordGroup } from '@/domain/views/groups';
import { newRecordInput } from '@/features/views/newRecordInput';
import { useFormatContext } from '@/hooks/useFormatContext';
import { useParseContext } from '@/hooks/useParseContext';
import { parseTsv, toTsv } from '@/lib/tsv';
import { useCommandHandlers } from '@/keyboard/useCommandHandlers';
import { toastWithUndo, tryDispatch, tryRun } from '@/store/actions';
import { viewDrafts } from '@/store/viewDraftStore';
import { useDocStore } from '@/store/docStore';
import { usePrefs } from '@/store/prefsStore';
import { toast } from '@/store/toastStore';
import { ui } from '@/store/uiStore';
import { duplicateRecords } from '@/features/record/recordActions';
import { DeleteFieldDialog } from '@/features/schema/DeleteFieldDialog';
import { applyEdit, pasteMessage } from './applyEdit';
import { copiedCells, rememberCopy } from './clipboard';
import { GUTTER_WIDTH, viewColumns } from './columns';
import { useReaders } from './useReaders';
import { hasEditor } from './editors/hasEditor';
import { ValueEditor } from './editors/ValueEditor';
import type { EditorChange, EditorExit } from './editors/types';
import type { HeaderActions } from './HeaderCell';
import { navigate } from './navigation';
import {
  copyCells,
  isEditable,
  planClear,
  planFillDown,
  planPaste,
  selectionRect,
} from './selection';
import { GroupRow } from './GroupRow';
import { SummaryRow } from './SummaryRow';
import { TableHeader } from './TableHeader';
import { TableRow, type RowHandlers } from './TableRow';
import { tableActions, tableStore, useTable, type CellRef, type Editing } from './tableStore';
import styles from './TableView.module.scss';

interface TableViewProps {
  collection: Collection;
  view: View;
  /** Records the cursor moves through, in display order (collapsed groups left out). */
  records: readonly RecordEntity[];
  /** Groups, when the view is grouped (their records include collapsed ones). */
  groups?: readonly RecordGroup[] | undefined;
  /** A record just added, shown first (above any groups). */
  pinned?: RecordEntity | undefined;
  /** The view's matching records, for the summary row. */
  summaryRecords: readonly RecordEntity[];
  context: ViewContext;
  /** Records to act on: the checked rows, or the cursor's record. */
  onDeleteRecords: (ids: readonly Id[]) => void;
}

const ADD_COLUMN_WIDTH = 40;

const sameIds = (a: readonly Id[], b: readonly Id[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * Whether a copy, cut or paste is meant for the grid: it has the focus and no text field does.
 * After a click the browser targets the text under the pointer rather than the grid itself.
 */
function isGridClipboard(e: React.ClipboardEvent): boolean {
  const grid = e.currentTarget;
  const { target } = e;
  if (!(target instanceof Node) || !grid.contains(target)) return false;
  if (!grid.contains(document.activeElement) || tableStore.getState().editing) return false;
  return !(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement);
}

/** Whether text is selected within the selected cell, or outside the cells (a summary). */
function hasTextSelection(): boolean {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed) return false;
  const cellOf = (node: Node | null) =>
    (node instanceof Element ? node : node?.parentElement)?.closest('[role="gridcell"]') ?? null;
  const cell = cellOf(selection.anchorNode);
  if (cell !== cellOf(selection.focusNode)) return false;
  return cell === null || cell.getAttribute('aria-selected') === 'true';
}

type DisplayRow =
  | { kind: 'group'; group: RecordGroup; collapsed: boolean }
  /** `index` is the record's position among the records the cursor moves through. */
  | { kind: 'record'; record: RecordEntity; index: number };

/**
 * The table layout: a virtualized grid with a cell cursor, range selection, typing to edit,
 * TSV copy and paste, fill down, row selection, and column reorder, resize and hide.
 */
export function TableView({
  collection,
  view,
  records,
  groups,
  pinned,
  summaryRecords,
  context,
  onDeleteRecords,
}: TableViewProps) {
  const doc = useDocStore((s) => s.doc);
  const density = usePrefs((s) => s.density);
  const format = useFormatContext();
  const parse = useParseContext();
  const rowHeight = density === 'comfortable' ? 34 : 26;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [, setLocation] = useLocation();

  const cursor = useTable((s) => s.cursor);
  const anchor = useTable((s) => s.anchor);
  const editing = useTable((s) => s.editing);
  const selected = useTable((s) => s.selected);
  const panelOpen = useTable((s) => s.panelOpen);
  const [liveWidths, setLiveWidths] = useState<Record<Id, number>>({});
  const [deletingField, setDeletingField] = useState<Id | null>(null);

  useEffect(() => {
    lastChecked.current = null;
    scrollerRef.current?.scrollTo(0, 0);
  }, [view.id]);

  const fields = doc?.fields;
  const columns = useMemo(
    () => (fields ? viewColumns(view, fields, collection, liveWidths) : []),
    [view, fields, collection, liveWidths],
  );
  const width = GUTTER_WIDTH + columns.reduce((sum, c) => sum + c.width, 0) + ADD_COLUMN_WIDTH;
  const columnFields = useMemo(() => columns.map((c) => c.field), [columns]);
  const rowIndex = useMemo(() => new Map(records.map((r, i) => [r.id, i])), [records]);
  const rect = selectionRect(cursor, anchor, rowIndex, columnFields);
  const groupHeight = rowHeight + 6;

  // What the grid shows: group headers and the records of open groups.
  const display = useMemo(() => {
    const rows: DisplayRow[] = [];
    const ofRecord: number[] = [];
    if (!groups) {
      records.forEach((record, index) => {
        ofRecord.push(rows.length);
        rows.push({ kind: 'record', record, index });
      });
      return { rows, ofRecord };
    }
    const collapsed = new Set(view.group?.collapsed ?? []);
    let index = 0;
    if (pinned) {
      ofRecord.push(rows.length);
      rows.push({ kind: 'record', record: pinned, index: index++ });
    }
    for (const group of groups) {
      const closed = collapsed.has(collapsedKey(group.key));
      rows.push({ kind: 'group', group, collapsed: closed });
      if (closed) continue;
      for (const record of group.records) {
        ofRecord.push(rows.length);
        rows.push({ kind: 'record', record, index: index++ });
      }
    }
    return { rows, ofRecord };
  }, [groups, records, pinned, view.group?.collapsed]);
  const displayRef = useRef(display);
  useEffect(() => {
    displayRef.current = display;
  }, [display]);
  const editingRecordIndex = editing ? rowIndex.get(editing.row) : undefined;
  const editingRow =
    editingRecordIndex === undefined ? undefined : display.ofRecord[editingRecordIndex];

  const { links, formulas } = useReaders();

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns unstable functions by design.
  const virtualizer = useVirtualizer({
    count: display.rows.length,
    getScrollElement: () => scrollerRef.current,
    estimateSize: (i) => (display.rows[i]?.kind === 'group' ? groupHeight : rowHeight),
    getItemKey: (i) => {
      const row = display.rows[i];
      return row ? (row.kind === 'group' ? `group:${row.group.key}` : row.record.id) : i;
    },
    overscan: 12,
    scrollMargin: rowHeight,
    // Keep the row being edited mounted while it's scrolled out of view.
    rangeExtractor: (range) => {
      const indexes: number[] = [];
      for (
        let i = Math.max(0, range.startIndex - range.overscan);
        i <= Math.min(range.count - 1, range.endIndex + range.overscan);
        i++
      )
        indexes.push(i);
      if (editingRow !== undefined && !indexes.includes(editingRow)) indexes.push(editingRow);
      return indexes;
    },
  });

  // Rows are measured (and grow) only while some column wraps.
  const wrap = columns.some((c) => c.wrap);
  // Sizes are cached by row key, and the virtualizer measures wrapped rows as they mount or
  // resize. Only a new row height or turning wrapping on or off invalidates them. Resetting on data changes
  // would drop measured heights of rows whose size didn't change, and nothing measures those again.
  useEffect(() => {
    virtualizer.measure();
  }, [rowHeight, virtualizer, wrap]);

  const focusGrid = useCallback(() => {
    scrollerRef.current?.focus({ preventScroll: true });
  }, []);

  /** Scrolls a cell into view, leaving room for the frozen gutter and primary column. */
  const reveal = useCallback(
    (row: number, col: number) => {
      virtualizer.scrollToIndex(displayRef.current.ofRecord[row] ?? row, { align: 'auto' });
      const scroller = scrollerRef.current;
      const column = columns[col];
      if (!scroller || !column || column.primary) return;
      const frozen = GUTTER_WIDTH + (columns[0]?.primary ? columns[0].width : 0);
      const start = column.left;
      const end = column.left + column.width;
      if (start - frozen < scroller.scrollLeft) scroller.scrollLeft = start - frozen;
      else if (end > scroller.scrollLeft + scroller.clientWidth)
        scroller.scrollLeft = end - scroller.clientWidth;
    },
    [columns, virtualizer],
  );

  const cellAt = useCallback(
    (row: number, col: number) => {
      const record = records[row];
      const column = columns[col];
      return record && column ? { row: record.id, field: column.field.id } : null;
    },
    [records, columns],
  );

  const moveTo = useCallback(
    (row: number, col: number, extend = false) => {
      const cell = cellAt(row, col);
      if (!cell) return;
      tableActions.moveTo(cell, extend);
      reveal(row, col);
    },
    [cellAt, reveal],
  );

  // ── Editing ────────────────────────────────────────────────────────────────

  const setValue = useCallback(
    (record: RecordEntity, field: Field, value: unknown) => {
      applyEdit(collection.id, record.id, field, { kind: 'value', value });
    },
    [collection.id],
  );

  const startEditing = useCallback(
    (row: number, col: number, initial?: string) => {
      const record = records[row];
      const column = columns[col];
      if (!record || !column) return;
      const { field } = column;
      if (field.type === 'checkbox') {
        setValue(record, field, record.values[field.id] === true ? undefined : true);
        return;
      }
      if (!hasEditor(field.type)) return;
      reveal(row, col);
      tableActions.edit({ row: record.id, field: field.id }, initial);
    },
    [records, columns, reveal, setValue],
  );

  const renderEditor = useCallback(
    (record: RecordEntity, field: Field, edit: Editing) => {
      const onDone = (change: EditorChange | null, exit: EditorExit) => {
        if (change) applyEdit(collection.id, record.id, field, change);
        const current = tableStore.getState().editing;
        // A commit from an editor that closed because another cell was picked leaves that alone.
        if (current?.row !== record.id || current.field !== field.id) return;
        tableActions.stopEditing();
        focusGrid();
        if (exit) {
          const r = rowIndex.get(record.id);
          const c = columns.findIndex((col) => col.field.id === field.id);
          if (r === undefined || c < 0) return;
          const key = { right: 'Tab', left: 'Tab', down: 'ArrowDown', up: 'ArrowUp' }[exit];
          const next = navigate(
            { row: r, col: c },
            { key, mod: false, shift: exit === 'left' },
            { rows: records.length, cols: columns.length },
            1,
          );
          if (next) moveTo(next.row, next.col);
        }
      };
      return (
        <ValueEditor
          field={field}
          value={
            field.type === 'link' ? links(record, field).map((l) => l.id) : record.values[field.id]
          }
          recordId={record.id}
          {...(edit.initial !== undefined ? { initial: edit.initial } : {})}
          variant="cell"
          format={format}
          parse={parse}
          settings={doc?.settings ?? DEFAULT_SETTINGS}
          onCommit={onDone}
          onCancel={() => {
            tableActions.stopEditing();
            focusGrid();
          }}
        />
      );
    },
    [
      links,
      collection.id,
      parse,
      format,
      doc?.settings,
      rowIndex,
      columns,
      records.length,
      moveTo,
      focusGrid,
    ],
  );

  // ── Mouse ──────────────────────────────────────────────────────────────────

  const dragging = useRef(false);
  /** Where a shift-click on a checkbox extends from. */
  const lastChecked = useRef<Id | null>(null);
  useEffect(() => {
    const up = () => {
      dragging.current = false;
    };
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mouseup', up);
    };
  }, []);

  const handlers: RowHandlers = useMemo(
    () => ({
      onMouseDown: (row, col, e) => {
        if (e.button !== 0) return;
        const { editing: current } = tableStore.getState();
        const cell = cellAt(row, col);
        if (current && cell && current.row === cell.row && current.field === cell.field) return;
        moveTo(row, col, e.shiftKey);
        dragging.current = !e.shiftKey;
      },
      onMouseEnter: (row, col) => {
        if (!dragging.current) return;
        const cell = cellAt(row, col);
        if (!cell || !tableStore.getState().cursor) return;
        tableStore.setState({ anchor: cell });
      },
      onDoubleClick: (row, col) => {
        startEditing(row, col);
      },
      onTap: (row, col) => {
        const { cursor: current, editing: active } = tableStore.getState();
        const cell = cellAt(row, col);
        if (!active && current && cell && current.row === cell.row && current.field === cell.field)
          // After the tap's own mousedown has run (which would otherwise just select).
          setTimeout(() => {
            startEditing(row, col);
          }, 0);
      },
      onSet: (record, field, value) => {
        setValue(record, field, value);
        // The click left the focus on the checkbox, where the table's keys don't work.
        tableActions.moveTo({ row: record.id, field: field.id });
        focusGrid();
      },
      onCheck: (row, e) => {
        const record = records[row];
        if (!record) return;
        // Looked up now, since rows move; none if that record is no longer listed.
        const from = lastChecked.current === null ? undefined : rowIndex.get(lastChecked.current);
        if (e.shiftKey && from !== undefined) {
          const [a, b] = [Math.min(from, row), Math.max(from, row)];
          const next = new Set(tableStore.getState().selected);
          for (let i = a; i <= b; i++) {
            const id = records[i]?.id;
            if (id) next.add(id);
          }
          tableActions.setSelected(next);
        } else {
          tableActions.toggleSelected(record.id);
        }
        lastChecked.current = record.id;
      },
      onExpand: (id) => {
        const col = Math.max(
          0,
          columns.findIndex((c) => c.field.id === tableStore.getState().cursor?.field),
        );
        const row = rowIndex.get(id);
        if (row !== undefined) moveTo(row, col);
        tableActions.togglePanel(true);
        focusGrid();
      },
      renderEditor,
      onOpenLink: (field, id) => {
        if (field.type === 'link') setLocation(recordPath(field.config.targetCollectionId, id));
      },
    }),
    [
      cellAt,
      moveTo,
      startEditing,
      setValue,
      records,
      columns,
      rowIndex,
      renderEditor,
      setLocation,
      focusGrid,
    ],
  );

  // ── Range operations ───────────────────────────────────────────────────────

  // A range is kept as its two corners. If its rows move apart (an edit re-sorted them), what is
  // between the corners is no longer what was selected, so only the cursor stays.
  const rangeRows = useRef<{ cursor: CellRef; anchor: CellRef; rows: Id[] } | null>(null);
  const [rangeTop, rangeBottom] = [rect?.top, rect?.bottom];
  useLayoutEffect(() => {
    const before = rangeRows.current;
    rangeRows.current = null;
    if (!cursor || !anchor) return;
    const rows =
      rangeTop === undefined || rangeBottom === undefined
        ? []
        : records.slice(rangeTop, rangeBottom + 1).map((r) => r.id);
    if (before?.cursor === cursor && before.anchor === anchor && !sameIds(before.rows, rows))
      tableStore.setState({ anchor: null });
    else rangeRows.current = { cursor, anchor, rows };
  }, [cursor, anchor, rangeTop, rangeBottom, records]);

  const clearRange = () => {
    if (!rect) return;
    const updates = planClear(rect, records, columnFields, links);
    if (updates.length) tryRun('editRecords', { collectionId: collection.id, updates });
  };

  const fillDown = () => {
    if (!rect) return;
    const updates = planFillDown(rect, records, columnFields, links);
    if (updates.length) tryRun('editRecords', { collectionId: collection.id, updates });
  };

  const onCopy = (e: React.ClipboardEvent, cut = false) => {
    if (!isGridClipboard(e) || !rect) return;
    const single = rect.top === rect.bottom && rect.left === rect.right;
    if (single && !cut && hasTextSelection()) return;
    e.preventDefault();
    const cells = copyCells(rect, records, columnFields, links, formulas);
    const text = toTsv(cells.map((row) => row.map((cell) => cell.text)));
    e.clipboardData.setData('text/plain', text);
    rememberCopy(text, cells);
    if (cut) clearRange();
  };

  const onPaste = (e: React.ClipboardEvent) => {
    if (!isGridClipboard(e)) return;
    // An empty table takes a paste at its first cell.
    const at = rect ?? (records.length === 0 ? { top: 0, bottom: 0, left: 0, right: 0 } : null);
    if (!at) return;
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain');
    const cells = parseTsv(text);
    if (cells.length === 0) return;
    const copied = copiedCells(text);
    const { values, links: linked } = newRecordInput(collection.id, view, context);
    const plan = planPaste(cells, at, records, columnFields, {
      copied,
      defaults: { ...values, ...linked },
      linkable: (collectionId, id) =>
        doc !== null && getRecord(doc, collectionId, id) !== undefined,
    });
    if (plan.rows.length === 0) {
      if (plan.skipped)
        toast('Links and calculated fields can’t be pasted into.', { kind: 'error' });
      return;
    }
    const result = tryDispatch('setFromText', {
      collectionId: collection.id,
      rows: plan.rows,
      parse,
      // Text copied from a table is canonical, whatever the file's number format.
      raw: copied ? 'all' : undefined,
    });
    if (!result) return;
    const single = cells.length === 1 && cells[0]?.length === 1;
    if (!single || plan.cells > 1 || result.invalid || plan.skipped)
      toastWithUndo(pasteMessage(plan.cells, plan.added, result.invalid, plan.skipped));
    if (!single) {
      // Select what was pasted (the effect above drops the range if sorting pulled it apart).
      const created = [...result.created];
      const rows = plan.rows.map((r) => r.id ?? created.shift() ?? '');
      const pastedWidth = Math.max(...cells.map((r) => r.length));
      const left = columns[at.left]?.field.id;
      const right = columns[Math.min(at.left + pastedWidth, columns.length) - 1]?.field.id;
      const [first, last] = [rows[0], rows.at(-1)];
      if (!first || !last || !left || !right) return;
      const range = { cursor: { row: first, field: left }, anchor: { row: last, field: right } };
      rangeRows.current = { ...range, rows };
      tableStore.setState(range);
    }
  };

  // ── Keyboard ───────────────────────────────────────────────────────────────

  // Where the cursor was, for when its record leaves the list (deleted or filtered out).
  const lastRow = useRef<{ id: Id; index: number } | null>(null);
  useEffect(() => {
    const index = cursor ? rowIndex.get(cursor.row) : undefined;
    if (cursor && index !== undefined) lastRow.current = { id: cursor.row, index };
  }, [cursor, rowIndex]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.nativeEvent.isComposing) return;
    const mod = e.metaKey || e.ctrlKey;
    const pos =
      rect && cursor
        ? {
            row: rowIndex.get(cursor.row) ?? 0,
            col: columns.findIndex((c) => c.field.id === cursor.field),
          }
        : null;

    if (!pos || pos.col < 0) {
      // Nothing selected: the first navigation key selects the first cell, or the row that took
      // the place of the cursor's record.
      if (records.length && /^(Arrow|Home|End|Page|Tab|Enter)/.test(e.key)) {
        e.preventDefault();
        const last = lastRow.current?.id === cursor?.row ? lastRow.current : null;
        const col = columns.findIndex((c) => c.field.id === cursor?.field);
        moveTo(Math.min(last?.index ?? 0, records.length - 1), Math.max(0, col));
      }
      return;
    }

    const page = Math.max(
      1,
      Math.floor((scrollerRef.current?.clientHeight ?? 300) / rowHeight) - 2,
    );
    const next = navigate(
      pos,
      { key: e.key, mod, shift: e.shiftKey },
      { rows: records.length, cols: columns.length },
      page,
    );
    if (next && !e.altKey) {
      e.preventDefault();
      moveTo(next.row, next.col, e.shiftKey && e.key !== 'Tab');
      return;
    }

    switch (e.key) {
      case 'Enter':
      case 'F2':
        if (mod || e.shiftKey || e.altKey || e.repeat) return; // record shortcuts
        e.preventDefault();
        startEditing(pos.row, pos.col);
        return;
      case 'Escape':
        e.preventDefault();
        if (anchor) tableStore.setState({ anchor: null });
        else if (selected.size) tableActions.setSelected([]);
        else if (panelOpen) tableActions.togglePanel(false);
        else scrollerRef.current?.blur();
        return;
      case 'Delete':
      case 'Backspace':
        if (mod) return; // delete records
        e.preventDefault();
        clearRange();
        return;
      case 'a':
        if (mod) {
          e.preventDefault();
          const first = cellAt(0, 0);
          const last = cellAt(records.length - 1, columns.length - 1);
          if (first && last) tableStore.setState({ cursor: first, anchor: last });
          return;
        }
        break;
    }

    // Typing starts editing (rating cells take a digit directly). Space is the record panel.
    if (e.key.length === 1 && e.key !== ' ' && !mod && !e.altKey) {
      const column = columns[pos.col];
      const record = records[pos.row];
      if (!column || !record) return;
      e.preventDefault();
      e.stopPropagation(); // not a shortcut while the table has focus
      if (column.field.type === 'rating' && /^\d$/.test(e.key)) {
        const n = Number(e.key);
        if (n <= column.field.config.max) setValue(record, column.field, n || undefined);
        return;
      }
      if (isEditable(column.field) && hasEditor(column.field.type))
        startEditing(pos.row, pos.col, e.key);
    }
  };

  // ── Commands ───────────────────────────────────────────────────────────────

  const gridFocused = () => document.activeElement === scrollerRef.current;
  const targetIds = (): Id[] => {
    const { selected: checked, cursor: c } = tableStore.getState();
    if (checked.size) return records.filter((r) => checked.has(r.id)).map((r) => r.id);
    return c ? [c.row] : [];
  };

  const newRecord = () => {
    const id = tryDispatch('createRecord', newRecordInput(collection.id, view, context));
    if (!id) return;
    const primary = columns[0]?.field.id;
    if (primary) {
      // Pinned to the top row until the cursor leaves it, so sorting doesn't move it away.
      tableActions.editNew({ row: id, field: primary });
      virtualizer.scrollToOffset(0);
    }
  };

  useCommandHandlers({
    'record.new': { run: newRecord },
    'record.togglePanel': {
      run: () => {
        tableActions.togglePanel();
      },
      enabled: () => gridFocused() && tableStore.getState().cursor !== null,
    },
    'record.select': {
      run: () => {
        const c = tableStore.getState().cursor;
        if (c) tableActions.toggleSelected(c.row);
      },
      enabled: () => gridFocused() && tableStore.getState().cursor !== null,
    },
    'record.open': {
      run: () => {
        const c = tableStore.getState().cursor;
        if (c) setLocation(recordPath(collection.id, c.row));
      },
      enabled: () => tableStore.getState().cursor !== null,
    },
    'record.duplicate': {
      run: () => {
        duplicateRecords(collection.id, targetIds());
      },
      enabled: () => targetIds().length > 0,
    },
    'record.delete': {
      run: () => {
        onDeleteRecords(targetIds());
      },
      enabled: () => targetIds().length > 0 && tableStore.getState().editing === null,
    },
    'table.fillDown': { run: fillDown, enabled: () => gridFocused() && rect !== null },
  });

  // ── Header ─────────────────────────────────────────────────────────────────

  const headerActions: HeaderActions = {
    edit: (column) => {
      ui.openFieldEditor({ collectionId: collection.id, fieldId: column.field.id });
    },
    sort: (column, dir) => {
      viewDrafts.edit(view.id, { sorts: [{ fieldId: column.field.id, dir }] });
    },
    hide: (column) => {
      tryRun('setViewFields', {
        id: view.id,
        fields: view.fields.map((f) =>
          f.fieldId === column.field.id ? { ...f, hidden: true } : f,
        ),
      });
    },
    remove: (column) => {
      setDeletingField(column.field.id);
    },
    filter: (column) => {
      tableStore.setState({ filterField: column.field.id });
    },
    wrap: (column, on) => {
      tryRun('setViewFields', {
        id: view.id,
        fields: view.fields.map((f) => {
          if (f.fieldId !== column.field.id) return f;
          const rest = { ...f };
          delete rest.wrap;
          return on ? { ...rest, wrap: true } : rest;
        }),
      });
    },
    resize: (column, w, done) => {
      if (!done) {
        setLiveWidths((ws) => ({ ...ws, [column.field.id]: w }));
        return;
      }
      setLiveWidths({});
      tryRun('setViewFields', {
        id: view.id,
        fields: view.fields.map((f) => {
          if (f.fieldId !== column.field.id) return f;
          const rest = { ...f };
          delete rest.width;
          return w > 0 ? { ...rest, width: w } : rest;
        }),
      });
    },
  };

  const reorderColumns = (ids: string[]) => {
    const primary = collection.primaryFieldId;
    const visible = new Set(ids);
    const byId = new Map(view.fields.map((f) => [f.fieldId, f]));
    const ordered = [primary, ...ids].map((id) => byId.get(id)).filter((f) => f !== undefined);
    const rest = view.fields.filter((f) => f.fieldId !== primary && !visible.has(f.fieldId));
    tryRun('setViewFields', { id: view.id, fields: [...ordered, ...rest] });
  };

  if (!doc) return null;

  const allChecked = records.length > 0 && records.every((r) => selected.has(r.id));
  const panelRecord = panelOpen ? cursor?.row : undefined;
  const items = virtualizer.getVirtualItems();

  return (
    <div
      className={clsx(styles.scroller, wrap && styles.wrapped)}
      ref={scrollerRef}
      tabIndex={0}
      role="grid"
      aria-label={`${collection.name}: ${view.name}`}
      aria-rowcount={records.length + 1}
      aria-colcount={columns.length}
      aria-multiselectable
      onKeyDown={onKeyDown}
      onCopy={onCopy}
      onCut={(e) => {
        onCopy(e, true);
      }}
      onPaste={onPaste}
      style={{ ['--row-height' as string]: `${String(rowHeight)}px` }}
    >
      <TableHeader
        columns={columns}
        width={width}
        sorts={view.sorts ?? []}
        allChecked={allChecked}
        someChecked={selected.size > 0}
        onCheckAll={() => {
          tableActions.setSelected(allChecked ? [] : records.map((r) => r.id));
        }}
        onReorder={reorderColumns}
        onAddField={() => {
          const last = columns.at(-1);
          ui.openFieldEditor({
            collectionId: collection.id,
            viewId: view.id,
            ...(last ? { afterFieldId: last.field.id } : {}),
          });
        }}
        actions={headerActions}
      />
      <div className={styles.body} style={{ height: virtualizer.getTotalSize(), width }}>
        {items.map((item) => {
          const row = display.rows[item.index];
          if (!row) return null;
          const top = `translateY(${String(item.start - virtualizer.options.scrollMargin)}px)`;
          if (row.kind === 'group') {
            return (
              <GroupRow
                key={item.key}
                group={row.group}
                collapsed={row.collapsed}
                view={view}
                columns={columns}
                width={width}
                context={context}
                format={format}
                style={{ transform: top, height: groupHeight }}
              />
            );
          }
          const { record, index: recordIndex } = row;
          const inRange = rect !== null && recordIndex >= rect.top && recordIndex <= rect.bottom;
          const isCursorRow = cursor?.row === record.id;
          return (
            <TableRow
              key={item.key}
              record={record}
              index={recordIndex}
              columns={columns}
              width={width}
              cursorCol={
                isCursorRow && rect ? columns.findIndex((c) => c.field.id === cursor.field) : -1
              }
              range={
                inRange && (rect.top !== rect.bottom || rect.left !== rect.right)
                  ? { left: rect.left, right: rect.right }
                  : null
              }
              editing={editing?.row === record.id ? editing : null}
              checked={selected.has(record.id)}
              active={panelRecord === record.id}
              format={format}
              links={links}
              formulas={formulas}
              handlers={handlers}
              style={{
                transform: top,
                ...(wrap ? { minHeight: rowHeight } : { height: rowHeight }),
              }}
              {...(wrap ? { measureRef: virtualizer.measureElement, dataIndex: item.index } : {})}
            />
          );
        })}
      </div>
      <button
        type="button"
        className={styles.newRow}
        style={{ width }}
        onClick={newRecord}
        tabIndex={-1}
      >
        <span className={styles.gutter}>
          <IconPlus size={14} />
        </span>
        <span>New record</span>
      </button>
      {display.rows.length === 0 && <p className={styles.empty}>No records yet.</p>}
      <SummaryRow
        view={view}
        columns={columns}
        width={width}
        records={summaryRecords}
        context={context}
        format={format}
      />
      {deletingField && (
        <DeleteFieldDialog
          fieldId={deletingField}
          onClose={() => {
            setDeletingField(null);
          }}
        />
      )}
    </div>
  );
}
