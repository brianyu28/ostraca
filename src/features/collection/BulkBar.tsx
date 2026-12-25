import { Button, Group, Menu } from '@mantine/core';
import { Modal } from '@/components/Modal/Modal';
import { IconChevronDown, IconCopy, IconPencil, IconTrash, IconX } from '@tabler/icons-react';
import { useState, type ReactNode } from 'react';
import { FieldTypeIcon } from '@/components/FieldTypeIcon/FieldTypeIcon';
import type { Field, Id } from '@/domain/schema/types';
import { collectionFields } from '@/domain/views/repair';
import { useFormatContext } from '@/hooks/useFormatContext';
import { useParseContext } from '@/hooks/useParseContext';
import { pluralize } from '@/lib/format';
import { toastWithUndo, tryRun } from '@/store/actions';
import { useDocStore } from '@/store/docStore';
import { deleteRecords, duplicateRecords } from '@/features/record/recordActions';
import { ValueEditor } from '@/features/table/editors/ValueEditor';
import type { EditorChange } from '@/features/table/editors/types';
import { isEditable } from '@/features/table/selection';
import { tableActions } from '@/features/table/tableStore';
import styles from './CollectionPage.module.scss';

interface BulkBarProps {
  collectionId: Id;
  ids: readonly Id[];
}

/** Actions for the checked rows: set a field, duplicate, delete. */
export function BulkBar({ collectionId, ids }: BulkBarProps) {
  const fieldsMap = useDocStore((s) => s.doc?.fields);
  const settings = useDocStore((s) => s.doc?.settings);
  const format = useFormatContext();
  const parse = useParseContext();
  const [setting, setSetting] = useState<Field | null>(null);
  if (!fieldsMap || !settings) return null;
  const fields = collectionFields(fieldsMap, collectionId).filter(isEditable);
  const count = pluralize(ids.length, 'record');

  const apply = (field: Field, change: EditorChange | null) => {
    setSetting(null);
    if (!change) return;
    let ok = false;
    let cleared = false;
    if (change.kind === 'value' || change.kind === 'links') {
      const value = change.kind === 'value' ? change.value : change.ids;
      cleared =
        field.type !== 'checkbox' &&
        (value === undefined || (Array.isArray(value) && value.length === 0));
      ok = tryRun('setFieldValue', { collectionId, ids, fieldId: field.id, value });
    } else if (change.kind === 'createOption') {
      const { name, ids: optionIds } = change;
      ok = tryRun('pickNewOption', { collectionId, ids, fieldId: field.id, name, optionIds });
    }
    if (ok) toastWithUndo(`${cleared ? 'Cleared' : 'Set'} “${field.name}” on ${count}`);
  };

  return (
    <div className={styles.bulk}>
      <span className={styles.bulkCount}>{ids.length} selected</span>
      <Menu position="bottom-start" withinPortal>
        <Menu.Target>
          <Button
            size="xs"
            variant="default"
            leftSection={<IconPencil size={14} />}
            rightSection={<IconChevronDown size={12} />}
          >
            Set field
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          {fields.map((f) => (
            <Menu.Item
              key={f.id}
              leftSection={<FieldTypeIcon type={f.type} />}
              onClick={() => {
                setSetting(f);
              }}
            >
              {f.name}
            </Menu.Item>
          ))}
        </Menu.Dropdown>
      </Menu>
      <Button
        size="xs"
        variant="default"
        leftSection={<IconCopy size={14} />}
        onClick={() => {
          if (duplicateRecords(collectionId, ids).length) tableActions.setSelected([]);
        }}
      >
        Duplicate
      </Button>
      <Button
        size="xs"
        variant="default"
        color="red"
        leftSection={<IconTrash size={14} />}
        onClick={() => {
          if (deleteRecords(collectionId, ids)) tableActions.setSelected([]);
        }}
      >
        Delete
      </Button>
      <Button
        size="xs"
        variant="subtle"
        color="gray"
        leftSection={<IconX size={14} />}
        onClick={() => {
          tableActions.setSelected([]);
        }}
      >
        Clear
      </Button>
      <Modal
        opened={setting !== null}
        onClose={() => {
          setSetting(null);
        }}
        title={setting ? `Set “${setting.name}” on ${count}` : ''}
        size="sm"
      >
        {setting?.type === 'checkbox' ? (
          <Group>
            <Button
              onClick={() => {
                apply(setting, { kind: 'value', value: true });
              }}
            >
              Checked
            </Button>
            <Button
              variant="default"
              onClick={() => {
                apply(setting, { kind: 'value', value: undefined });
              }}
            >
              Unchecked
            </Button>
          </Group>
        ) : (
          setting && (
            <BulkEditor key={setting.id}>
              <ValueEditor
                field={setting}
                value={undefined}
                variant="panel"
                saveOnClose={false}
                format={format}
                parse={parse}
                settings={settings}
                onCommit={(change) => {
                  apply(setting, change);
                }}
                onCancel={() => {
                  setSetting(null);
                }}
              />
            </BulkEditor>
          )
        )}
      </Modal>
    </div>
  );
}

/**
 * Holds the dialog's editor and gives it the focus: the dialog focuses this element when it
 * opens, which mounts the editor (it takes the focus itself, also when it opens a popover
 * outside the dialog). Focus that lands here again goes back to where it was.
 */
function BulkEditor({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  return (
    <div
      className={styles.bulkEditor}
      tabIndex={-1}
      data-autofocus
      onFocus={(e) => {
        if (e.target !== e.currentTarget) return;
        if (!ready) setReady(true);
        else if (e.relatedTarget instanceof HTMLElement) e.relatedTarget.focus();
      }}
    >
      {ready && children}
    </div>
  );
}
