import { useCallback, useEffect, useLayoutEffect, useRef, type MouseEvent } from 'react';

export const PRESS_SETTLE_MS = 300;
// Longer than a slow double click, which systems accept up to about 500 ms apart.
export const DOUBLE_CLICK_SETTLE_MS = 600;

type Press = {
  readonly kind: 'pointer' | 'key';
  readonly target: EventTarget | null;
  readonly startedAt: number;
};

export type PressRules = {
  readonly settleMs?: number | undefined;
  // Buttons that replace each other in one place name it, so that a double click on one spares the next.
  readonly place?: string | undefined;
};

export type PressGuard = {
  readonly accepts: (event: MouseEvent<HTMLButtonElement>, rules?: PressRules) => boolean;
  readonly restart: () => void;
};

type AcceptedPress = { readonly place: string | undefined; readonly at: number };
type LastPresses = Record<Press['kind'], Press | null>;

function startedOn(press: Press, button: HTMLButtonElement): boolean {
  return press.target instanceof Node && button.contains(press.target);
}

// Null means the press must not count, whenever it started.
function pressStart(event: MouseEvent<HTMLButtonElement>, presses: LastPresses, now: number) {
  // Keyboards and assistive technology click with detail 0, the latter without any press before it.
  const kind = event.detail === 0 ? 'key' : 'pointer';
  const press = presses[kind];
  if (press === null) return now;
  if (startedOn(press, event.currentTarget)) return press.startedAt;
  // A touch that began on a removed button can still click the one that took its place.
  return kind === 'pointer' ? null : now;
}

export function usePressGuard(stage: string, { settlesFirst = false } = {}): PressGuard {
  const restartedAt = useRef(Number.NEGATIVE_INFINITY);
  const shownStage = useRef(stage);
  const lastPress = useRef<LastPresses>({ pointer: null, key: null });
  const lastAccepted = useRef<AcceptedPress | null>(null);

  const restart = useCallback(() => {
    restartedAt.current = performance.now();
  }, []);

  useLayoutEffect(() => {
    if (shownStage.current === stage) return;
    shownStage.current = stage;
    restart();
  }, [stage, restart]);

  useLayoutEffect(() => {
    if (settlesFirst) restart();
  }, [settlesFirst, restart]);

  useEffect(() => {
    const remember = (kind: Press['kind'], target: EventTarget | null) => {
      lastPress.current[kind] = { kind, target, startedAt: performance.now() };
    };
    const onPointerDown = (event: PointerEvent) => {
      remember('pointer', event.target);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.repeat) remember('key', event.target);
    };
    // A release without a known start belongs to a press from before this screen.
    const onPointerUp = () => {
      lastPress.current.pointer ??= {
        kind: 'pointer',
        target: null,
        startedAt: Number.NEGATIVE_INFINITY,
      };
    };
    const onPointerCancel = () => {
      lastPress.current.pointer = null;
    };
    const onClick = (event: globalThis.MouseEvent) => {
      lastPress.current[event.detail === 0 ? 'key' : 'pointer'] = null;
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerCancel, true);
    window.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', onPointerCancel, true);
      window.removeEventListener('click', onClick);
    };
  }, []);

  const accepts = useCallback(
    (
      event: MouseEvent<HTMLButtonElement>,
      { settleMs = PRESS_SETTLE_MS, place }: PressRules = {},
    ) => {
      const now = performance.now();
      const startedAt = pressStart(event, lastPress.current, now);
      // A press that starts after the guard also ends after it.
      if (startedAt === null || startedAt < restartedAt.current + settleMs) return false;
      const last = lastAccepted.current;
      const isSamePlace = place !== undefined && last?.place === place;
      if (isSamePlace && startedAt < last.at + DOUBLE_CLICK_SETTLE_MS) return false;
      lastAccepted.current = { place, at: now };
      return true;
    },
    [],
  );

  return { accepts, restart };
}
