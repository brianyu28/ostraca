/** Distances to keep from each viewport edge, in px (floating-ui's `Padding` shape). */
export interface EdgeInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

let probe: HTMLElement | null = null;
let cached: EdgeInsets | null = null;

/**
 * The device safe-area insets in px (`--os-safe-*`). CSS can't hand env() values to JS
 * directly, so a hidden probe element is padded with them and measured. The result is
 * cached until the viewport resizes (rotation, and folding or unfolding a foldable).
 */
export function safeAreaInsets(): EdgeInsets {
  if (cached) return cached;
  if (typeof document === 'undefined') return { top: 0, right: 0, bottom: 0, left: 0 };
  if (!probe) {
    probe = document.createElement('div');
    probe.className = 'os-safe-area-probe';
    probe.setAttribute('aria-hidden', 'true');
    document.body.append(probe);
    window.addEventListener('resize', () => {
      cached = null;
    });
  }
  const style = getComputedStyle(probe);
  const px = (value: string) => parseFloat(value) || 0;
  cached = {
    top: px(style.paddingTop),
    right: px(style.paddingRight),
    bottom: px(style.paddingBottom),
    left: px(style.paddingLeft),
  };
  return cached;
}

/**
 * Edge padding for floating-ui's `shift`/`flip` middlewares: `gap` px clear of the
 * viewport edge plus the safe area, so popovers stay off notches, the home indicator and
 * iPhone Duo's side status-bar column.
 */
export function floatingPadding(gap: number): EdgeInsets {
  const inset = safeAreaInsets();
  return {
    top: inset.top + gap,
    right: inset.right + gap,
    bottom: inset.bottom + gap,
    left: inset.left + gap,
  };
}
