import { expect, it } from 'vitest';
import { createEmptyDocument } from '@/domain/schema/defaults';
import { toastWithUndo } from './actions';
import { docStore } from './docStore';
import { toastStore } from './toastStore';

const add = (name: string) => docStore.getState().dispatch('createCollection', { name });
const names = () => Object.values(docStore.getState().doc!.collections).map((x) => x.name);

it('offers Undo on a toast only while its own change is the latest', () => {
  docStore.getState().load(createEmptyDocument({ appVersion: 'test' }));
  add('One');
  toastWithUndo('Added one');
  const first = toastStore.getState().toasts.at(-1)!;
  add('Two');
  expect(toastStore.getState().toasts.at(-1)).not.toHaveProperty('action');
  first.action!.run();
  expect(names()).toEqual(['One', 'Two']);

  toastWithUndo('Added two');
  toastStore.getState().toasts.at(-1)!.action!.run();
  expect(names()).toEqual(['One']);
});
