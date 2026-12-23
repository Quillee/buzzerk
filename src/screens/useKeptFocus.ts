import { useLayoutEffect, useRef, type FocusEvent, type RefObject } from 'react';

type KeptFocus = {
  readonly onFocus: (event: FocusEvent<HTMLElement>) => void;
  readonly onBlur: () => void;
};

// Moves focus to a fallback when a render removes or disables the focused control.
export function useKeptFocus(fallback: RefObject<HTMLElement | null>): KeptFocus {
  const focused = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const control = focused.current;
    if (control === null) return;
    if (control.isConnected && !control.matches(':disabled')) return;
    focused.current = null;
    fallback.current?.focus({ preventScroll: true });
  });

  return {
    onFocus: (event) => {
      focused.current = event.target;
    },
    onBlur: () => {
      focused.current = null;
    },
  };
}
