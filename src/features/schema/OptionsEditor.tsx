import { ActionIcon, Button, TextInput } from '@mantine/core';
import {
  IconPlus,
  IconSortAscendingLetters,
  IconSortDescendingNumbers,
  IconX,
} from '@tabler/icons-react';
import { ColorPicker } from '@/components/ColorPicker/ColorPicker';
import { DragHandle, SortableGroup, SortableProvider } from '@/components/Sortable/Sortable';
import { useSortableItem } from '@/components/Sortable/useSortableItem';
import { collator } from '@/domain/fields/model';
import type { Color } from '@/domain/schema/types';
import { withOption, type OptionDraft } from './options';
import styles from './OptionsEditor.module.scss';

interface OptionsEditorProps {
  options: readonly OptionDraft[];
  onChange: (options: OptionDraft[]) => void;
  /** How many records use each option (shown so deleting one isn't a surprise). */
  usage?: ReadonlyMap<string, number> | undefined;
  /** An option typed but not added yet; the form adds it when it's saved. */
  newName: string;
  onNewName: (name: string) => void;
}

/** The options of a select field: rename, recolor, reorder by dragging, add and remove. */
export function OptionsEditor({
  options,
  onChange,
  usage,
  newName,
  onNewName,
}: OptionsEditorProps) {
  const taken = options.some((o) => o.name.toLowerCase() === newName.trim().toLowerCase());
  const add = () => {
    if (!newName.trim() || taken) return;
    onChange(withOption(options, newName));
    onNewName('');
  };
  const sortByName = () => {
    onChange([...options].sort((a, b) => collator.compare(a.name, b.name)));
  };
  const sortByCount = () => {
    const count = (o: OptionDraft) => usage?.get(o.id) ?? 0;
    // Stable: options used equally often keep their current order.
    onChange([...options].sort((a, b) => count(b) - count(a)));
  };
  const update = (id: string, patch: Partial<OptionDraft>) => {
    onChange(options.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  };

  return (
    <div className={styles.root}>
      <SortableProvider
        onReorder={(_group, ids) => {
          onChange(
            ids.map((id) => options.find((o) => o.id === id)).filter((o) => o !== undefined),
          );
        }}
      >
        <SortableGroup ids={options.map((o) => o.id)}>
          {options.map((option) => (
            <OptionRow
              key={option.id}
              option={option}
              used={usage?.get(option.id) ?? 0}
              onRename={(name) => {
                update(option.id, { name });
              }}
              onColor={(color) => {
                update(option.id, { color });
              }}
              onRemove={() => {
                onChange(options.filter((o) => o.id !== option.id));
              }}
            />
          ))}
        </SortableGroup>
      </SortableProvider>
      {options.length > 1 && (
        <div className={styles.sortRow}>
          <Button
            size="compact-xs"
            variant="subtle"
            color="gray"
            leftSection={<IconSortAscendingLetters size={13} />}
            onClick={sortByName}
          >
            Sort A–Z
          </Button>
          {usage && (
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              leftSection={<IconSortDescendingNumbers size={13} />}
              onClick={sortByCount}
            >
              Sort by count
            </Button>
          )}
        </div>
      )}
      <div className={styles.addRow}>
        <TextInput
          size="xs"
          className={styles.addInput}
          placeholder="Add an option"
          aria-label="New option name"
          value={newName}
          error={taken}
          onChange={(e) => {
            onNewName(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              add();
            }
          }}
        />
        <ActionIcon aria-label="Add option" onClick={add} disabled={!newName.trim() || taken}>
          <IconPlus size={14} />
        </ActionIcon>
      </div>
    </div>
  );
}

interface OptionRowProps {
  option: OptionDraft;
  used: number;
  onRename: (name: string) => void;
  onColor: (color: Color) => void;
  onRemove: () => void;
}

function OptionRow({ option, used, onRename, onColor, onRemove }: OptionRowProps) {
  const { setNodeRef, style, handle } = useSortableItem(option.id, 'options');
  return (
    <div ref={setNodeRef} style={style} className={styles.row}>
      <DragHandle handle={handle} label={`Move ${option.name}`} />
      <ColorPicker value={option.color} onChange={onColor} label={`Color of ${option.name}`} />
      <TextInput
        size="xs"
        variant="unstyled"
        className={styles.name}
        aria-label="Option name"
        value={option.name}
        error={!option.name.trim()}
        onChange={(e) => {
          onRename(e.currentTarget.value);
        }}
        style={{ '--chip-bg': `var(--os-${option.color}-bg)` }}
      />
      {used > 0 && (
        <span className={styles.used} title={`Used by ${String(used)} records`}>
          {used}
        </span>
      )}
      <ActionIcon
        color="gray"
        aria-label={`Remove ${option.name}`}
        title={used > 0 ? `Remove (clears it from ${String(used)} records)` : 'Remove'}
        onClick={onRemove}
      >
        <IconX size={14} />
      </ActionIcon>
    </div>
  );
}
