import { NumberInput } from '@mantine/core';
import { LIMITS } from '@/domain/schema/limits';
import styles from './ViewToolbar.module.scss';

/** How many days, weeks… a date condition spans: a whole number from 1. */
export function AmountInput({
  value,
  onChange,
}: {
  value: number;
  onChange: (amount: number) => void;
}) {
  return (
    <NumberInput
      size="xs"
      className={styles.amount}
      aria-label="Amount"
      min={1}
      max={LIMITS.rollingAmount}
      allowDecimal={false}
      allowNegative={false}
      clampBehavior="strict"
      value={value}
      onChange={(n) => {
        if (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= LIMITS.rollingAmount)
          onChange(n);
      }}
    />
  );
}
