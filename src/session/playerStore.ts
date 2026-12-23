import { createStore, type StoreApi } from 'zustand/vanilla';
import type { HostMessage } from '../domain/protocol';
import { err, type Result } from '../domain/result';
import type { PlayerTransport, Transport, TransportError, Unsubscribe } from '../domain/transport';
import type { JoinError, PlayerId, RoomCode, RoomState } from '../domain/types';
import type { Clock } from './clock';

export const JOIN_REPLY_TIMEOUT_MS = 10_000;
export const PRESS_CONFIRM_TIMEOUT_MS = 2_000;

export type PlayerStatus =
  'idle' | 'connecting' | 'connected' | 'failed' | 'hostGone' | 'roomClosed';

export type PlayerState = {
  readonly status: PlayerStatus;
  readonly error: TransportError | null;
  readonly joinError: JoinError | null;
  readonly playerId: PlayerId | null;
  readonly room: RoomState | null;
  readonly pressedOpening: number | null;
  readonly join: (code: RoomCode, name: string) => Promise<void>;
  readonly buzz: () => void;
  readonly close: () => void;
};

export type PlayerStore = StoreApi<PlayerState>;

export type PlayerStoreDeps = {
  readonly transport: Transport;
  readonly clock: Clock;
};

const failedConnection = (): Result<PlayerTransport, TransportError> => err('connectionFailed');

function mayPress(room: RoomState, playerId: PlayerId | null): boolean {
  if (room.phase !== 'armed') return false;
  if (room.barred.some((bar) => bar.playerId === playerId)) return false;
  return !room.candidates.some((candidate) => candidate.playerId === playerId);
}

export function createPlayerStore(deps: PlayerStoreDeps): PlayerStore {
  const { transport, clock } = deps;

  const store: PlayerStore = createStore<PlayerState>()(() => ({
    status: 'idle',
    error: null,
    joinError: null,
    playerId: null,
    room: null,
    pressedOpening: null,
    join,
    buzz,
    close,
  }));

  let attempt = 0;
  let connection: PlayerTransport | null = null;
  let unsubscribes: Unsubscribe[] = [];
  let joinTimer: ReturnType<typeof setTimeout> | null = null;
  let pressTimer: ReturnType<typeof setTimeout> | null = null;

  function clearJoinTimer(): void {
    if (joinTimer === null) return;
    clearTimeout(joinTimer);
    joinTimer = null;
  }

  function clearPressTimer(): void {
    if (pressTimer === null) return;
    clearTimeout(pressTimer);
    pressTimer = null;
  }

  function startPressTimer(): void {
    clearPressTimer();
    pressTimer = setTimeout(() => {
      pressTimer = null;
      store.setState({ pressedOpening: null });
    }, PRESS_CONFIRM_TIMEOUT_MS);
  }

  function detach(): PlayerTransport | null {
    const current = connection;
    connection = null;
    for (const unsubscribe of unsubscribes) unsubscribe();
    unsubscribes = [];
    clearJoinTimer();
    clearPressTimer();
    return current;
  }

  function handleHostMessage(message: HostMessage): void {
    switch (message.type) {
      case 'joinAccepted':
        handleJoinAccepted(message.playerId);
        return;
      case 'joinRejected':
        handleJoinRejected(message.reason);
        return;
      case 'syncPing':
        connection?.send({ type: 'syncPong', pingId: message.pingId, clientAt: clock() });
        return;
      case 'snapshot':
        handleSnapshot(message.state);
        return;
      case 'roomClosed':
        handleRoomClosed();
        return;
      case 'seatGranted':
      case 'rejoinChallenge':
      case 'rejoinRejected':
      case 'seatReplaced':
      case 'playerRemoved':
        return;
      default: {
        const unreachable: never = message;
        return unreachable;
      }
    }
  }

  function handleJoinAccepted(playerId: PlayerId): void {
    if (store.getState().status !== 'connecting') return;
    clearJoinTimer();
    store.setState({ status: 'connected', playerId });
  }

  function handleJoinRejected(reason: JoinError): void {
    if (store.getState().status !== 'connecting') return;
    detach()?.close();
    store.setState({ status: 'idle', joinError: reason });
  }

  function handleSnapshot(state: RoomState): void {
    const { status, playerId, pressedOpening } = store.getState();
    if (status !== 'connected') return;
    if (pressedOpening === state.opening && mayPress(state, playerId)) {
      store.setState({ room: state });
      return;
    }
    clearPressTimer();
    store.setState({ room: state, pressedOpening: null });
  }

  function handleRoomClosed(): void {
    const { status } = store.getState();
    if (status === 'connected') {
      detach()?.close();
      store.setState({ status: 'roomClosed', pressedOpening: null });
      return;
    }
    if (status === 'connecting') {
      detach()?.close();
      store.setState({ status: 'failed', error: 'roomNotFound' });
    }
  }

  function handleDisconnected(): void {
    const { status } = store.getState();
    detach()?.close();
    if (status === 'connected') {
      store.setState({ status: 'hostGone', pressedOpening: null });
      return;
    }
    if (status === 'connecting') {
      store.setState({ status: 'failed', error: 'connectionFailed' });
    }
  }

  function startJoinTimer(): void {
    joinTimer = setTimeout(() => {
      joinTimer = null;
      detach()?.close();
      store.setState({ status: 'failed', error: 'connectionFailed' });
    }, JOIN_REPLY_TIMEOUT_MS);
  }

  async function join(code: RoomCode, name: string): Promise<void> {
    const { status } = store.getState();
    if (status === 'connecting' || status === 'connected') return;

    attempt += 1;
    const current = attempt;
    store.setState({
      status: 'connecting',
      error: null,
      joinError: null,
      playerId: null,
      room: null,
      pressedOpening: null,
    });

    const result = await transport.join(code).catch(failedConnection);
    if (current !== attempt) {
      if (result.success) result.data.close();
      return;
    }
    if (!result.success) {
      store.setState({ status: 'failed', error: result.error });
      return;
    }

    connection = result.data;
    unsubscribes = [
      result.data.onMessage(handleHostMessage),
      result.data.onDisconnected(handleDisconnected),
    ];
    startJoinTimer();
    result.data.send({ type: 'join', name });
  }

  function buzz(): void {
    const { status, room, playerId } = store.getState();
    if (status !== 'connected' || room === null || !mayPress(room, playerId)) return;
    const clientAt = clock();
    // The mark comes before the message, so a reply can never be overtaken by it.
    startPressTimer();
    store.setState({ pressedOpening: room.opening });
    connection?.send({ type: 'buzz', clientAt, opening: room.opening });
  }

  function close(): void {
    attempt += 1;
    detach()?.close();
    store.setState({
      status: 'idle',
      error: null,
      joinError: null,
      playerId: null,
      room: null,
      pressedOpening: null,
    });
  }

  return store;
}
