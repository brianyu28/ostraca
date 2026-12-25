/** Checks filter operands against what the file format can hold (see `LIMITS`). */
import { LIMITS } from '../schema/limits';
import type { FilterGroup, Operand } from '../schema/types';

const AMOUNT = `Relative dates in a filter need a whole number from 1 to ${LIMITS.rollingAmount.toLocaleString('en-US')}.`;

function operandProblem(value: Operand | undefined): string | undefined {
  if (typeof value === 'string' && value.length > LIMITS.filterText)
    return `Filter text can be up to ${LIMITS.filterText.toLocaleString('en-US')} characters.`;
  const numbers = typeof value === 'number' ? [value] : Array.isArray(value) ? value : [];
  if (numbers.some((n) => typeof n === 'number' && !Number.isFinite(n)))
    return 'That isn’t a number a filter can use.';
  if (typeof value !== 'object' || Array.isArray(value)) return undefined;
  if (value.kind === 'rolling') {
    const { amount } = value;
    const valid = Number.isInteger(amount) && amount >= 1 && amount <= LIMITS.rollingAmount;
    return valid ? undefined : AMOUNT;
  }
  if ('offset' in value && !Number.isSafeInteger(value.offset)) return AMOUNT;
  return undefined;
}

/** The first problem that would keep a filter from being saved, as a message. */
export function filterProblem(filter: FilterGroup): string | undefined {
  for (const item of filter.items) {
    const problem = 'items' in item ? filterProblem(item) : operandProblem(item.value);
    if (problem) return problem;
  }
  return undefined;
}
