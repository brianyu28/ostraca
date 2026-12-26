import { Button, NativeSelect, TextInput } from '@mantine/core';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { recordPath } from '@/app/routes';
import { LOCATION_PART_LABELS } from '@/domain/fields/types/other';
import type { DocModel } from '@/domain/model';
import {
  namedTarget,
  offeredTargets,
  placeTargets,
  placeValues,
  preferredTarget,
  targetParts,
} from '@/domain/place';
import { LIMITS } from '@/domain/schema/limits';
import type { Id, LocationValue } from '@/domain/schema/types';
import { today } from '@/lib/date';
import { tryDispatch } from '@/store/actions';
import { selectIsDirty, useDocStore } from '@/store/docStore';
import { session, sessionStore, useSession } from '@/store/sessionStore';
import { toast } from '@/store/toastStore';
import styles from './AddPage.module.scss';

/** The collection last added to on this device, by a link that didn't name one. */
const LAST_COLLECTION_KEY = 'ostraca:add-collection';

/** Checks and adds a shared place. A file in Dropbox is saved too, so other devices get it. */
export function AddForm({
  doc,
  place,
  collectionName,
}: {
  doc: DocModel;
  place: LocationValue;
  /** The collection the link names, if any. */
  collectionName: string;
}) {
  const [, navigate] = useLocation();
  const inDropbox = useSession((s) => s.source?.kind === 'dropbox');
  const otherEdits = useDocStore(selectIsDirty);
  const all = placeTargets(doc);
  const named = namedTarget(all, collectionName);
  const targets = offeredTargets(all, named);
  const [collectionId, setCollectionId] = useState(
    () =>
      (named ?? preferredTarget(targets, localStorage.getItem(LAST_COLLECTION_KEY)))?.collection
        .id ?? '',
  );
  const [title, setTitle] = useState(place.name ?? '');
  const [date, setDate] = useState<string>(today);
  const [location, setLocation] = useState(place);
  const [busy, setBusy] = useState(false);

  const target = targets.find((t) => t.collection.id === collectionId);
  if (!target) {
    return (
      <>
        <h2 className={styles.title}>{place.name ?? 'Add a place'}</h2>
        <p className={styles.lede}>This file has no collection to add places to.</p>
      </>
    );
  }
  const { collection, date: dateField } = target;

  const add = async () => {
    // Start from the latest version, so this doesn't clash with a save from another device.
    if (inDropbox) await session.checkForChanges();
    if (sessionStore.getState().conflict) return; // its dialog is open: add once that's settled
    const values: Record<Id, unknown> = {
      ...placeValues(target, location),
      [collection.primaryFieldId]: title,
    };
    if (dateField && date)
      values[dateField.id] = dateField.type === 'date' ? date : { start: date };
    const id = tryDispatch('createRecord', { collectionId, values });
    if (id === undefined) return;
    if (!named) localStorage.setItem(LAST_COLLECTION_KEY, collectionId);
    const saved = inDropbox && (await session.save());
    // Replaces the link, so going back or reloading doesn't offer to add the place again.
    navigate(recordPath(collectionId, id), { replace: true });
    toast(
      saved
        ? `Added to ${collection.name} and saved to Dropbox.`
        : `Added to ${collection.name}. Not saved to your file yet.`,
    );
  };

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        void add().finally(() => {
          setBusy(false);
        });
      }}
    >
      <NativeSelect
        label="Collection"
        // A renamed collection shouldn't quietly send places somewhere else.
        description={
          collectionName && !named ? `There’s no collection named “${collectionName}”.` : undefined
        }
        value={collectionId}
        data={targets.map((t) => ({ value: t.collection.id, label: t.collection.name }))}
        onChange={(e) => {
          setCollectionId(e.currentTarget.value);
        }}
      />
      <TextInput
        label={doc.fields[collection.primaryFieldId]?.name ?? 'Title'}
        value={title}
        maxLength={LIMITS.locationLine}
        required
        onChange={(e) => {
          setTitle(e.currentTarget.value);
        }}
      />
      {dateField && (
        <TextInput
          type="date"
          label={dateField.name}
          value={date}
          onChange={(e) => {
            setDate(e.currentTarget.value);
          }}
        />
      )}
      {targetParts(target).map((part) => (
        <TextInput
          key={part}
          label={
            target.texts.find((t) => t.part === part)?.field.name ?? LOCATION_PART_LABELS[part]
          }
          value={location[part] ?? ''}
          maxLength={
            part === 'name' || part === 'address' ? LIMITS.locationLine : LIMITS.locationPart
          }
          onChange={(e) => {
            const text = e.currentTarget.value;
            setLocation((l) => ({ ...l, [part]: text }));
          }}
        />
      ))}
      <Button type="submit" size="sm" loading={busy} disabled={!title.trim()}>
        {inDropbox ? 'Add and save' : 'Add'}
      </Button>
      {inDropbox && otherEdits && (
        <p className={styles.hint}>Your other unsaved changes will be saved too.</p>
      )}
    </form>
  );
}
