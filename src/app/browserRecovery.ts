import {
  createBrowserCrypto,
  createBrowserRandom,
  createBrowserRoomLock,
  createLocalStore,
  createSessionStore,
} from '../recovery/browserPorts';
import {
  createHostRoomSave,
  createHostTabMarker,
  createPlayerSeats,
} from '../recovery/savedSessions';
import { systemClock } from '../session/clock';
import type { AppRecovery } from './context';

export function createBrowserRecovery(secure: boolean = window.isSecureContext): AppRecovery {
  const base = {
    clock: systemClock,
    crypto: createBrowserCrypto(),
    random: createBrowserRandom(),
    timers: {
      setTimeout: (run: () => void, ms: number) => window.setTimeout(run, ms),
      clearTimeout: (handle: unknown) => {
        window.clearTimeout(handle as number);
      },
    },
  };
  if (!secure) return base;
  const local = createLocalStore();
  const session = createSessionStore();
  return {
    ...base,
    seats: createPlayerSeats({ local, session, clock: systemClock }),
    host: {
      rooms: createHostRoomSave({ store: local, clock: systemClock }),
      lock: createBrowserRoomLock(),
      tab: createHostTabMarker(session),
    },
  };
}
