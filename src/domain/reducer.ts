import { err, ok, type Result } from './result';
import {
  MAX_NAME_LENGTH,
  MAX_PLAYERS,
  POINTS_PER_CORRECT,
  type BuzzCandidate,
  type JoinError,
  type Judgment,
  type Player,
  type PlayerId,
  type RoomBase,
  type RoomCode,
  type RoomEvent,
  type RoomState,
} from './types';

export function createRoom(code: RoomCode): RoomState {
  return {
    code,
    players: [],
    started: false,
    opening: 0,
    barred: [],
    lastJudgment: null,
    phase: 'idle',
  };
}

export function reduceRoom(state: RoomState, event: RoomEvent): RoomState {
  switch (event.type) {
    case 'playerJoined':
      return joinPlayer(state, event.player);
    case 'playerLeft':
      return leavePlayer(state, event.playerId);
    case 'armed':
      return arm(state, event.at);
    case 'buzzReceived':
      return receiveBuzz(state, event.playerId, event.correctedAt, event.opening);
    case 'buzzWindowClosed':
      return closeBuzzWindow(state);
    case 'judged':
      return judge(state, event.opening, event.verdict, event.at);
    case 'judgmentUndone':
      return undoJudgment(state, event.opening);
    case 'questionEnded':
      return endQuestion(state);
    case 'gameEnded':
      return endGame(state);
    case 'newGameStarted':
      return startNewGame(state);
    default: {
      const unreachable: never = event;
      return unreachable;
    }
  }
}

// \p{DI} and U+2800 cover characters that look blank but are not in \p{C}.
const INVISIBLE = /[\p{C}\p{DI}\u2800]/gu;
const UNSAFE_TO_DISPLAY = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

function canonicalName(name: string): string {
  return name.replace(INVISIBLE, '').normalize('NFKC').trim().toLowerCase();
}

function displayName(name: string): string {
  return name.replace(UNSAFE_TO_DISPLAY, '').trim();
}

export function checkJoin(state: RoomState, rawName: string): Result<string, JoinError> {
  const canonical = canonicalName(rawName);
  if (canonical.length === 0 || rawName.trim().length > MAX_NAME_LENGTH) return err('invalidName');

  if (state.players.some((player) => canonicalName(player.name) === canonical)) {
    return err('nameTaken');
  }
  if (state.players.length >= MAX_PLAYERS) return err('roomFull');

  return ok(displayName(rawName));
}

function hasPlayer(state: RoomState, playerId: PlayerId): boolean {
  return state.players.some((player) => player.id === playerId);
}

function roomBase(state: RoomState): RoomBase {
  const { code, players, started, opening, barred, lastJudgment } = state;
  return { code, players, started, opening, barred, lastJudgment };
}

function joinPlayer(state: RoomState, { id, name }: Pick<Player, 'id' | 'name'>): RoomState {
  if (hasPlayer(state, id)) return state;
  if (state.players.length >= MAX_PLAYERS) return state;
  const players = [...state.players, { id, name, score: 0 }];
  if (state.phase === 'idle' && state.lastJudgment === null) return { ...state, players };

  switch (state.phase) {
    case 'over':
      return { ...state, players };
    case 'idle': // Undo can still bring this question back.
    case 'armed':
    case 'locked':
      // Without this bar, a locked-out player could leave and join again for another try.
      return {
        ...state,
        players,
        barred: [...state.barred, { playerId: id, reason: 'joinedLate' }],
      };
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
}

function leavePlayer(state: RoomState, playerId: PlayerId): RoomState {
  if (!hasPlayer(state, playerId)) return state;
  const remaining = {
    players: state.players.filter((player) => player.id !== playerId),
    barred: state.barred.filter((bar) => bar.playerId !== playerId),
    lastJudgment: state.lastJudgment?.playerId === playerId ? null : state.lastJudgment,
  };

  switch (state.phase) {
    case 'idle':
    case 'over':
      return { ...state, ...remaining };
    case 'armed': {
      const candidates = state.candidates.filter((candidate) => candidate.playerId !== playerId);
      const next = { ...state, ...remaining, candidates };
      if (anyoneMayBuzz(next)) return next;
      // A wrong judgment must stay undoable when a rival's leave ends the question.
      return next.lastJudgment === null ? endQuestion(next) : { ...roomBase(next), phase: 'idle' };
    }
    case 'locked': {
      const next = { ...state, ...remaining };
      return state.winnerId === playerId ? endQuestion(next) : next;
    }
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
}

function isBarred(room: Pick<RoomBase, 'barred'>, playerId: PlayerId): boolean {
  return room.barred.some((bar) => bar.playerId === playerId);
}

function anyoneMayBuzz(room: Pick<RoomBase, 'players' | 'barred'>): boolean {
  return room.players.some((player) => !isBarred(room, player.id));
}

function openBuzzer(base: RoomBase, at: number): RoomState {
  return { ...base, opening: base.opening + 1, phase: 'armed', armedAt: at, candidates: [] };
}

function arm(state: RoomState, at: number): RoomState {
  if (state.phase !== 'idle') return state;
  // Otherwise everyone who joins later would sit out a question that nobody can answer.
  if (state.players.length === 0) return state;
  return openBuzzer({ ...roomBase(state), started: true, barred: [], lastJudgment: null }, at);
}

function receiveBuzz(
  state: RoomState,
  playerId: PlayerId,
  correctedAt: number,
  opening: number,
): RoomState {
  if (state.phase !== 'armed') return state;
  // A stalled press can have its time moved into this opening, so the time alone is not enough.
  if (opening !== state.opening) return state;
  if (!hasPlayer(state, playerId) || isBarred(state, playerId)) return state;
  if (correctedAt < state.armedAt) return state;
  if (state.candidates.some((candidate) => candidate.playerId === playerId)) return state;
  return { ...state, candidates: [...state.candidates, { playerId, correctedAt }] };
}

function closeBuzzWindow(state: RoomState): RoomState {
  if (state.phase !== 'armed') return state;
  if (state.candidates.length === 0) return state;
  return {
    ...roomBase(state),
    lastJudgment: null,
    phase: 'locked',
    winnerId: pickWinner(state.candidates).playerId,
  };
}

function pickWinner(candidates: readonly BuzzCandidate[]): BuzzCandidate {
  return candidates.reduce((best, candidate) => (isEarlier(candidate, best) ? candidate : best));
}

function isEarlier(candidate: BuzzCandidate, other: BuzzCandidate): boolean {
  if (candidate.correctedAt !== other.correctedAt) return candidate.correctedAt < other.correctedAt;
  return candidate.playerId < other.playerId;
}

function judge(
  state: RoomState,
  opening: number,
  verdict: Judgment['verdict'],
  at: number,
): RoomState {
  if (state.phase !== 'locked') return state;
  if (opening !== state.opening) return state;

  switch (verdict) {
    case 'correct':
      return acceptAnswer(state, state.winnerId);
    case 'incorrect':
      return refuseAnswer(state, state.winnerId, at);
    default: {
      const unreachable: never = verdict;
      return unreachable;
    }
  }
}

function acceptAnswer(state: RoomState, winnerId: PlayerId): RoomState {
  return {
    ...roomBase(state),
    players: state.players.map((player) =>
      player.id === winnerId ? { ...player, score: player.score + POINTS_PER_CORRECT } : player,
    ),
    lastJudgment: { playerId: winnerId, verdict: 'correct', points: POINTS_PER_CORRECT },
    phase: 'idle',
  };
}

function refuseAnswer(state: RoomState, winnerId: PlayerId, at: number): RoomState {
  const base: RoomBase = {
    ...roomBase(state),
    barred: [...state.barred, { playerId: winnerId, reason: 'incorrect' }],
    lastJudgment: { playerId: winnerId, verdict: 'incorrect', points: 0 },
  };
  return anyoneMayBuzz(base) ? openBuzzer(base, at) : { ...base, phase: 'idle' };
}

function undoJudgment(state: RoomState, opening: number): RoomState {
  if (state.phase !== 'idle' && state.phase !== 'armed') return state;
  if (state.lastJudgment === null || opening !== state.opening) return state;
  const { playerId, points } = state.lastJudgment;
  return {
    ...roomBase(state),
    players: state.players.map((player) =>
      player.id === playerId ? { ...player, score: player.score - points } : player,
    ),
    barred: state.barred.filter((bar) => bar.playerId !== playerId),
    lastJudgment: null,
    phase: 'locked',
    winnerId: playerId,
  };
}

function endQuestion(state: RoomState): RoomState {
  if (state.phase !== 'armed' && state.phase !== 'locked') return state;
  return { ...roomBase(state), barred: [], lastJudgment: null, phase: 'idle' };
}

function endGame(state: RoomState): RoomState {
  if (state.phase !== 'idle' || !state.started) return state;
  return {
    ...roomBase(state),
    phase: 'over',
    standings: state.players.map(({ id, name, score }) => ({ playerId: id, name, score })),
  };
}

function startNewGame(state: RoomState): RoomState {
  if (state.phase !== 'over') return state;
  return {
    ...roomBase(state),
    players: state.players.map((player) => ({ ...player, score: 0 })),
    started: false,
    barred: [],
    lastJudgment: null,
    phase: 'idle',
  };
}
