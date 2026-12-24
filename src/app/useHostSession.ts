import { useCallback, useEffect, useRef, useState } from 'react';
import { generateRoomCode } from '../domain/roomCode';
import type { Transport } from '../domain/transport';
import type { RoomCode } from '../domain/types';
import { systemClock } from '../session/clock';
import { createHostStore, resumeHostRoom, type HostStore } from '../session/hostStore';
import { planHostStart, type HostStartPlan, type ResumeError } from '../session/hostRecovery';
import type { AppRecovery } from './context';

const MAX_CODE_TAKEN_RETRIES = 3;
export const GETTING_BACK_LIMIT_MS = 2 * 60_000;
export const GETTING_BACK_RETRY_MS = 2_000;

export type HostSession =
  | { readonly kind: 'opening' }
  | {
      readonly kind: 'choosing';
      readonly plan: HostStartPlan;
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
  // The saved room to delete once the new one has opened.
  | { readonly kind: 'new'; readonly discard?: RoomCode }
  | { readonly kind: 'resume'; readonly code: RoomCode };

type Run = { readonly id: number; readonly intent: Intent };
type Shown = { readonly id: number; readonly session: HostSession };

const OPENING: HostSession = { kind: 'opening' };

function planAfterFailure(error: ResumeError, code: RoomCode): HostStartPlan | null {
  switch (error) {
    case 'none':
      return null;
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
// need the room lock go one after another: the next starts once the last has let go of it.
export function useHostSession(
  transport: Transport,
  recovery: AppRecovery | undefined,
): HostSession {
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
    const clock = recovery?.clock ?? systemClock;
    const host = recovery?.host;
    const ports =
      recovery === undefined
        ? {}
        : { random: recovery.random, crypto: recovery.crypto, ...(host ? { recovery: host } : {}) };

    const show = (session: HostSession) => {
      if (!cancelled) setShown({ id: run.id, session });
    };

    const enqueue = (task: () => Promise<void>): void => {
      const next = queue.current.then(() => (cancelled ? undefined : task()));
      queue.current = next.catch(() => undefined);
    };

    const stopRetrying = () => {
      if (retryHandle === null) return;
      recovery?.timers.clearTimeout(retryHandle);
      retryHandle = null;
    };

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
          startAgain({ kind: 'new', discard: code });
        },
      });
      if (timedOut || recovery === undefined) return;
      retryHandle = recovery.timers.setTimeout(() => {
        retryHandle = null;
        enqueue(() => resumeRoom(code, startedAt));
      }, GETTING_BACK_RETRY_MS);
    };

    const adopt = (
      store: HostStore,
      origin: 'new' | 'resumed',
      details: { readonly discard?: RoomCode; readonly startedAt?: number } = {},
    ) => {
      active = store;
      let discarded = false;
      unsubscribe = store.subscribe((state) => {
        if (state.status === 'open' && details.discard !== undefined && !discarded) {
          discarded = true;
          host?.rooms.remove(details.discard);
        }
        if (state.status !== 'failed' || state.error !== 'codeTaken') return;
        if (origin === 'resumed') {
          const { code } = state.room;
          unsubscribe?.();
          unsubscribe = null;
          active = null;
          store.getState().close();
          gettingBack(code, details.startedAt ?? clock());
          return;
        }
        if (codeTakenRetries.current >= MAX_CODE_TAKEN_RETRIES) return;
        codeTakenRetries.current += 1;
        startAgain(
          details.discard === undefined
            ? { kind: 'new' }
            : { kind: 'new', discard: details.discard },
        );
      });
      show({
        kind: 'hosting',
        store,
        restart: () => {
          codeTakenRetries.current = 0;
          const failed = store.getState().status === 'failed';
          startAgain(
            origin === 'resumed' && failed
              ? { kind: 'resume', code: store.getState().room.code }
              : { kind: 'new' },
          );
        },
      });
    };

    const startNew = (discard?: RoomCode) => {
      const store = createHostStore({ transport, clock, code: generateRoomCode(), ...ports });
      adopt(store, 'new', discard === undefined ? {} : { discard });
    };

    async function resumeRoom(code: RoomCode, startedAt: number): Promise<void> {
      if (host === undefined) return;
      const result = await resumeHostRoom({ transport, clock, ...ports, recovery: host, code });
      if (cancelled) {
        if (result.success) result.data.getState().close();
        return;
      }
      if (result.success) {
        adopt(result.data, 'resumed', { startedAt });
        return;
      }
      const plan = planAfterFailure(result.error, code);
      if (plan === null) {
        startNew();
        return;
      }
      show({
        kind: 'choosing',
        plan,
        onResume: () => {
          startAgain({ kind: 'resume', code });
        },
        onStartNew: () => {
          startAgain({ kind: 'new' });
        },
      });
    }

    async function begin(intent: Intent): Promise<void> {
      if (host === undefined) {
        startNew();
        return;
      }
      if (intent.kind === 'new') {
        startNew(intent.discard);
        return;
      }
      if (intent.kind === 'resume') {
        await resumeRoom(intent.code, clock());
        return;
      }
      const plan = await planHostStart(host);
      if (cancelled) return;
      switch (plan.kind) {
        case 'newRoom':
          startNew();
          return;
        case 'resume':
          if (plan.automatic) {
            await resumeRoom(plan.code, clock());
            return;
          }
          show({
            kind: 'choosing',
            plan,
            onResume: () => {
              startAgain({ kind: 'resume', code: plan.code });
            },
            onStartNew: () => {
              startAgain({ kind: 'new', discard: plan.code });
            },
          });
          return;
        case 'openElsewhere':
        case 'cannotResume':
          show({
            kind: 'choosing',
            plan,
            onResume: () => undefined,
            onStartNew: () => {
              startAgain({ kind: 'new' });
            },
          });
          return;
        default: {
          const unreachable: never = plan;
          return unreachable;
        }
      }
    }

    const closeOnPageHide = () => {
      stopRetrying();
      active?.getState().close();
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
      stopRetrying();
      unsubscribe?.();
      active?.getState().close();
    };
  }, [transport, recovery, run, startAgain]);

  return shown?.id === run.id ? shown.session : OPENING;
}
