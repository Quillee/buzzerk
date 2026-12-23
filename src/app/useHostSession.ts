import { useCallback, useEffect, useRef, useState } from 'react';
import { generateRoomCode } from '../domain/roomCode';
import type { Transport } from '../domain/transport';
import { systemClock } from '../session/clock';
import { createHostStore, type HostStore } from '../session/hostStore';

const MAX_CODE_TAKEN_RETRIES = 3;

export type HostSession = {
  readonly store: HostStore | null;
  readonly restart: () => void;
};

export function useHostSession(transport: Transport): HostSession {
  const [store, setStore] = useState<HostStore | null>(null);
  const [round, setRound] = useState(0);
  const codeTakenRetries = useRef(0);

  useEffect(() => {
    const next = createHostStore({ transport, clock: systemClock, code: generateRoomCode() });
    const unsubscribe = next.subscribe((state) => {
      if (state.status !== 'failed' || state.error !== 'codeTaken') return;
      if (codeTakenRetries.current >= MAX_CODE_TAKEN_RETRIES) return;
      codeTakenRetries.current += 1;
      setRound((value) => value + 1);
    });
    const closeOnPageHide = () => {
      next.getState().close();
    };
    window.addEventListener('pagehide', closeOnPageHide);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the store is external state created by this effect
    setStore(next);
    return () => {
      window.removeEventListener('pagehide', closeOnPageHide);
      unsubscribe();
      next.getState().close();
      setStore(null);
    };
  }, [transport, round]);

  const restart = useCallback(() => {
    codeTakenRetries.current = 0;
    setRound((value) => value + 1);
  }, []);

  return { store, restart };
}
