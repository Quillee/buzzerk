import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';

// A click can trail its pointerup, so the press is remembered this long after release.
const CLICK_AFTER_RELEASE_MS = 500;

function isActivationKey(key: string): boolean {
  return key === 'Enter' || key === ' ';
}

export function useBuzzPress(canBuzz: boolean, buzz: () => void) {
  const pointerPressed = useRef(false);
  const forgetTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(forgetTimer.current), []);

  function forgetPressAfterRelease() {
    window.removeEventListener('pointerup', forgetPressAfterRelease);
    window.removeEventListener('pointercancel', forgetPressAfterRelease);
    forgetTimer.current = setTimeout(() => {
      pointerPressed.current = false;
    }, CLICK_AFTER_RELEASE_MS);
  }

  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    clearTimeout(forgetTimer.current);
    pointerPressed.current = true;
    window.addEventListener('pointerup', forgetPressAfterRelease);
    window.addEventListener('pointercancel', forgetPressAfterRelease);
    if (canBuzz) buzz();
  }

  // Assistive technology can activate with a click alone, whatever its detail.
  function onClick() {
    if (pointerPressed.current) {
      pointerPressed.current = false;
      return;
    }
    if (canBuzz) buzz();
  }

  // Keys buzz on the fresh press; cancelling the default stops the click the browser would add.
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!isActivationKey(event.key)) return;
    event.preventDefault();
    if (event.repeat || !canBuzz) return;
    buzz();
  }

  function onKeyUp(event: KeyboardEvent<HTMLButtonElement>) {
    if (isActivationKey(event.key)) event.preventDefault();
  }

  return { onPointerDown, onClick, onKeyDown, onKeyUp };
}
