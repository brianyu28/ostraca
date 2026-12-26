import { Alert, Button, Stack } from '@mantine/core';
import { IconAlertTriangle, IconBrandDropbox, IconHistory } from '@tabler/icons-react';
import { Link } from 'wouter';
import { useStore } from 'zustand';
import type { LocationValue } from '@/domain/schema/types';
import { displayFileName } from '@/lib/format';
import { connectDropbox, dropboxState } from '@/persistence/adapters/dropbox';
import { session, useSession } from '@/store/sessionStore';
import { toast } from '@/store/toastStore';
import { uiStore } from '@/store/uiStore';
import styles from './AddPage.module.scss';

/**
 * Shown when a place arrives and no file is open. It doesn't offer a new file: someone whose
 * file is in the installed app, which this browser can't see, would end up with two.
 */
export function AddNeedsFile({ place }: { place: LocationValue }) {
  const { connected, appKey } = useStore(dropboxState);
  const recent = useSession((s) => s.recent);
  const loadError = useSession((s) => s.loadError);
  const movedToOtherTab = useSession((s) => s.movedToOtherTab);
  // Another place was shared after this one, and its tab took the file.
  if (movedToOtherTab) {
    return (
      <>
        <h2 className={styles.title}>{place.name ?? 'Add a place'}</h2>
        <p className={styles.lede}>
          {displayFileName(movedToOtherTab)} is now open in another tab. You can close this one.
        </p>
      </>
    );
  }
  const canReopen = connected && recent?.source.kind === 'dropbox';
  return (
    <>
      <h2 className={styles.title}>{place.name ?? 'Add a place'}</h2>
      <p className={styles.lede}>
        {connected
          ? 'Open your file to add this place to it.'
          : 'Connect Dropbox in this browser to add this place to your file.'}
      </p>
      {loadError && (
        <Alert color="red" variant="light" mb="md" icon={<IconAlertTriangle size={16} />}>
          {loadError.message}
        </Alert>
      )}
      <Stack gap="xs">
        {canReopen && (
          <Button
            size="sm"
            leftSection={<IconHistory size={16} />}
            onClick={() => void session.reopenRecent()}
          >
            Reopen {displayFileName(recent.source.name)}
          </Button>
        )}
        {connected ? (
          <Button
            size="sm"
            variant={canReopen ? 'default' : 'filled'}
            leftSection={<IconBrandDropbox size={16} />}
            onClick={() => {
              uiStore.setState({ dropboxDialog: 'open' });
            }}
          >
            Open from Dropbox…
          </Button>
        ) : appKey ? (
          <Button
            size="sm"
            leftSection={<IconBrandDropbox size={16} />}
            onClick={() => {
              // Signing in comes back to this page, with the place still in its address.
              connectDropbox().catch((err: unknown) => {
                toast(err instanceof Error ? err.message : String(err), { kind: 'error' });
              });
            }}
          >
            Connect Dropbox…
          </Button>
        ) : (
          <Button component={Link} href="/settings/storage" size="sm">
            Storage settings
          </Button>
        )}
      </Stack>
    </>
  );
}
