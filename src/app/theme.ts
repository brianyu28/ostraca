import { createTheme, type MantineColorsTuple } from '@mantine/core';
import { floatingPadding } from './safeArea';
import classes from './theme.module.scss';

// Terracotta accent, after the fired-clay shards (ostraka) the app is named for.
// Shade 6 (light) and 3 (dark) match --os-accent and pass 4.5:1 on their backgrounds.
const accent: MantineColorsTuple = [
  '#fdf1ec',
  '#f9e0d4',
  '#f2c0a8',
  '#ec9a72',
  '#e47f52',
  '#cf643a',
  '#a8492a',
  '#8c3d23',
  '#70311c',
  '#552514',
];

/** The parts of floating-ui's `size` middleware state used here. */
interface SizeState {
  availableHeight: number;
  elements: { floating: HTMLElement };
}

/** Whether the main input is a finger (so an on-screen keyboard may cover the page). */
function coarsePointer(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
}

/**
 * Compact Mantine theme: small default control sizes and a tight spacing scale,
 * tuned for information density (spreadsheet-like rather than marketing-like).
 */
export const theme = createTheme({
  fontFamily: 'var(--os-font)',
  fontFamilyMonospace: 'var(--os-font-mono)',
  primaryColor: 'accent',
  colors: { accent },
  primaryShade: { light: 6, dark: 3 },
  // Dark text on the light dark-mode accent, white on the deep light-mode one.
  autoContrast: true,
  defaultRadius: 'sm',
  cursorType: 'pointer',
  fontSizes: { xs: '11px', sm: '12px', md: '13px', lg: '15px', xl: '18px' },
  spacing: { xs: '4px', sm: '8px', md: '12px', lg: '16px', xl: '24px' },
  headings: {
    fontWeight: '600',
    sizes: {
      h1: { fontSize: '18px', lineHeight: '1.3' },
      h2: { fontSize: '15px', lineHeight: '1.3' },
      h3: { fontSize: '13px', lineHeight: '1.3' },
    },
  },
  components: {
    Button: { defaultProps: { size: 'xs' } },
    ActionIcon: { defaultProps: { size: 'sm', variant: 'subtle' } },
    TextInput: { defaultProps: { size: 'xs' } },
    NumberInput: { defaultProps: { size: 'xs' } },
    // Typing in a searchable select highlights the first match, so Enter picks it.
    Select: { defaultProps: { size: 'xs', selectFirstOptionOnChange: true } },
    MultiSelect: { defaultProps: { selectFirstOptionOnChange: true } },
    Checkbox: { defaultProps: { size: 'xs' } },
    // Floating dropdowns keep clear of the safe areas (notch, home indicator, iPhone Duo's
    // side status bar): Mantine's edge padding only measures from the viewport edge.
    // Defaults are functions so each render picks up the current insets. Menu, Combobox
    // and the Select family render through Popover and inherit this.
    // A tap outside closes a popover only when the finger touches down. Mantine's default
    // `mousedown` is emulated on touch screens after the finger lifts, at the same screen
    // position: if a tap inside a popover focused an input and the page moved for the on-screen
    // keyboard, it lands outside and closes the popover. (Menu sets its own events.)
    Popover: {
      defaultProps: () => ({
        clickOutsideEvents: ['pointerdown'],
        // Mantine keeps a dropdown on the side it opened on. On touch screens the keyboard
        // rises after it opens and covers a dropdown below the field, so let it flip above.
        preventPositionChangeWhenVisible: !coarsePointer(),
        middlewares: {
          flip: { padding: floatingPadding(0) },
          shift: { padding: floatingPadding(5) },
          inline: false,
          // Publish the room left on the dropdown's side (above the keyboard, when one is up)
          // so long lists can cap their height to it (--os-popover-available-height).
          size: {
            padding: floatingPadding(5),
            apply({ availableHeight, elements }: SizeState) {
              elements.floating.style.setProperty(
                '--os-popover-available-height',
                `${String(Math.floor(availableHeight))}px`,
              );
            },
          },
        },
      }),
    },
    Tooltip: {
      defaultProps: () => ({
        openDelay: 400,
        fz: 'xs',
        middlewares: {
          flip: { padding: floatingPadding(0) },
          shift: { padding: floatingPadding(8) },
          inline: false,
        },
      }),
    },
    Modal: { classNames: { inner: classes.modalInner, content: classes.modalContent } },
  },
});
