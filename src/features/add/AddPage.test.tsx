import { MantineProvider } from '@mantine/core';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { iterateRecords } from '@/domain/model';
import { createEmptyDocument } from '@/domain/schema/defaults';
import type { FieldType, Id } from '@/domain/schema/types';
import { today } from '@/lib/date';
import { docStore } from '@/store/docStore';
import { sessionStore } from '@/store/sessionStore';
import { AddPage } from './AddPage';

const PLACE = 'place=Lady+Jaye,+4523+California+Ave+SW,+Seattle,+WA+98116';
let restaurants: Id;
let cafes: Id;
let fields: Record<string, Id>;

beforeEach(() => {
  localStorage.clear();
  const { load, dispatch } = docStore.getState();
  load(createEmptyDocument({ appVersion: 'test' }));
  const field = (collectionId: Id, name: string, type: FieldType) =>
    dispatch('createField', { collectionId, name, type });
  dispatch('createCollection', { name: 'Books' });
  restaurants = dispatch('createCollection', { name: 'Restaurants' });
  field(restaurants, 'When', 'date');
  field(restaurants, 'Where', 'location');
  cafes = dispatch('createCollection', { name: 'Cafes' });
  fields = {
    date: field(cafes, 'Visited', 'date'),
    city: field(cafes, 'City', 'text'),
    state: field(cafes, 'state', 'text'),
    country: field(cafes, 'Country', 'text'),
    other: field(cafes, 'Mood', 'text'),
  };
  sessionStore.setState({ status: 'ready' });
});

afterEach(() => {
  docStore.getState().unload();
  sessionStore.setState({ status: 'booting' });
  window.location.hash = '';
});

const open = (query: string) => {
  window.location.hash = `#/add?${query}`;
  return render(
    <MantineProvider env="test">
      <AddPage />
    </MantineProvider>,
  );
};
const chosen = () => screen.getByLabelText<HTMLSelectElement>('Collection').value;

it('adds to the collection the link names, filling text fields named after the place', async () => {
  open(`collection=cafes&${PLACE}`);
  expect(chosen()).toBe(cafes);
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => {
    expect([...iterateRecords(docStore.getState().doc!, cafes)]).toHaveLength(1);
  });
  const [record] = iterateRecords(docStore.getState().doc!, cafes);
  const primary = docStore.getState().doc!.collections[cafes]!.primaryFieldId;
  expect(record?.values).toEqual({
    [primary]: 'Lady Jaye',
    [fields.date!]: today(),
    [fields.city!]: 'Seattle',
    [fields.state!]: 'WA',
    [fields.country!]: 'United States',
  });
});

it('guesses the collection when the link names none, and only remembers those choices', async () => {
  const first = open(PLACE);
  expect(chosen()).toBe(restaurants);
  expect(screen.queryByRole('option', { name: 'Books' })).toBeNull();
  first.unmount();

  const named = open(`collection=Cafes&${PLACE}`);
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => {
    expect(window.location.hash).not.toContain('/add');
  });
  named.unmount();
  const second = open(PLACE);
  expect(chosen()).toBe(restaurants);
  second.unmount();

  // A collection that was renamed: say so, and fall back to the guess.
  open(`collection=Diners&${PLACE}`);
  expect(chosen()).toBe(restaurants);
  expect(screen.getByText('There’s no collection named “Diners”.')).toBeInTheDocument();
});
