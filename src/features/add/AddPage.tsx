import { Loader } from '@mantine/core';
import { useMemo } from 'react';
import { useHashLocation } from 'wouter/use-hash-location';
import { collectionFromLink, placeFromLink } from '@/domain/place';
import { useDocStore } from '@/store/docStore';
import { useSession } from '@/store/sessionStore';
import { AddForm } from './AddForm';
import { AddNeedsFile } from './AddNeedsFile';
import styles from './AddPage.module.scss';

/** A draft of a record for a place shared from another app (see `domain/place.ts`). */
export function AddPage() {
  // Read straight from the hash: the router's own location is already decoded.
  const [path] = useHashLocation();
  const status = useSession((s) => s.status);
  const doc = useDocStore((s) => s.doc);
  const query = path.split('?').slice(1).join('?');
  const place = useMemo(() => placeFromLink(query), [query]);

  if (status === 'booting' || status === 'loading') {
    return (
      <div className={styles.center}>
        <Loader size="sm" />
      </div>
    );
  }
  return (
    <div className={styles.root}>
      {doc ? (
        <AddForm key={path} doc={doc} place={place} collectionName={collectionFromLink(query)} />
      ) : (
        <AddNeedsFile place={place} />
      )}
    </div>
  );
}
