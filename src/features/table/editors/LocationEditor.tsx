import { Button, Popover, TextInput } from '@mantine/core';
import { clsx } from 'clsx';
import { useState } from 'react';
import { LOCATION_PART_LABELS, LOCATION_PARTS, locationText } from '@/domain/fields/types/other';
import { LIMITS } from '@/domain/schema/limits';
import type { FieldOf, LocationPart, LocationValue } from '@/domain/schema/types';
import { useEditorSession } from './useEditorSession';
import type { EditorChange, EditorProps } from './types';
import styles from './Editors.module.scss';

/** A structured location: one input per part the field uses. Enter saves. */
export function LocationEditor(props: EditorProps<FieldOf<'location'>>) {
  const { field, value, initial, variant, onCommit, onCancel } = props;
  const parts = field.config.parts;
  const original = (value ?? {}) as LocationValue;
  // Parts of the value the field no longer uses aren't in the form, so they stay as they are.
  const hidden: LocationValue = Object.fromEntries(
    LOCATION_PARTS.filter((p) => !parts.includes(p) && original[p]).map((p) => [p, original[p]]),
  );
  const [draft, setDraft] = useState<LocationValue>(() => ({
    ...hidden,
    ...(initial !== undefined
      ? { [parts[0] ?? 'name']: initial }
      : Object.fromEntries(parts.map((p) => [p, original[p] ?? '']))),
  }));
  const changed = parts.some((p) => (draft[p] ?? '').trim() !== (original[p] ?? ''));
  // The coordinates were of the previous place, so a change drops them.
  const change: EditorChange | null = changed ? { kind: 'value', value: draft } : null;
  const session = useEditorSession(change, onCommit, onCancel, props.saveOnClose);
  const set = (part: LocationPart, text: string) => {
    setDraft((d) => ({ ...d, [part]: text }));
  };
  // Where saving is explicit, saving nothing clears the field.
  const clearing = props.saveOnClose === false && !locationText(draft).trim();
  return (
    <Popover
      opened
      position="bottom-start"
      offset={2}
      withinPortal
      trapFocus={false}
      // Outside the table, stay shown when iOS scrolls the page to clear the on-screen keyboard.
      hideDetached={variant === 'cell'}
      shadow="md"
      closeOnEscape={false}
      onDismiss={() => {
        session.clickAway();
      }}
    >
      <Popover.Target>
        <div className={clsx(styles.anchor, variant === 'cell' && styles.cellAnchor)}>
          {locationText(draft)}
        </div>
      </Popover.Target>
      <Popover.Dropdown className={clsx(styles.dropdown, styles.formDropdown)}>
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault();
            session.commit(clearing ? { kind: 'value', value: undefined } : change);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              session.cancel();
            }
          }}
        >
          {parts.map((part, i) => (
            <TextInput
              key={part}
              size="xs"
              label={LOCATION_PART_LABELS[part]}
              value={draft[part] ?? ''}
              maxLength={
                part === 'name' || part === 'address' ? LIMITS.locationLine : LIMITS.locationPart
              }
              autoFocus={i === 0}
              onChange={(e) => {
                set(part, e.currentTarget.value);
              }}
            />
          ))}
          <div className={styles.formActions}>
            <Button
              size="xs"
              variant="default"
              onClick={() => {
                session.cancel();
              }}
            >
              Cancel
            </Button>
            <Button size="xs" type="submit">
              {clearing ? 'Clear field' : 'Save'}
            </Button>
          </div>
        </form>
      </Popover.Dropdown>
    </Popover>
  );
}
