import { createStore, type StoreApi } from 'zustand/vanilla';
import type { PlayerMessage, RejoinError } from '../domain/protocol';
import {
  boundBuzzTime,
  computeOffset,
  contradictsOffset,
  correctTimestamp,
  isValidSample,
  largestRoundTrip,
  SYNC_SAMPLE_COUNT,
  trustedRoundTrip,
  type SyncSample,
} from '../domain/clockSync';
import { err, type Result } from '../domain/result';
import { createBrowserCrypto, createBrowserRandom } from '../recovery/browserPorts';
import type { ProofCrypto, SecureRandom } from '../recovery/ports';
import { generateToken, verifyProof } from '../recovery/seatProof';
import { checkJoin, createRoom, reduceRoom } from '../domain/reducer';
import type { HostTransport, Transport, TransportError, Unsubscribe } from '../domain/transport';
import {
  BUZZ_WINDOW_MS,
  type Judgment,
  type PeerId,
  type PlayerId,
  type RoomCode,
  type RoomEvent,
  type RoomState,
} from '../domain/types';
import type { Clock } from './clock';

export const BUZZ_LATENCY_MARGIN_MS = 100;
export const SYNC_INTERVAL_MS = 5_000;
export const PING_RETRY_MS = 1_000;
export const UNJOINED_PEER_TIMEOUT_MS = 15_000;
export const HEARTBEAT_LIMIT_MS = 12_000;
export const HEARTBEAT_CHECK_MS = 1_000;
export const CHALLENGE_LIFETIME_MS = 15_000;
export const MAX_FAILED_REJOINS = 3;

export type HostStatus = 'opening' | 'open' | 'failed' | 'closed';

export type HostState = {
  readonly status: HostStatus;
  readonly error: TransportError | null;
  readonly room: RoomState;
  readonly arm: () => void;
  readonly judge: (opening: number, verdict: Judgment['verdict']) => void;
  readonly undoJudgment: (opening: number) => void;
  readonly endQuestion: () => void;
  readonly endGame: () => void;
  readonly removePlayer: (playerId: PlayerId) => void;
  readonly startNewGame: () => void;
  readonly closeRoom: () => void;
  readonly close: () => void;
};

export type HostStore = StoreApi<HostState>;

export type HostStoreDeps = {
  readonly transport: Transport;
  readonly clock: Clock;
  readonly code: RoomCode;
  readonly createPlayerId?: () => PlayerId;
  readonly random?: SecureRandom;
  readonly crypto?: ProofCrypto;
};

type PendingChallenge = {
  readonly playerId: PlayerId;
  readonly challenge: string;
  readonly timer: ReturnType<typeof setTimeout>;
};

type PendingPing = { readonly pingId: number; readonly sentAt: number };

type PeerSync = {
  readonly samples: readonly SyncSample[];
  readonly pending: readonly PendingPing[];
  readonly offset: number | null;
  readonly restartedAt: number | null;
};

const PLAYER_ID_BYTES = 8;
const MAX_PENDING_PINGS = 10;

function randomPlayerId(): PlayerId {
  const bytes = crypto.getRandomValues(new Uint8Array(PLAYER_ID_BYTES));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('') as PlayerId;
}

// Rivals' presses stay hidden until the window closes, so nobody can react to them.
export function viewFor(room: RoomState, playerId: PlayerId): RoomState {
  if (room.phase !== 'armed') return room;
  const hasBuzzed = room.candidates.some((candidate) => candidate.playerId === playerId);
  return { ...room, candidates: hasBuzzed ? [{ playerId, correctedAt: room.armedAt }] : [] };
}

function restartIsDue(restartedAt: number | null, now: number): boolean {
  // Math.abs: a host clock that steps back must not block restarts until it catches up.
  return restartedAt === null || Math.abs(now - restartedAt) >= SYNC_INTERVAL_MS;
}

const burstIsComplete = (sync: PeerSync): boolean => sync.samples.length >= SYNC_SAMPLE_COUNT;

function addSample(sync: PeerSync, sample: SyncSample): PeerSync {
  const restarts =
    sync.offset !== null &&
    contradictsOffset(sample, sync.offset) &&
    restartIsDue(sync.restartedAt, sample.receivedAt);
  const samples = restarts ? [sample] : [...sync.samples, sample].slice(-SYNC_SAMPLE_COUNT);
  return {
    samples,
    pending: [],
    offset: computeOffset(samples),
    restartedAt: restarts ? sample.receivedAt : sync.restartedAt,
  };
}

function judgeBuzz(
  clientAt: number,
  offset: number,
  samples: readonly SyncSample[],
  receivedAt: number,
  armedAt: number,
): number {
  // Only a host clock that stepped back can receive a buzz before arming.
  if (receivedAt < armedAt) return armedAt;
  const claimedAt = boundBuzzTime(
    correctTimestamp(clientAt, offset),
    receivedAt,
    largestRoundTrip(samples),
    BUZZ_LATENCY_MARGIN_MS,
  );
  // The cap below must not lift a press from before arming into the round.
  if (claimedAt < armedAt) return claimedAt;
  return boundBuzzTime(claimedAt, receivedAt, trustedRoundTrip(samples), BUZZ_LATENCY_MARGIN_MS);
}

const failedConnection = (): Result<HostTransport, TransportError> => err('connectionFailed');

export function createHostStore(deps: HostStoreDeps): HostStore {
  const { transport, clock, code } = deps;
  const createPlayerId = deps.createPlayerId ?? randomPlayerId;
  const random = deps.random ?? createBrowserRandom();
  const proofCrypto = deps.crypto ?? createBrowserCrypto();

  const store: HostStore = createStore<HostState>()(() => ({
    status: 'opening',
    error: null,
    room: createRoom(code),
    arm,
    judge,
    undoJudgment,
    endQuestion,
    endGame,
    removePlayer,
    startNewGame,
    closeRoom,
    close,
  }));

  let closed = false;
  let hostTransport: HostTransport | null = null;
  let unsubscribes: Unsubscribe[] = [];
  let buzzTimer: ReturnType<typeof setTimeout> | null = null;
  let syncTimer: ReturnType<typeof setInterval> | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let lastHeartbeatCheckAt = 0;
  let nextPingId = 0;
  let draining = false;
  const pendingEvents: RoomEvent[] = [];
  const playerByPeer = new Map<PeerId, PlayerId>();
  const peerByPlayer = new Map<PlayerId, PeerId>();
  const secretByPlayer = new Map<PlayerId, string>();
  const challengeByPeer = new Map<PeerId, PendingChallenge>();
  const lastHeardByPeer = new Map<PeerId, number>();
  const joinDeadlineByPeer = new Map<PeerId, number>();
  const failedRejoinsByPeer = new Map<PeerId, number>();
  const syncByPeer = new Map<PeerId, PeerSync>();
  const lastViewByPeer = new Map<PeerId, string>();
  const joinTimerByPeer = new Map<PeerId, ReturnType<typeof setTimeout>>();
  const pingTimerByPeer = new Map<PeerId, ReturnType<typeof setTimeout>>();

  function dispatch(event: RoomEvent): void {
    pendingEvents.push(event);
    if (draining) return;
    draining = true;
    try {
      for (let next = pendingEvents.shift(); next !== undefined; next = pendingEvents.shift()) {
        applyEvent(next);
      }
    } finally {
      draining = false;
      pendingEvents.length = 0;
    }
  }

  function applyEvent(event: RoomEvent): void {
    if (closed) return;
    const current = store.getState().room;
    const next = reduceRoom(current, event);
    if (next !== current) {
      store.setState({ room: next });
      sendSnapshots(next);
    }
    reconcileBuzzWindow();
  }

  function sendSnapshots(room: RoomState): void {
    for (const [peer, playerId] of playerByPeer) {
      const state = viewFor(room, playerId);
      const view = JSON.stringify(state);
      // An unchanged snapshot would still reveal, by arriving, that a rival pressed.
      if (lastViewByPeer.get(peer) === view) continue;
      lastViewByPeer.set(peer, view);
      hostTransport?.send(peer, { type: 'snapshot', state });
    }
  }

  function reconcileBuzzWindow(): void {
    const { room } = store.getState();
    const shouldRun = !closed && room.phase === 'armed' && room.candidates.length > 0;
    if (!shouldRun) {
      clearBuzzTimer();
      return;
    }
    if (buzzTimer !== null) return;
    buzzTimer = setTimeout(() => {
      buzzTimer = null;
      dispatch({ type: 'buzzWindowClosed' });
    }, BUZZ_WINDOW_MS);
  }

  function clearBuzzTimer(): void {
    if (buzzTimer === null) return;
    clearTimeout(buzzTimer);
    buzzTimer = null;
  }

  function sendPing(peer: PeerId, sync: PeerSync): void {
    nextPingId += 1;
    const pingId = nextPingId;
    // Each ping keeps its own send time, so a link slower than the retry still gets true samples.
    const unanswered = burstIsComplete(sync) ? [] : sync.pending;
    const pending = [...unanswered, { pingId, sentAt: clock() }].slice(-MAX_PENDING_PINGS);
    const updated = { ...sync, pending };
    syncByPeer.set(peer, updated);
    startPingTimer(peer, updated);
    hostTransport?.send(peer, { type: 'syncPing', pingId });
  }

  function clearPingTimer(peer: PeerId): void {
    clearTimeout(pingTimerByPeer.get(peer));
    pingTimerByPeer.delete(peer);
  }

  function startPingTimer(peer: PeerId, sync: PeerSync): void {
    clearPingTimer(peer);
    if (burstIsComplete(sync)) return;
    const timer = setTimeout(() => {
      sendPing(peer, sync);
    }, PING_RETRY_MS);
    pingTimerByPeer.set(peer, timer);
  }

  function sendPeriodicPings(): void {
    for (const peer of [...syncByPeer.keys()]) {
      const sync = syncByPeer.get(peer);
      if (sync === undefined) continue;
      const burstIsRunning = sync.pending.length > 0 && !burstIsComplete(sync);
      if (burstIsRunning) continue;
      sendPing(peer, sync);
    }
  }

  function clearJoinTimer(peer: PeerId): void {
    clearTimeout(joinTimerByPeer.get(peer));
    joinTimerByPeer.delete(peer);
  }

  function startJoinTimer(peer: PeerId, delayMs = UNJOINED_PEER_TIMEOUT_MS): void {
    clearJoinTimer(peer);
    const timer = setTimeout(() => {
      joinTimerByPeer.delete(peer);
      hostTransport?.disconnect(peer);
    }, delayMs);
    joinTimerByPeer.set(peer, timer);
  }

  function handleConnected(peer: PeerId): void {
    lastHeardByPeer.set(peer, clock());
    joinDeadlineByPeer.set(peer, clock() + UNJOINED_PEER_TIMEOUT_MS);
    startJoinTimer(peer);
    sendPing(peer, { samples: [], pending: [], offset: null, restartedAt: null });
  }

  function forgetPeer(peer: PeerId): PlayerId | undefined {
    clearJoinTimer(peer);
    clearPingTimer(peer);
    clearChallenge(peer);
    syncByPeer.delete(peer);
    lastViewByPeer.delete(peer);
    lastHeardByPeer.delete(peer);
    joinDeadlineByPeer.delete(peer);
    failedRejoinsByPeer.delete(peer);
    const playerId = playerByPeer.get(peer);
    playerByPeer.delete(peer);
    if (playerId !== undefined && peerByPlayer.get(playerId) === peer) {
      peerByPlayer.delete(playerId);
    }
    return playerId;
  }

  function handleDisconnected(peer: PeerId): void {
    const playerId = forgetPeer(peer);
    if (playerId === undefined) return;
    dispatch({ type: 'playerAway', playerId });
  }

  function clearChallenge(peer: PeerId): void {
    const pending = challengeByPeer.get(peer);
    if (pending === undefined) return;
    clearTimeout(pending.timer);
    challengeByPeer.delete(peer);
  }

  function rejectRejoin(peer: PeerId, reason: RejoinError): void {
    hostTransport?.send(peer, { type: 'rejoinRejected', reason });
    const deadline = joinDeadlineByPeer.get(peer);
    if (deadline === undefined || playerByPeer.has(peer)) return;
    const failures = (failedRejoinsByPeer.get(peer) ?? 0) + 1;
    failedRejoinsByPeer.set(peer, failures);
    if (failures >= MAX_FAILED_REJOINS) {
      hostTransport?.disconnect(peer);
      return;
    }
    // A rejection must not stretch the time an unproven connection may stay open.
    if (!joinTimerByPeer.has(peer)) startJoinTimer(peer, Math.max(0, deadline - clock()));
  }

  function handleMessage(peer: PeerId, message: PlayerMessage): void {
    if (lastHeardByPeer.has(peer)) lastHeardByPeer.set(peer, clock());
    switch (message.type) {
      case 'join':
        handleJoin(peer, message.name);
        return;
      case 'syncPong':
        handleSyncPong(peer, message.pingId, message.clientAt);
        return;
      case 'buzz':
        handleBuzz(peer, message.clientAt, message.opening);
        return;
      case 'rejoin':
        handleRejoin(peer, message.playerId);
        return;
      case 'rejoinProof':
        handleRejoinProof(peer, message.proof);
        return;
      default: {
        const unreachable: never = message;
        return unreachable;
      }
    }
  }

  function handleJoin(peer: PeerId, name: string): void {
    if (playerByPeer.has(peer)) return;
    const checked = checkJoin(store.getState().room, name);
    if (!checked.success) {
      hostTransport?.send(peer, { type: 'joinRejected', reason: checked.error });
      return;
    }
    const secret = generateToken(random);
    if (!secret.success) {
      hostTransport?.disconnect(peer);
      return;
    }
    const playerId = createPlayerId();
    clearJoinTimer(peer);
    clearChallenge(peer);
    playerByPeer.set(peer, playerId);
    hostTransport?.send(peer, { type: 'joinAccepted', playerId });
    hostTransport?.send(peer, { type: 'seatGranted', seatSecret: secret.data });
    // The send can drop the peer synchronously; joining it now would leave a ghost.
    if (playerByPeer.get(peer) !== playerId) return;
    secretByPlayer.set(playerId, secret.data);
    peerByPlayer.set(playerId, peer);
    dispatch({ type: 'playerJoined', player: { id: playerId, name: checked.data } });
  }

  function handleRejoin(peer: PeerId, playerId: PlayerId): void {
    if (playerByPeer.has(peer) || challengeByPeer.has(peer)) return;
    if (!seatExists(playerId)) {
      rejectRejoin(peer, 'seatGone');
      return;
    }
    const challenge = generateToken(random);
    if (!challenge.success) {
      hostTransport?.disconnect(peer);
      return;
    }
    clearJoinTimer(peer);
    const timer = setTimeout(() => {
      challengeByPeer.delete(peer);
      rejectRejoin(peer, 'proofFailed');
    }, CHALLENGE_LIFETIME_MS);
    challengeByPeer.set(peer, { playerId, challenge: challenge.data, timer });
    hostTransport?.send(peer, { type: 'rejoinChallenge', challenge: challenge.data });
  }

  function seatExists(playerId: PlayerId): boolean {
    const { room } = store.getState();
    return secretByPlayer.has(playerId) && room.players.some((player) => player.id === playerId);
  }

  function handleRejoinProof(peer: PeerId, proof: string): void {
    if (playerByPeer.has(peer)) return;
    const pending = challengeByPeer.get(peer);
    if (pending === undefined) {
      rejectRejoin(peer, 'proofFailed');
      return;
    }
    clearChallenge(peer);
    const secret = secretByPlayer.get(pending.playerId);
    if (secret === undefined) {
      rejectRejoin(peer, 'seatGone');
      return;
    }
    void verifyProof(proofCrypto, secret, pending.challenge, proof).then((valid) => {
      finishRejoin(peer, pending.playerId, valid);
    });
  }

  function finishRejoin(peer: PeerId, playerId: PlayerId, valid: boolean): void {
    if (closed || !lastHeardByPeer.has(peer) || playerByPeer.has(peer)) return;
    if (!valid) {
      rejectRejoin(peer, 'proofFailed');
      return;
    }
    if (!seatExists(playerId)) {
      rejectRejoin(peer, 'seatGone');
      return;
    }
    clearJoinTimer(peer);
    const previous = peerByPlayer.get(playerId);
    if (previous !== undefined) replaceConnection(previous);
    playerByPeer.set(peer, playerId);
    peerByPlayer.set(playerId, peer);
    dispatch({ type: 'playerBack', playerId });
    sendSnapshots(store.getState().room);
  }

  function replaceConnection(peer: PeerId): void {
    hostTransport?.send(peer, { type: 'seatReplaced' });
    forgetPeer(peer);
    hostTransport?.disconnect(peer);
  }

  function checkHeartbeats(): void {
    const now = clock();
    const sinceLastCheck = now - lastHeartbeatCheckAt;
    lastHeartbeatCheckAt = now;
    // A stalled or sleeping host did not hear anyone, so the silence proves nothing.
    if (sinceLastCheck < 0 || sinceLastCheck > HEARTBEAT_CHECK_MS * 3) {
      for (const peer of lastHeardByPeer.keys()) lastHeardByPeer.set(peer, now);
      return;
    }
    for (const peer of [...playerByPeer.keys()]) {
      const heardAt = lastHeardByPeer.get(peer);
      if (heardAt === undefined || now - heardAt <= HEARTBEAT_LIMIT_MS) continue;
      handleDisconnected(peer);
      hostTransport?.disconnect(peer);
    }
  }

  function handleSyncPong(peer: PeerId, pingId: number, clientAt: number): void {
    const sync = syncByPeer.get(peer);
    const pending = sync?.pending.find((ping) => ping.pingId === pingId);
    if (!sync || !pending) return;
    clearPingTimer(peer);
    const sample: SyncSample = { sentAt: pending.sentAt, clientAt, receivedAt: clock() };
    if (!isValidSample(sample)) {
      // Waiting for the periodic ping keeps a bad host clock from causing a tight ping loop.
      syncByPeer.set(peer, { ...sync, pending: [] });
      return;
    }
    const updated = addSample(sync, sample);
    syncByPeer.set(peer, updated);
    if (!burstIsComplete(updated)) sendPing(peer, updated);
  }

  function handleBuzz(peer: PeerId, clientAt: number, opening: number): void {
    const playerId = playerByPeer.get(peer);
    const sync = syncByPeer.get(peer);
    if (playerId === undefined || sync === undefined || sync.offset === null) return;
    const { room } = store.getState();
    if (room.phase !== 'armed') return;
    const correctedAt = judgeBuzz(clientAt, sync.offset, sync.samples, clock(), room.armedAt);
    dispatch({ type: 'buzzReceived', playerId, correctedAt, opening });
  }

  function dispatchIfOpen(event: RoomEvent): void {
    if (store.getState().status !== 'open') return;
    dispatch(event);
  }

  function arm(): void {
    dispatchIfOpen({ type: 'armed', at: clock() });
  }

  function judge(opening: number, verdict: Judgment['verdict']): void {
    dispatchIfOpen({ type: 'judged', opening, verdict, at: clock() });
  }

  function undoJudgment(opening: number): void {
    dispatchIfOpen({ type: 'judgmentUndone', opening });
  }

  function endQuestion(): void {
    dispatchIfOpen({ type: 'questionEnded' });
  }

  function endGame(): void {
    dispatchIfOpen({ type: 'gameEnded' });
  }

  function removePlayer(playerId: PlayerId): void {
    if (store.getState().status !== 'open') return;
    dispatch({ type: 'playerRemoved', playerId });
    if (store.getState().room.players.some((player) => player.id === playerId)) return;
    secretByPlayer.delete(playerId);
  }

  function startNewGame(): void {
    dispatchIfOpen({ type: 'newGameStarted' });
  }

  function closeRoom(): void {
    shutDown((open) => {
      open.closeAfter({ type: 'roomClosed' });
    });
  }

  function close(): void {
    shutDown((open) => {
      open.close();
    });
  }

  function shutDown(endConnections: (open: HostTransport) => void): void {
    if (closed) return;
    closed = true;
    clearBuzzTimer();
    clearInterval(syncTimer);
    clearInterval(heartbeatTimer);
    for (const pending of challengeByPeer.values()) clearTimeout(pending.timer);
    challengeByPeer.clear();
    lastHeardByPeer.clear();
    joinDeadlineByPeer.clear();
    failedRejoinsByPeer.clear();
    peerByPlayer.clear();
    secretByPlayer.clear();
    for (const timer of joinTimerByPeer.values()) clearTimeout(timer);
    joinTimerByPeer.clear();
    for (const timer of pingTimerByPeer.values()) clearTimeout(timer);
    pingTimerByPeer.clear();
    playerByPeer.clear();
    syncByPeer.clear();
    lastViewByPeer.clear();
    for (const unsubscribe of unsubscribes) unsubscribe();
    unsubscribes = [];
    if (hostTransport !== null) endConnections(hostTransport);
    hostTransport = null;
    store.setState({ status: 'closed' });
  }

  transport
    .host(code)
    .catch(failedConnection)
    .then((result) => {
      if (closed) {
        if (result.success) result.data.close();
        return;
      }
      if (!result.success) {
        store.setState({ status: 'failed', error: result.error });
        return;
      }
      hostTransport = result.data;
      unsubscribes = [
        result.data.onMessage(handleMessage),
        result.data.onPeerConnected(handleConnected),
        result.data.onPeerDisconnected(handleDisconnected),
      ];
      syncTimer = setInterval(sendPeriodicPings, SYNC_INTERVAL_MS);
      lastHeartbeatCheckAt = clock();
      heartbeatTimer = setInterval(checkHeartbeats, HEARTBEAT_CHECK_MS);
      store.setState({ status: 'open' });
    });

  return store;
}
