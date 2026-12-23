import { useEffect, useState } from 'react';
import type { Transport } from '../domain/transport';
import { systemClock } from '../session/clock';
import { createPlayerStore, type PlayerStore } from '../session/playerStore';

export function usePlayerSession(transport: Transport): PlayerStore {
  const [store] = useState(() => createPlayerStore({ transport, clock: systemClock }));

  useEffect(() => {
    const closeOnPageHide = () => {
      store.getState().close();
    };
    window.addEventListener('pagehide', closeOnPageHide);
    return () => {
      window.removeEventListener('pagehide', closeOnPageHide);
      store.getState().close();
    };
  }, [store]);

  return store;
}
