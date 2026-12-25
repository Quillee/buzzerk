import '@fontsource/bebas-neue/400.css';
import '@fontsource/space-grotesk/400.css';
import '@fontsource/space-grotesk/700.css';
import '../src/styles/index.css';
import { createRoot } from 'react-dom/client';
import type { HostMessage, PlayerMessage } from '../src/domain/protocol';
import { ok } from '../src/domain/result';
import type { Transport } from '../src/domain/transport';
import type { RoomCode } from '../src/domain/types';
import { PlayerScreen } from '../src/screens/PlayerScreen';
import { ScreenFocusProvider } from '../src/screens/ScreenHeading';
import { createPlayerStore } from '../src/session/playerStore';
import { createFakeSound } from '../src/app/fakeSound';
import { createLocalStore, createSessionStore } from '../src/recovery/browserPorts';
import { createPlayerSeats } from '../src/recovery/savedSessions';
import { systemClock } from '../src/session/clock';

// The real player screen and store, with the test playing the host.
declare global {
  interface Window {
    fakeHost?: {
      readonly send: (message: HostMessage) => void;
      readonly disconnect: () => void;
      readonly received: readonly PlayerMessage[];
    };
  }
}

const received: PlayerMessage[] = [];
let deliver: (message: HostMessage) => void = () => undefined;
let drop: () => void = () => undefined;

const transport: Transport = {
  host: () => Promise.reject(new Error('This page only joins')),
  join: async () =>
    ok({
      send: (message) => {
        received.push(message);
      },
      onMessage: (handler) => {
        deliver = handler;
        return () => undefined;
      },
      onDisconnected: (handler) => {
        drop = handler;
        return () => undefined;
      },
      close: () => undefined,
    }),
};

window.fakeHost = {
  send: (message) => deliver(message),
  disconnect: () => drop(),
  received,
};

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

const clock = () => performance.now();
const store = createPlayerStore({
  transport,
  clock,
  seats: createPlayerSeats({
    local: createLocalStore(),
    session: createSessionStore(),
    clock: systemClock,
  }),
});
createRoot(rootElement).render(
  <ScreenFocusProvider>
    <PlayerScreen sound={createFakeSound()} store={store} now={clock} />
  </ScreenFocusProvider>,
);
void store.getState().join('WXYZ' as RoomCode, 'Me');
