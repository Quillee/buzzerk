import { useEffect, useState } from 'react';
import type { Transport } from '../domain/transport';
import { systemClock } from '../session/clock';
import { createPlayerStore, type PlayerStore } from '../session/playerStore';
import type { AppRecovery } from './context';

type Session = { readonly generation: number; readonly store: PlayerStore };

// The store is made in the effect, never while rendering: it starts recovery as it is built, so
// a store that render discards (StrictMode builds twice) would stay connected with nobody
// holding it. Every effect run closes its store before the next one makes another.
export function usePlayerSession(
  transport: Transport,
  recovery: AppRecovery | undefined,
): PlayerStore | null {
  const [generation, setGeneration] = useState(0);
  const [session, setSession] = useState<Session | null>(null);

  useEffect(() => {
    const store = createPlayerStore({
      transport,
      clock: recovery?.clock ?? systemClock,
      ...(recovery?.seats === undefined ? {} : { seats: recovery.seats, crypto: recovery.crypto }),
    });

    const retryWhenReconnecting = () => {
      if (store.getState().status === 'reconnecting') store.getState().retry();
    };
    const closeOnPageHide = () => {
      store.getState().close();
    };
    // A page restored from the back-forward cache starts a new session from its saved seat.
    const resumeOnRestore = (event: Event) => {
      if (!(event as PageTransitionEvent).persisted) return;
      setGeneration((value) => value + 1);
    };
    const retryWhenVisible = () => {
      if (document.visibilityState === 'visible') retryWhenReconnecting();
    };

    window.addEventListener('pagehide', closeOnPageHide);
    window.addEventListener('pageshow', resumeOnRestore);
    window.addEventListener('online', retryWhenReconnecting);
    document.addEventListener('visibilitychange', retryWhenVisible);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the store is external state created by this effect
    setSession({ generation, store });
    return () => {
      window.removeEventListener('pagehide', closeOnPageHide);
      window.removeEventListener('pageshow', resumeOnRestore);
      window.removeEventListener('online', retryWhenReconnecting);
      document.removeEventListener('visibilitychange', retryWhenVisible);
      store.getState().close();
    };
  }, [transport, recovery, generation]);

  return session?.generation === generation ? session.store : null;
}
