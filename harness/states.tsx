import type { ReactNode } from 'react';
import { createStore } from 'zustand/vanilla';
import { createFakeSound } from '../src/app/fakeSound';
import {
  DEFAULT_ROOM_SETTINGS,
  MAX_SCORE,
  type Player,
  type PlayerId,
  type RoomBase,
  type RoomCode,
  type RoomState,
} from '../src/domain/types';
import { ErrorFallback } from '../src/app/ErrorFallback';
import type { SeatOffer } from '../src/recovery/savedSessions';
import { HostRecoveringScreen } from '../src/screens/HostRecoveringScreen';
import { HostScreen } from '../src/screens/HostScreen';
import { HostSettingsScreen } from '../src/screens/HostSettingsScreen';
import { HostStartScreen } from '../src/screens/HostStartScreen';
import { LandingScreen } from '../src/screens/LandingScreen';
import { PlayerScreen } from '../src/screens/PlayerScreen';
import type { HostState, HostStore } from '../src/session/hostStore';
import type { PlayerState } from '../src/session/playerStore';
import type { Clock } from '../src/session/clock';

const noop = () => undefined;
const ROOM_CODE = 'WXYZ' as RoomCode;
const ME = 'me' as PlayerId;

const PLAYERS: readonly Player[] = [
  { id: ME, name: 'Me', score: 2, presence: 'connected' },
  { id: 'ada' as PlayerId, name: 'Ada', score: 3, presence: 'connected' },
  { id: 'ben' as PlayerId, name: 'Ben', score: 1, presence: 'connected' },
];

const BASE: RoomBase = {
  code: ROOM_CODE,
  settings: DEFAULT_ROOM_SETTINGS,
  players: PLAYERS,
  started: true,
  opening: 1,
  barred: [],
  lastJudgment: null,
};

const IDLE_ROOM: RoomState = {
  ...BASE,
  players: [],
  started: false,
  opening: 0,
  phase: 'idle',
  interrupted: false,
};

const overRoom = (players: readonly Player[]): RoomState => ({
  ...BASE,
  players,
  phase: 'over',
  standings: players.map(({ id, name, score }) => ({ playerId: id, name, score })),
});

const OVER_ROOM = overRoom(PLAYERS);

const TWELVE: readonly Player[] = Array.from({ length: 12 }, (_, index) =>
  index === 0
    ? { id: ME, name: 'Me', score: 12, presence: 'connected' }
    : {
        id: `p${index}` as PlayerId,
        name: `Long player names ${String(index + 1).padStart(2, '0')}`,
        score: 12 - index,
        presence: 'connected',
      },
);

const GRACE_ENDS_AT = 120_000;
const FIXED_NOW: Clock = () => 0;

const ARMED_ROOM: RoomState = { ...BASE, phase: 'armed', armedAt: 0, candidates: [] };

const CAPPED_ROOM: RoomState = {
  ...BASE,
  players: PLAYERS.map((player) => (player.id === ME ? { ...player, score: MAX_SCORE } : player)),
  phase: 'idle',
  interrupted: false,
};

function playerStore(
  data: Partial<
    Pick<
      PlayerState,
      'status' | 'reason' | 'playerId' | 'room' | 'graceEndsAt' | 'error' | 'joinError'
    >
  >,
  offers: readonly SeatOffer[] = [],
) {
  return createStore<PlayerState>()(() => ({
    status: 'idle',
    error: null,
    joinError: null,
    reason: null,
    graceEndsAt: null,
    playerId: null,
    room: null,
    pressedOpening: null,
    ...data,
    join: () => Promise.resolve(),
    buzz: noop,
    close: noop,
    leave: noop,
    retry: noop,
    offersFor: () => offers,
    claimSeat: noop,
  }));
}

function hostStore(data: Pick<HostState, 'status' | 'error' | 'persistence' | 'room'>): HostStore {
  return createStore<HostState>()(() => ({
    ...data,
    arm: noop,
    judge: noop,
    undoJudgment: noop,
    editScore: noop,
    endQuestion: noop,
    endGame: noop,
    removePlayer: noop,
    startNewGame: noop,
    closeRoom: noop,
    close: () => Promise.resolve(),
  }));
}

function hostScreen(store: HostStore): ReactNode {
  return (
    <HostScreen
      store={store}
      joinUrl="https://example.com/buzzerk/join"
      onRestart={noop}
      sound={createFakeSound()}
    />
  );
}

function playerScreen(
  store: ReturnType<typeof playerStore>,
  now?: Clock,
  initialCode?: string,
): ReactNode {
  return (
    <PlayerScreen store={store} sound={createFakeSound()} now={now} initialCode={initialCode} />
  );
}

const SEAT_OFFERS: readonly SeatOffer[] = [
  { code: ROOM_CODE, playerId: 'p1' as PlayerId, name: 'Ada', savedAt: 0 },
];

function reconnectNoticeOver(room: RoomState): ReactNode {
  return playerScreen(
    playerStore({
      status: 'reconnecting',
      reason: 'hostAway',
      graceEndsAt: GRACE_ENDS_AT,
      playerId: ME,
      room,
    }),
    FIXED_NOW,
  );
}

export const STATE_VIEWS: Readonly<Record<string, () => ReactNode>> = {
  landing: () => <LandingScreen onHost={noop} onJoin={noop} />,
  join: () => playerScreen(playerStore({})),
  'host-start': () => (
    <HostStartScreen
      plan={{ kind: 'resume', code: ROOM_CODE, playerCount: 3, automatic: false }}
      onResume={noop}
      onStartNew={noop}
    />
  ),
  'host-start-elsewhere': () => (
    <HostStartScreen
      plan={{ kind: 'openElsewhere', code: ROOM_CODE }}
      onResume={noop}
      onStartNew={noop}
    />
  ),
  'host-start-unreadable': () => (
    <HostStartScreen
      plan={{ kind: 'cannotResume', reason: 'expired' }}
      onResume={noop}
      onStartNew={noop}
    />
  ),
  'host-settings': () => <HostSettingsScreen onOpen={noop} />,
  'host-recovering': () => (
    <HostRecoveringScreen code={ROOM_CODE} timedOut={false} onTryAgain={noop} onStartNew={noop} />
  ),
  'host-recovering-timed-out': () => (
    <HostRecoveringScreen code={ROOM_CODE} timedOut onTryAgain={noop} onStartNew={noop} />
  ),
  'host-failed': () =>
    hostScreen(
      hostStore({
        status: 'failed',
        error: 'connectionFailed',
        persistence: 'off',
        room: IDLE_ROOM,
      }),
    ),
  'host-opening': () =>
    hostScreen(hostStore({ status: 'opening', error: null, persistence: 'off', room: IDLE_ROOM })),
  'host-closed': () =>
    hostScreen(hostStore({ status: 'closed', error: null, persistence: 'off', room: IDLE_ROOM })),
  'host-closed-over': () =>
    hostScreen(hostStore({ status: 'closed', error: null, persistence: 'off', room: OVER_ROOM })),
  joining: () => playerScreen(playerStore({ status: 'connecting' })),
  reconnecting: () => playerScreen(playerStore({ status: 'reconnecting', reason: 'reconnecting' })),
  'reconnect-notice': () =>
    playerScreen(
      playerStore({
        status: 'reconnecting',
        reason: 'hostAway',
        graceEndsAt: GRACE_ENDS_AT,
        playerId: ME,
        room: ARMED_ROOM,
      }),
      FIXED_NOW,
    ),
  'join-error': () => playerScreen(playerStore({ status: 'failed', error: 'roomNotFound' })),
  'join-saved-seat': () => playerScreen(playerStore({}, SEAT_OFFERS), undefined, ROOM_CODE),
  'error-fallback': () => <ErrorFallback />,
  'reconnect-notice-game-over': () => reconnectNoticeOver(OVER_ROOM),
  'reconnect-notice-game-over-12': () => reconnectNoticeOver(overRoom(TWELVE)),
  'score-cap': () =>
    playerScreen(playerStore({ status: 'connected', playerId: ME, room: CAPPED_ROOM })),
  armed: () => playerScreen(playerStore({ status: 'connected', playerId: ME, room: ARMED_ROOM })),
  'host-gone': () => playerScreen(playerStore({ status: 'hostGone' })),
  'host-gone-over': () =>
    playerScreen(playerStore({ status: 'hostGone', playerId: ME, room: OVER_ROOM })),
  'room-closed': () => playerScreen(playerStore({ status: 'roomClosed', reason: 'hostClosed' })),
  'room-closed-over': () =>
    playerScreen(
      playerStore({ status: 'roomClosed', reason: 'hostClosed', playerId: ME, room: OVER_ROOM }),
    ),
  'seat-lost': () => playerScreen(playerStore({ status: 'seatLost', reason: 'replaced' })),
  'game-over': () =>
    playerScreen(playerStore({ status: 'connected', playerId: ME, room: OVER_ROOM })),
};
