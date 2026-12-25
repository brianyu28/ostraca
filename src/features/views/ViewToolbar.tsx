import { ActionIcon, Button, CloseButton, Popover, TextInput } from '@mantine/core';
import {
  IconArrowsSort,
  IconCalendar,
  IconFilter,
  IconLayoutKanban,
  IconLayoutRows,
  IconSearch,
} from '@tabler/icons-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import { collectionPath } from '@/app/routes';
import type { Collection, Field, View } from '@/domain/schema/types';
import { countConditions } from '@/domain/views/filter';
import { FieldsMenu } from '@/features/collection/FieldsMenu';
import { tableStore, useTable } from '@/features/table/tableStore';
import { useCommandHandlers } from '@/keyboard/useCommandHandlers';
import { viewDrafts } from '@/store/viewDraftStore';
import { DraftActions } from './DraftActions';
import { FilterEditor } from './FilterEditor';
import { GroupEditor } from './GroupEditor';
import { LayoutOptions } from './LayoutOptions';
import { SortEditor } from './SortEditor';
import styles from './ViewToolbar.module.scss';

type Panel = 'filter' | 'sort' | 'group' | 'fields' | 'layout';

interface ViewToolbarProps {
  collection: Collection;
  /** The view as shown (with unsaved filter, sort and group changes). */
  view: View;
  /** Whether the filter, sorts or grouping differ from the saved view. */
  drafted: boolean;
  fields: readonly Field[];
  /** Icon-only buttons (phones). */
  compact?: boolean;
}

const GROUPABLE = (f: Field) => f.type !== 'formula' && f.type !== 'richText';

/** Filter, Sort, Group, Fields and search for the current view. */
export function ViewToolbar({
  collection,
  view,
  drafted,
  fields,
  compact = false,
}: ViewToolbarProps) {
  const [open, setOpen] = useState<Panel | null>(null);
  const [, navigate] = useLocation();
  const search = useTable((s) => s.search);
  const [searching, setSearching] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  // A column header asked to filter on its field: open the filter with a condition on it.
  const [adding, setAdding] = useState<Field | null>(null);
  useEffect(
    () =>
      tableStore.subscribe(({ filterField }) => {
        if (filterField === null) return;
        tableStore.setState({ filterField: null });
        const field = fields.find((f) => f.id === filterField);
        if (!field) return;
        setAdding(field);
        setOpen('filter');
      }),
    [fields],
  );
  const toggle = (panel: Panel) => {
    setOpen((p) => (p === panel ? null : panel));
    setAdding(null);
  };
  const showSearch = () => {
    setSearching(true);
    requestAnimationFrame(() => searchRef.current?.select());
  };
  useCommandHandlers({
    'view.filter': {
      run: () => {
        toggle('filter');
      },
    },
    'view.sort': {
      run: () => {
        toggle('sort');
      },
    },
    'view.group': {
      run: () => {
        toggle('group');
      },
    },
    'view.fields': {
      run: () => {
        toggle('fields');
      },
    },
    'view.search': { run: showSearch },
    'view.saveChanges': {
      run: () => {
        viewDrafts.save(view.id);
      },
      enabled: () => drafted,
    },
    'view.saveAsNew': {
      run: () => {
        const id = viewDrafts.saveAsNew(view.id);
        if (id) navigate(collectionPath(collection.id, id));
      },
      enabled: () => drafted,
    },
    'view.discardChanges': {
      run: () => {
        viewDrafts.discard(view.id);
      },
      enabled: () => drafted,
    },
  });

  const filterCount = countConditions(view.filter);
  const sortCount = view.sorts?.length ?? 0;
  const groupField = view.group ? fields.find((f) => f.id === view.group?.fieldId) : undefined;

  const panel = (id: Panel, button: ReactNode, content: ReactNode, width?: number) => (
    <Popover
      opened={open === id}
      onChange={(o) => {
        setOpen(o ? id : null);
        if (!o) setAdding(null);
      }}
      position="bottom-end"
      shadow="md"
      withinPortal
      // Stay shown when iOS scrolls the page to clear the on-screen keyboard.
      hideDetached={false}
      {...(width ? { width } : {})}
    >
      <Popover.Target>{button}</Popover.Target>
      <Popover.Dropdown className={styles.dropdown}>{open === id && content}</Popover.Dropdown>
    </Popover>
  );

  const toolButton = (id: Panel, icon: ReactNode, label: string, count: number | string) =>
    compact ? (
      <ActionIcon
        variant={count ? 'light' : 'subtle'}
        color={count ? 'accent' : 'gray'}
        size="md"
        aria-label={count ? `${label} (${String(count)})` : label}
        onClick={() => {
          toggle(id);
        }}
      >
        {icon}
      </ActionIcon>
    ) : (
      <Button
        size="xs"
        variant={count ? 'light' : 'subtle'}
        color="gray"
        leftSection={icon}
        onClick={() => {
          toggle(id);
        }}
      >
        {label}
        {count ? <span className={styles.count}>{count}</span> : null}
      </Button>
    );

  return (
    <div className={styles.root}>
      {drafted && <DraftActions compact={compact} />}
      {panel(
        'filter',
        toolButton('filter', <IconFilter size={14} />, 'Filter', filterCount),
        <FilterEditor key={adding?.id} view={view} fields={fields} adding={adding} />,
      )}
      {panel(
        'sort',
        toolButton('sort', <IconArrowsSort size={14} />, 'Sort', sortCount),
        <SortEditor view={view} fields={fields} />,
      )}
      {view.layout === 'table' ? (
        <>
          {panel(
            'group',
            toolButton(
              'group',
              <IconLayoutRows size={14} />,
              'Group',
              groupField ? groupField.name : 0,
            ),
            <GroupEditor view={view} fields={fields.filter(GROUPABLE)} />,
            260,
          )}
          <FieldsMenu
            collection={collection}
            view={view}
            compact={compact}
            opened={open === 'fields'}
            onChange={(o) => {
              setOpen(o ? 'fields' : null);
            }}
          />
        </>
      ) : (
        panel(
          'layout',
          toolButton(
            'layout',
            view.layout === 'board' ? <IconLayoutKanban size={14} /> : <IconCalendar size={14} />,
            view.layout === 'board' ? 'Board' : 'Calendar',
            0,
          ),
          <LayoutOptions collection={collection} view={view} fields={fields} />,
          280,
        )
      )}
      {searching || search ? (
        <TextInput
          ref={searchRef}
          size="xs"
          className={styles.search}
          placeholder="Search"
          aria-label="Search this view"
          autoFocus
          leftSection={<IconSearch size={14} />}
          rightSection={
            <CloseButton
              size="xs"
              aria-label="Clear search"
              onClick={() => {
                tableStore.setState({ search: '' });
                setSearching(false);
              }}
            />
          }
          value={search}
          onChange={(e) => {
            tableStore.setState({ search: e.currentTarget.value });
          }}
          onBlur={() => {
            if (!search) setSearching(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              tableStore.setState({ search: '' });
              setSearching(false);
            }
          }}
        />
      ) : (
        <ActionIcon
          variant="subtle"
          color="gray"
          aria-label="Search this view"
          title="Search (⌘F)"
          onClick={showSearch}
        >
          <IconSearch size={15} />
        </ActionIcon>
      )}
    </div>
  );
}
