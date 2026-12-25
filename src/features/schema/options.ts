import { COLORS } from '@/domain/fields/colors';
import type { SelectOption } from '@/domain/schema/types';
import { newId } from '@/lib/id';

/** An option being edited: `order` is assigned from the list position on save. */
export type OptionDraft = Pick<SelectOption, 'id' | 'name' | 'color'>;

/** The options with a new one at the end, in the next color. */
export function withOption(options: readonly OptionDraft[], name: string): OptionDraft[] {
  const color = COLORS[(options.length + 1) % COLORS.length] ?? 'gray';
  return [...options, { id: newId('option'), name: name.trim(), color }];
}
