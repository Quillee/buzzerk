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
import { RECOVERY_OFF, type AppRecovery } from './context';

export function createBrowserRecovery(secure: boolean = window.isSecureContext): AppRecovery {
  if (!secure) return RECOVERY_OFF;
  const local = createLocalStore();
  const session = createSessionStore();
  return {
    kind: 'on',
    clock: systemClock,
    crypto: createBrowserCrypto(),
    random: createBrowserRandom(),
    timers: {
      setTimeout: (run: () => void, ms: number) => window.setTimeout(run, ms),
      clearTimeout: (handle: unknown) => {
        window.clearTimeout(handle as number);
      },
    },
    seats: createPlayerSeats({ local, session, clock: systemClock }),
    host: {
      rooms: createHostRoomSave({ store: local, clock: systemClock }),
      lock: createBrowserRoomLock(),
      tab: createHostTabMarker(session),
    },
  };
}
