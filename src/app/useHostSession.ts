import { useCallback, useEffect, useRef, useState } from 'react';
import { generateRoomCode } from '../domain/roomCode';
import type { Transport } from '../domain/transport';
import type { RoomCode, RoomSettings } from '../domain/types';
import { systemClock } from '../session/clock';
import { createHostStore, resumeHostRoom, type HostStore } from '../session/hostStore';
import { planHostStart, type ResumeError } from '../session/hostRecovery';
import type { StartScreenPlan } from '../screens/HostStartScreen';
import type { AppRecovery } from './context';

const MAX_CODE_TAKEN_RETRIES = 3;
export const GETTING_BACK_LIMIT_MS = 2 * 60_000;
export const GETTING_BACK_RETRY_MS = 2_000;
// A refreshed tab may meet its own lock just before the browser lets go of it.
export const HELD_LOCK_RETRY_MS = 300;
export const HELD_LOCK_RETRIES = 5;

export type HostSession =
  | { readonly kind: 'opening' }
  | { readonly kind: 'settingUp'; readonly onOpen: (settings: RoomSettings) => void }
  | {
      readonly kind: 'choosing';
      readonly plan: StartScreenPlan;
      readonly onResume: () => void;
      readonly onStartNew: () => void;
    }
  | {
      readonly kind: 'gettingBack';
      readonly code: RoomCode;
      readonly timedOut: boolean;
      readonly onTryAgain: () => void;
      readonly onStartNew: () => void;
    }
  | { readonly kind: 'hosting'; readonly store: HostStore; readonly restart: () => void };

type Intent =
  | { readonly kind: 'auto' }
  | { readonly kind: 'choose' }
  | { readonly kind: 'new'; readonly settings: RoomSettings }
  | { readonly kind: 'resume'; readonly code: RoomCode };

type Run = { readonly id: number; readonly intent: Intent };
type Shown = { readonly id: number; readonly session: HostSession };

const OPENING: HostSession = { kind: 'opening' };

function planAfterFailure(error: ResumeError, code: RoomCode): StartScreenPlan {
  switch (error) {
    case 'none':
      return { kind: 'cannotResume', reason: 'missing' };
    case 'openElsewhere':
      return { kind: 'openElsewhere', code };
    case 'corrupt':
    case 'wrongVersion':
    case 'expired':
    case 'clockSkew':
    case 'storageUnavailable':
    case 'invalidRoom':
    case 'locksUnavailable':
      return { kind: 'cannotResume', reason: error };
    default: {
      const unreachable: never = error;
      return unreachable;
    }
  }
}

// The host store is made in the effect and every run closes what it made, so StrictMode's second
// run and a restore from the back-forward cache never leave two hosts for one room. Runs that
// need the room lock go one after another: the next starts only once the last has closed its
// store and the browser has really freed the lock. A refreshed tab that still finds its own
// room locked tries again for a moment, because the old page's lock may be on its way out.
export function useHostSession(transport: Transport, recovery: AppRecovery): HostSession {
  const [run, setRun] = useState<Run>({ id: 0, intent: { kind: 'auto' } });
  const [shown, setShown] = useState<Shown | null>(null);
  const codeTakenRetries = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const startAgain = useCallback((intent: Intent) => {
    setRun((current) => ({ id: current.id + 1, intent }));
  }, []);

  useEffect(() => {
    let cancelled = false;
    let active: HostStore | null = null;
    let unsubscribe: (() => void) | null = null;
    let retryHandle: unknown = null;
    let wakeSleeper: (() => void) | null = null;
    const on = recovery.kind === 'on' ? recovery : null;
    const clock = on?.clock ?? systemClock;
    const host = on?.host;
    const ports = on === null ? {} : { random: on.random, crypto: on.crypto, recovery: on.host };

    const show = (session: HostSession) => {
      if (!cancelled) setShown({ id: run.id, session });
    };

    const afterAll = (...pending: readonly Promise<void>[]) => {
      queue.current = Promise.all([queue.current, ...pending]).then(
        () => undefined,
        () => undefined,
      );
    };

    const enqueue = (task: () => Promise<void>): void => {
      const next = queue.current.then(() => (cancelled ? undefined : task()));
      queue.current = next.catch(() => undefined);
    };

    const stopTimer = () => {
      if (retryHandle === null) return;
      on?.timers.clearTimeout(retryHandle);
      retryHandle = null;
      wakeSleeper?.();
      wakeSleeper = null;
    };

    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        if (on === null) {
          resolve();
          return;
        }
        wakeSleeper = resolve;
        retryHandle = on.timers.setTimeout(() => {
          retryHandle = null;
          wakeSleeper = null;
          resolve();
        }, ms);
      });

    const gettingBack = (code: RoomCode, startedAt: number) => {
      const timedOut = clock() - startedAt >= GETTING_BACK_LIMIT_MS;
      show({
        kind: 'gettingBack',
        code,
        timedOut,
        onTryAgain: () => {
          startAgain({ kind: 'resume', code });
        },
        onStartNew: () => {
          startAgain({ kind: 'choose' });
        },
      });
      if (timedOut || on === null) return;
      retryHandle = on.timers.setTimeout(() => {
        retryHandle = null;
        enqueue(() => resumeRoom(code, startedAt));
      }, GETTING_BACK_RETRY_MS);
    };

    const adopt = (store: HostStore, origin: 'new' | 'resumed', startedAt: number) => {
      active = store;
      unsubscribe = store.subscribe((state) => {
        if (state.status !== 'failed' || state.error !== 'codeTaken') return;
        if (origin === 'resumed') {
          const { code } = state.room;
          unsubscribe?.();
          unsubscribe = null;
          active = null;
          afterAll(store.getState().close());
          gettingBack(code, startedAt);
          return;
        }
        if (codeTakenRetries.current >= MAX_CODE_TAKEN_RETRIES) return;
        codeTakenRetries.current += 1;
        startAgain({ kind: 'new', settings: store.getState().room.settings });
      });
      show({
        kind: 'hosting',
        store,
        restart: () => {
          codeTakenRetries.current = 0;
          const { status, room } = store.getState();
          if (status !== 'failed') {
            startAgain({ kind: 'choose' });
          } else if (origin === 'resumed') {
            startAgain({ kind: 'resume', code: room.code });
          } else {
            startAgain({ kind: 'new', settings: room.settings });
          }
        },
      });
    };

    const startNew = (settings: RoomSettings) => {
      adopt(
        createHostStore({ transport, clock, code: generateRoomCode(), settings, ...ports }),
        'new',
        0,
      );
    };

    const chooseSettings = () => {
      show({
        kind: 'settingUp',
        onOpen: (settings) => {
          startAgain({ kind: 'new', settings });
        },
      });
    };

    // Returns false when the room is locked and the caller may try once more.
    async function resumeRoom(
      code: RoomCode,
      startedAt: number,
      tryAgain?: () => Promise<void>,
    ): Promise<void> {
      if (host === undefined) return;
      const result = await resumeHostRoom({ transport, clock, ...ports, recovery: host, code });
      if (cancelled) {
        if (result.success) await result.data.getState().close();
        return;
      }
      if (result.success) {
        adopt(result.data, 'resumed', startedAt);
        return;
      }
      if (result.error === 'openElsewhere' && tryAgain !== undefined) {
        await tryAgain();
        return;
      }
      show({
        kind: 'choosing',
        plan: planAfterFailure(result.error, code),
        onResume: () => {
          startAgain({ kind: 'resume', code });
        },
        onStartNew: () => {
          startAgain({ kind: 'choose' });
        },
      });
    }

    async function startAutomatically(attempt: number): Promise<void> {
      if (host === undefined) return;
      const plan = await planHostStart(host);
      if (cancelled) return;
      const mayWait = attempt < HELD_LOCK_RETRIES;
      const waitAndPlanAgain = async () => {
        await sleep(HELD_LOCK_RETRY_MS);
        if (!cancelled) await startAutomatically(attempt + 1);
      };
      switch (plan.kind) {
        case 'newRoom':
          chooseSettings();
          return;
        case 'resume':
          if (plan.automatic) {
            await resumeRoom(plan.code, clock(), mayWait ? waitAndPlanAgain : undefined);
            return;
          }
          show({
            kind: 'choosing',
            plan,
            onResume: () => {
              startAgain({ kind: 'resume', code: plan.code });
            },
            onStartNew: () => {
              startAgain({ kind: 'choose' });
            },
          });
          return;
        case 'openElsewhere':
          // Only this tab's own room is worth waiting for; another tab's lock will not lift.
          if (mayWait && host.tab.get() === plan.code) {
            await waitAndPlanAgain();
            return;
          }
          show({ kind: 'choosing', plan, onResume: () => undefined, onStartNew: startFresh });
          return;
        case 'cannotResume':
          show({ kind: 'choosing', plan, onResume: () => undefined, onStartNew: startFresh });
          return;
        default: {
          const unreachable: never = plan;
          return unreachable;
        }
      }
    }

    const startFresh = () => {
      startAgain({ kind: 'choose' });
    };

    async function begin(intent: Intent): Promise<void> {
      if (intent.kind === 'new') {
        startNew(intent.settings);
        return;
      }
      if (host === undefined || intent.kind === 'choose') {
        chooseSettings();
        return;
      }
      if (intent.kind === 'resume') {
        await resumeRoom(intent.code, clock());
        return;
      }
      await startAutomatically(0);
    }

    const closeOnPageHide = () => {
      stopTimer();
      if (active !== null) afterAll(active.getState().close());
    };
    const resumeOnRestore = (event: Event) => {
      if (!(event as PageTransitionEvent).persisted) return;
      codeTakenRetries.current = 0;
      startAgain({ kind: 'auto' });
    };
    window.addEventListener('pagehide', closeOnPageHide);
    window.addEventListener('pageshow', resumeOnRestore);

    if (host === undefined) {
      void begin(run.intent);
    } else {
      enqueue(() => begin(run.intent));
    }

    return () => {
      cancelled = true;
      window.removeEventListener('pagehide', closeOnPageHide);
      window.removeEventListener('pageshow', resumeOnRestore);
      stopTimer();
      unsubscribe?.();
      if (active !== null) afterAll(active.getState().close());
    };
  }, [transport, recovery, run, startAgain]);

  return shown?.id === run.id ? shown.session : OPENING;
}
