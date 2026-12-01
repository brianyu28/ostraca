import { ActionIcon, Button, Menu } from '@mantine/core';
import { IconCopyPlus, IconDeviceFloppy, IconFilterEdit, IconRestore } from '@tabler/icons-react';
import { runCommand } from '@/keyboard/registry';
import styles from './ViewToolbar.module.scss';

interface DraftActionsProps {
  /** One icon with a menu (phones, short screens) instead of buttons. */
  compact?: boolean;
}

/**
 * Save or discard the filter, sort and group changes shown in the view. Wide screens get a Save
 * button with a menu and a Discard button; narrow ones a single icon with a menu.
 */
export function DraftActions({ compact = false }: DraftActionsProps) {
  const items = (
    <>
      <Menu.Item
        leftSection={<IconDeviceFloppy size={14} />}
        onClick={() => {
          runCommand('view.saveChanges');
        }}
      >
        Save to view
      </Menu.Item>
      <Menu.Item
        leftSection={<IconCopyPlus size={14} />}
        onClick={() => {
          runCommand('view.saveAsNew');
        }}
      >
        Save as new view
      </Menu.Item>
      {compact && (
        <Menu.Item
          leftSection={<IconRestore size={14} />}
          onClick={() => {
            runCommand('view.discardChanges');
          }}
        >
          Discard changes
        </Menu.Item>
      )}
    </>
  );

  if (compact)
    return (
      <Menu position="bottom-end" withinPortal>
        <Menu.Target>
          <ActionIcon
            variant="light"
            color="accent"
            size="md"
            aria-label="Unsaved view changes"
            title="Unsaved filter, sort and group changes"
          >
            <IconFilterEdit size={15} />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>{items}</Menu.Dropdown>
      </Menu>
    );

  return (
    <div className={styles.draft}>
      <Menu position="bottom-end" withinPortal>
        <Menu.Target>
          <Button
            size="compact-xs"
            variant="light"
            color="accent"
            title="Filter, sort and group changes aren't saved to the view"
          >
            Save…
          </Button>
        </Menu.Target>
        <Menu.Dropdown>{items}</Menu.Dropdown>
      </Menu>
      <ActionIcon
        variant="subtle"
        color="gray"
        aria-label="Discard view changes"
        title="Discard filter, sort and group changes"
        onClick={() => {
          runCommand('view.discardChanges');
        }}
      >
        <IconRestore size={15} />
      </ActionIcon>
      <span className={styles.divider} aria-hidden />
    </div>
  );
}
