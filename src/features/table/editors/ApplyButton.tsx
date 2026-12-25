import { Button } from '@mantine/core';
import styles from './Editors.module.scss';

interface ApplyButtonProps {
  /** Nothing is entered: applying clears the field. */
  blank: boolean;
  disabled?: boolean;
  onApply: () => void;
}

/** Applies what an editor holds, where closing it doesn't save (`saveOnClose` false). */
export function ApplyButton({ blank, disabled = false, onApply }: ApplyButtonProps) {
  return (
    <div className={styles.apply}>
      <Button
        size="xs"
        variant={blank ? 'default' : 'filled'}
        disabled={disabled}
        onClick={onApply}
      >
        {blank ? 'Clear field' : 'Set field'}
      </Button>
    </div>
  );
}
