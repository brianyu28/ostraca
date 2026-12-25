import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { getRecord } from '@/domain/model';
import { createEmptyDocument } from '@/domain/schema/defaults';
import { docStore } from '@/store/docStore';
import { commitPendingEdits } from '@/store/pendingEdits';
import { BulkBar } from './BulkBar';

afterEach(() => {
  docStore.getState().unload();
});

it('sets a field on many records only when asked to, not when dismissed', async () => {
  const { load, dispatch } = docStore.getState();
  load(createEmptyDocument({ appVersion: 'test' }));
  const collectionId = dispatch('createCollection', { name: 'Books' });
  const tags = dispatch('createField', {
    collectionId,
    name: 'Tags',
    type: 'multiSelect',
    config: { options: [{ name: 'One' }, { name: 'Two' }] },
  });
  const id = dispatch('createRecord', { collectionId });
  const value = () => getRecord(docStore.getState().doc!, collectionId, id)?.values[tags];
  render(
    <MantineProvider env="test">
      <BulkBar collectionId={collectionId} ids={[id]} />
    </MantineProvider>,
  );
  const pick = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Set field' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Tags' }));
    const input = await screen.findByLabelText('Tags options');
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Two' }));
    return input;
  };
  const closed = () =>
    waitFor(() => {
      expect(screen.queryByLabelText('Tags options')).toBeNull();
    });

  await userEvent.type(await pick(), '{Escape}');
  await closed();
  await pick();
  commitPendingEdits();
  await userEvent.click(document.querySelector('.mantine-Modal-close')!);
  await closed();
  expect(value()).toBeUndefined();

  await pick();
  await userEvent.click(screen.getAllByRole('button', { name: 'Set field' }).at(-1)!);
  expect(value()).toHaveLength(1);
});
