import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { RAW_FORMAT } from '@/domain/fields/model';
import { DEFAULT_SETTINGS } from '@/domain/schema/defaults';
import type { FieldOf } from '@/domain/schema/types';
import { LocationEditor } from './LocationEditor';

it('saves the parts on screen, without the coordinates of the place it replaces', async () => {
  const onCommit = vi.fn();
  render(
    <MantineProvider env="test">
      <LocationEditor
        field={
          {
            id: 'f',
            name: 'Where',
            type: 'location',
            config: { parts: ['city', 'region'] },
          } as unknown as FieldOf<'location'>
        }
        value={{ address: '1 Main St', city: 'Portland', region: 'OR', lat: 45, lng: -122 }}
        initial="Z"
        variant="cell"
        format={RAW_FORMAT}
        parse={{ locale: 'en-US', today: '2026-01-01' }}
        settings={DEFAULT_SETTINGS}
        onCommit={onCommit}
        onCancel={vi.fn()}
      />
    </MantineProvider>,
  );
  await userEvent.type(screen.getByLabelText('City'), 'ebra{Enter}');
  // The address isn't in the form, so it stays.
  const value = { address: '1 Main St', city: 'Zebra' };
  expect(onCommit).toHaveBeenCalledWith({ kind: 'value', value }, null);
});
