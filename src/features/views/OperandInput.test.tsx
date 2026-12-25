import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { OperandKind } from '@/domain/fields/operators';
import type { Field } from '@/domain/schema/types';
import { OperandInput } from './OperandInput';

function renderInput(kind: OperandKind, value: unknown) {
  const onChange = vi.fn();
  const field = { id: 'f', type: 'number', config: { style: 'plain' } } as unknown as Field;
  render(
    <MantineProvider env="test">
      <OperandInput field={field} kind={kind} value={value} onChange={onChange} />
    </MantineProvider>,
  );
  return onChange;
}

it('only gives whole amounts the file can hold', async () => {
  const onChange = renderInput('dateRange', {
    kind: 'rolling',
    direction: 'past',
    amount: 7,
    unit: 'day',
    includeToday: true,
  });
  await userEvent.type(screen.getByLabelText('Amount'), '.5');
  await userEvent.type(screen.getByLabelText('Amount'), '99999');
  const amounts = onChange.mock.calls.map(([v]) => (v as { amount: number }).amount);
  expect(amounts.length).toBeGreaterThan(0);
  expect(amounts.every((n) => Number.isInteger(n) && n <= 10_000)).toBe(true);
});

it('keeps both ends of a number range while one is retyped', async () => {
  const onChange = renderInput('numberRange', [200, 300]);
  const [, to] = screen.getAllByLabelText('Number');
  if (!to) throw new Error('no second input');
  await userEvent.clear(to);
  expect(onChange).toHaveBeenLastCalledWith(undefined);
  await userEvent.type(to, '500');
  expect(onChange).toHaveBeenLastCalledWith([200, 500]);
});
