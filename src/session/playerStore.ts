import { createStore, type StoreApi } from 'zustand/vanilla';
import type { HostMessage, RejoinError } from '../domain/protocol';
import { err, type Result } from '../domain/result';
import type { PlayerTransport, Transport, TransportError, Unsubscribe } from '../domain/transport';
import type { JoinError, PlayerId, RoomCode, RoomState } from '../domain/types';
import { createBrowserCrypto } from '../recovery/browserPorts';
import type { ProofCrypto } from '../recovery/ports';
import type { PlayerSeats, SavedSeat, SeatOffer } from '../recovery/savedSessions';
import { computeProof } from '../recovery/seatProof';
import type { Clock } from './clock';
import { HEARTBEAT_CHECK_MS, HEARTBEAT_LIMIT_MS } from './hostStore';

export const JOIN_REPLY_TIMEOUT_MS = 10_000;
export const PRESS_CONFIRM_TIMEOUT_MS = 2_000;
export const RECONNECT_GRACE_MS = 2 * 60_000;
export const RETRY_FIRST_DELAY_MS = 1_000;
export const RETRY_MAX_DELAY_MS = 5_000;

export type PlayerStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'failed'
  | 'hostGone'
  | 'roomClosed'
  | 'reconnecting'
  | 'seatLost';

// Still trying, within the grace period.
export type ReconnectReason = 'reconnecting' | 'hostAway' | 'noConnection' | 'hostUnreachable';
// Status roomClosed: the host said so, or the grace period ended after this last failure.
export type ClosedReason = 'hostClosed' | 'roomNotFound' | 'brokerUnreachable' | 'hostUnreachable';
// Status seatLost: a final answer. The saved seat stays; only leaving or a new join drops it.
export type SeatLostReason = 'seatGone' | 'replaced' | 'proofFailed' | 'insecurePage';
export type PlayerReason = ReconnectReason | ClosedReason | SeatLostReason;

export type PlayerState = {
  readonly status: PlayerStatus;
  readonly error: TransportError | null;
  readonly joinError: JoinError | null;
  readonly reason: PlayerReason | null;
  // Clock time at which the wait for an away host ends; set only while reconnecting.
  readonly graceEndsAt: number | null;
  readonly playerId: PlayerId | null;
  readonly room: RoomState | null;
  readonly pressedOpening: number | null;
  readonly join: (code: RoomCode, name: string) => Promise<void>;
  readonly buzz: () => void;
  // Tears the session down but keeps the saved seat, for a page that is going away.
  readonly close: () => void;
  // A deliberate leave: forgets this tab's saved seat, then closes.
  readonly leave: () => void;
  // Tries now: for coming back online, returning to the page, or "Try again" after the wait.
  readonly retry: () => void;
  readonly offersFor: (code: RoomCode) => readonly SeatOffer[];
  readonly claimSeat: (code: RoomCode, playerId: PlayerId) => void;
};

export type PlayerStore = StoreApi<PlayerState>;

export type PlayerStoreDeps = {
  readonly transport: Transport;
  readonly clock: Clock;
  // Without saved seats the store keeps the F01 behaviour: a lost link ends the session.
  readonly seats?: PlayerSeats;
  readonly crypto?: ProofCrypto;
  // In [0, 1); spreads the retry waits so that many phones do not arrive together.
  readonly jitter?: () => number;
};

type Seat = {
  readonly code: RoomCode;
  readonly playerId: PlayerId;
  readonly name: string;
  readonly secret: string;
};

type Handshake = 'awaitingChallenge' | 'awaitingSnapshot';

const toSeat = (saved: SavedSeat): Seat => ({
  code: saved.code,
  playerId: saved.playerId,
  name: saved.name,
  secret: saved.seatSecret,
});

const closedReasonOf = (reason: ReconnectReason | null): ClosedReason => {
  switch (reason) {
    case 'hostAway':
      return 'roomNotFound';
    case 'noConnection':
      return 'brokerUnreachable';
    case 'reconnecting':
    case 'hostUnreachable':
    case null:
      return 'hostUnreachable';
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
};

const reasonOfFailure = (error: TransportError): ReconnectReason => {
  switch (error) {
    case 'roomNotFound':
      return 'hostAway';
    case 'brokerUnreachable':
      return 'noConnection';
    case 'codeTaken':
    case 'connectionFailed':
      return 'hostUnreachable';
    default: {
      const unreachable: never = error;
      return unreachable;
    }
  }
};

const failedConnection = (): Result<PlayerTransport, TransportError> => err('connectionFailed');

function mayPress(room: RoomState, playerId: PlayerId | null): boolean {
  if (room.phase !== 'armed') return false;
  if (room.barred.some((bar) => bar.playerId === playerId)) return false;
  return !room.candidates.some((candidate) => candidate.playerId === playerId);
}

export function createPlayerStore(deps: PlayerStoreDeps): PlayerStore {
  const { transport, clock, seats } = deps;
  const proofCrypto = deps.crypto ?? createBrowserCrypto();
  const jitter = deps.jitter ?? Math.random;
  const resilient = seats !== undefined;

  const store: PlayerStore = createStore<PlayerState>()(() => ({
    status: 'idle',
    error: null,
    joinError: null,
    reason: null,
    graceEndsAt: null,
    playerId: null,
    room: null,
    pressedOpening: null,
    join,
    buzz,
    close,
    leave,
    retry,
    offersFor,
    claimSeat,
  }));

  let attempt = 0;
  let runningAttempt: number | null = null;
  let connection: PlayerTransport | null = null;
  let handshake: Handshake | null = null;
  let seat: Seat | null = null;
  let staleSeat: Seat | null = null;
  let joining: { readonly code: RoomCode; readonly name: string } | null = null;
  let failedCount = 0;
  let proofRefused = false;
  let lastFailure: ReconnectReason | null = null;
  let lastHeardAt = 0;
  let lastCheckAt = 0;
  let unsubscribes: Unsubscribe[] = [];
  let joinTimer: ReturnType<typeof setTimeout> | null = null;
  let pressTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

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

  function clearRecoveryTimers(): void {
    if (retryTimer !== null) clearTimeout(retryTimer);
    if (graceTimer !== null) clearTimeout(graceTimer);
    retryTimer = null;
    graceTimer = null;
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
    handshake = null;
    for (const unsubscribe of unsubscribes) unsubscribe();
    unsubscribes = [];
    clearJoinTimer();
    clearPressTimer();
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
    return current;
  }

  function handleHostMessage(message: HostMessage): void {
    lastHeardAt = clock();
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
        handleSeatGranted(message.seatSecret);
        return;
      case 'rejoinChallenge':
        handleChallenge(message.challenge);
        return;
      case 'rejoinRejected':
        handleRejoinRejected(message.reason);
        return;
      case 'seatReplaced':
        if (isLinked()) loseSeat('replaced');
        return;
      case 'playerRemoved':
        if (isLinked()) loseSeat('seatGone');
        return;
      default: {
        const unreachable: never = message;
        return unreachable;
      }
    }
  }

  function isLinked(): boolean {
    const { status } = store.getState();
    return connection !== null && (status === 'connected' || status === 'reconnecting');
  }

  function handleJoinAccepted(playerId: PlayerId): void {
    if (store.getState().status !== 'connecting') return;
    clearJoinTimer();
    store.setState({ status: 'connected', playerId });
    startHeartbeat();
  }

  function handleJoinRejected(reason: JoinError): void {
    if (store.getState().status !== 'connecting') return;
    detach()?.close();
    store.setState({ status: 'idle', joinError: reason });
  }

  function handleSeatGranted(secret: string): void {
    const { status, playerId } = store.getState();
    if (!resilient || joining === null || status !== 'connected' || playerId === null) return;
    if (seat !== null) return;
    seat = { code: joining.code, playerId, name: joining.name, secret };
    seats.save({ code: seat.code, playerId, name: seat.name, seatSecret: secret });
    const replaced = staleSeat;
    staleSeat = null;
    if (replaced !== null && replaced.code === seat.code && replaced.playerId !== playerId) {
      seats.remove(replaced.code, replaced.playerId);
    }
  }

  function handleSnapshot(state: RoomState): void {
    const { status, playerId, pressedOpening } = store.getState();
    if (status === 'reconnecting' && handshake === 'awaitingSnapshot') {
      becomeConnected(state);
      return;
    }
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
    if (status === 'connected' || (status === 'reconnecting' && connection !== null)) {
      detach()?.close();
      clearRecoveryTimers();
      runningAttempt = null;
      store.setState({
        status: 'roomClosed',
        reason: 'hostClosed',
        graceEndsAt: null,
        pressedOpening: null,
      });
      return;
    }
    if (status === 'connecting') {
      detach()?.close();
      store.setState({ status: 'failed', error: 'roomNotFound' });
    }
  }

  function handleDisconnected(): void {
    const { status } = store.getState();
    if (status === 'connected' && seat !== null) {
      beginRecovery(seat);
      return;
    }
    if (status === 'reconnecting') {
      failAttempt('hostUnreachable');
      return;
    }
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

  function startHeartbeat(): void {
    if (!resilient) return;
    lastHeardAt = clock();
    lastCheckAt = lastHeardAt;
    heartbeatTimer = setInterval(checkHeartbeat, HEARTBEAT_CHECK_MS);
  }

  function checkHeartbeat(): void {
    const now = clock();
    const sinceLastCheck = now - lastCheckAt;
    lastCheckAt = now;
    // A stalled or sleeping page did not hear anyone, so the silence proves nothing.
    if (sinceLastCheck < 0 || sinceLastCheck > HEARTBEAT_CHECK_MS * 3) {
      lastHeardAt = now;
      return;
    }
    if (now - lastHeardAt <= HEARTBEAT_LIMIT_MS) return;
    handleDisconnected();
  }

  function beginRecovery(target: Seat): void {
    attempt += 1;
    runningAttempt = null;
    detach()?.close();
    clearRecoveryTimers();
    seat = target;
    failedCount = 0;
    proofRefused = false;
    lastFailure = null;
    const graceEndsAt = clock() + RECONNECT_GRACE_MS;
    graceTimer = setTimeout(endGrace, RECONNECT_GRACE_MS);
    store.setState({
      status: 'reconnecting',
      reason: 'reconnecting',
      graceEndsAt,
      error: null,
      joinError: null,
      playerId: target.playerId,
      pressedOpening: null,
    });
    void tryNow();
  }

  async function tryNow(): Promise<void> {
    const target = seat;
    if (target === null || runningAttempt === attempt) return;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
    const current = attempt;
    runningAttempt = current;

    const result = await transport.join(target.code).catch(failedConnection);
    if (current !== attempt) {
      if (result.success) result.data.close();
      return;
    }
    if (!result.success) {
      failAttempt(reasonOfFailure(result.error));
      return;
    }

    connection = result.data;
    handshake = 'awaitingChallenge';
    lastHeardAt = clock();
    unsubscribes = [
      result.data.onMessage(handleHostMessage),
      result.data.onDisconnected(handleDisconnected),
    ];
    joinTimer = setTimeout(() => {
      joinTimer = null;
      failAttempt('hostUnreachable');
    }, JOIN_REPLY_TIMEOUT_MS);
    result.data.send({ type: 'rejoin', playerId: target.playerId });
  }

  function failAttempt(reason: ReconnectReason): void {
    detach()?.close();
    runningAttempt = null;
    lastFailure = reason;
    store.setState({ reason });
    failedCount += 1;
    const base = Math.min(RETRY_MAX_DELAY_MS, RETRY_FIRST_DELAY_MS * 2 ** (failedCount - 1));
    const spread = 0.75 + 0.5 * jitter();
    retryTimer = setTimeout(
      () => {
        retryTimer = null;
        void tryNow();
      },
      Math.min(RETRY_MAX_DELAY_MS, Math.round(base * spread)),
    );
  }

  function endGrace(): void {
    graceTimer = null;
    attempt += 1;
    runningAttempt = null;
    detach()?.close();
    clearRecoveryTimers();
    store.setState({
      status: 'roomClosed',
      reason: closedReasonOf(lastFailure),
      graceEndsAt: null,
      pressedOpening: null,
    });
  }

  function becomeConnected(state: RoomState): void {
    clearJoinTimer();
    clearRecoveryTimers();
    runningAttempt = null;
    handshake = null;
    store.setState({
      status: 'connected',
      reason: null,
      graceEndsAt: null,
      room: state,
      pressedOpening: null,
    });
    startHeartbeat();
  }

  function handleChallenge(challenge: string): void {
    if (store.getState().status !== 'reconnecting' || handshake !== 'awaitingChallenge') return;
    const target = seat;
    if (target === null) return;
    handshake = 'awaitingSnapshot';
    const current = attempt;
    void computeProof(proofCrypto, target.secret, challenge).then((proof) => {
      if (current !== attempt) return;
      if (proof.success) {
        connection?.send({ type: 'rejoinProof', proof: proof.data });
        return;
      }
      loseSeat(proof.error === 'cryptoUnavailable' ? 'insecurePage' : 'proofFailed');
    });
  }

  function handleRejoinRejected(reason: RejoinError): void {
    if (store.getState().status !== 'reconnecting' || handshake === null) return;
    switch (reason) {
      case 'seatGone':
        loseSeat('seatGone');
        return;
      case 'proofFailed':
        // The host also says this when a challenge lapsed, so one refusal is tried again.
        if (proofRefused) {
          loseSeat('proofFailed');
          return;
        }
        proofRefused = true;
        failAttempt('reconnecting');
        return;
      default: {
        const unreachable: never = reason;
        return unreachable;
      }
    }
  }

  function loseSeat(reason: SeatLostReason): void {
    attempt += 1;
    runningAttempt = null;
    detach()?.close();
    clearRecoveryTimers();
    store.setState({ status: 'seatLost', reason, graceEndsAt: null, pressedOpening: null });
  }

  async function join(code: RoomCode, name: string): Promise<void> {
    const { status, reason } = store.getState();
    if (status === 'connecting' || status === 'connected' || status === 'reconnecting') return;

    attempt += 1;
    const current = attempt;
    // A seat another tab took over is that tab's to keep.
    const keptByOtherTab = status === 'seatLost' && reason === 'replaced';
    if (seat !== null && seat.code === code && !keptByOtherTab) staleSeat = seat;
    seat = null;
    joining = { code, name };
    store.setState({
      status: 'connecting',
      error: null,
      joinError: null,
      reason: null,
      graceEndsAt: null,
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

  function retry(): void {
    const { status } = store.getState();
    if (status === 'reconnecting') {
      void tryNow();
      return;
    }
    if (status === 'roomClosed' && seat !== null) beginRecovery(seat);
  }

  function offersFor(code: RoomCode): readonly SeatOffer[] {
    const offers = seats?.listOffers(code);
    return offers?.success === true ? offers.data : [];
  }

  function claimSeat(code: RoomCode, playerId: PlayerId): void {
    const { status } = store.getState();
    if (seats === undefined) return;
    if (status === 'connecting' || status === 'connected' || status === 'reconnecting') return;
    const claimed = seats.claim(code, playerId);
    if (claimed.success) beginRecovery(toSeat(claimed.data));
  }

  function leave(): void {
    const mine = seat ?? loadOwnSeat();
    if (mine !== null) seats?.remove(mine.code, mine.playerId);
    close();
  }

  function loadOwnSeat(): Seat | null {
    const saved = seats?.loadMine();
    return saved?.success === true ? toSeat(saved.data) : null;
  }

  function close(): void {
    attempt += 1;
    runningAttempt = null;
    detach()?.close();
    clearRecoveryTimers();
    seat = null;
    staleSeat = null;
    joining = null;
    store.setState({
      status: 'idle',
      error: null,
      joinError: null,
      reason: null,
      graceEndsAt: null,
      playerId: null,
      room: null,
      pressedOpening: null,
    });
  }

  const resumable = loadOwnSeat();
  if (resumable !== null) beginRecovery(resumable);

  return store;
}
