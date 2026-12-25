import { wouldPassCap } from './judgment';
import { err, ok, type Result } from './result';
import {
  DEFAULT_ROOM_SETTINGS,
  MAX_NAME_LENGTH,
  MAX_PLAYERS,
  MAX_SCORE,
  MULTIPLIERS,
  POINTS_PER_CORRECT,
  type BuzzCandidate,
  type JoinError,
  type Multiplier,
  type Player,
  type PlayerId,
  type Presence,
  type RoomBase,
  type RoomCode,
  type RoomEvent,
  type RoomSettings,
  type RoomState,
} from './types';

export function createRoom(
  code: RoomCode,
  settings: RoomSettings = DEFAULT_ROOM_SETTINGS,
): RoomState {
  return {
    code,
    settings,
    players: [],
    started: false,
    opening: 0,
    barred: [],
    lastJudgment: null,
    phase: 'idle',
    interrupted: false,
  };
}

export function reduceRoom(state: RoomState, event: RoomEvent): RoomState {
  switch (event.type) {
    case 'playerJoined':
      return joinPlayer(state, event.player);
    case 'playerAway':
      return setPresence(state, event.playerId, 'away');
    case 'playerBack':
      return setPresence(state, event.playerId, 'connected');
    case 'playerRemoved':
      return removePlayer(state, event.playerId);
    case 'roomRestored':
      return restoreRoom(state);
    case 'armed':
      return arm(state, event.at);
    case 'buzzReceived':
      return receiveBuzz(state, event.playerId, event.correctedAt, event.opening);
    case 'buzzWindowClosed':
      return closeBuzzWindow(state);
    case 'judged':
      return judge(state, event);
    case 'scoreEdited':
      return editScore(state, event.playerId, event.score);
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
  const { code, settings, players, started, opening, barred, lastJudgment } = state;
  return { code, settings, players, started, opening, barred, lastJudgment };
}

function joinPlayer(state: RoomState, { id, name }: Pick<Player, 'id' | 'name'>): RoomState {
  if (hasPlayer(state, id)) return state;
  if (state.players.length >= MAX_PLAYERS) return state;
  const players = [...state.players, { id, name, score: 0, presence: 'connected' as const }];
  if (state.phase === 'idle' && !state.interrupted && state.lastJudgment === null)
    return { ...state, players };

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
      return next.lastJudgment === null
        ? endQuestion(next)
        : { ...roomBase(next), phase: 'idle', interrupted: false };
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

function setPresence(state: RoomState, playerId: PlayerId, presence: Presence): RoomState {
  const current = state.players.find((player) => player.id === playerId);
  if (current === undefined || current.presence === presence) return state;
  return {
    ...state,
    players: state.players.map((player) =>
      player.id === playerId ? { ...player, presence } : player,
    ),
  };
}

function removePlayer(state: RoomState, playerId: PlayerId): RoomState {
  const target = state.players.find((player) => player.id === playerId);
  if (target === undefined || target.presence !== 'away') return state;
  return leavePlayer(state, playerId);
}

function restoreRoom(state: RoomState): RoomState {
  const everyoneAway = state.players.every((player) => player.presence === 'away');
  if (everyoneAway && state.phase !== 'armed') return state;
  const players: readonly Player[] = state.players.map((player) => ({
    ...player,
    presence: 'away',
  }));
  if (state.phase === 'armed')
    return { ...roomBase(state), players, phase: 'idle', interrupted: true };
  return { ...state, players };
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
  if (!state.players.some((player) => player.presence === 'connected')) return state;
  if (state.interrupted) return openBuzzer({ ...roomBase(state), started: true }, at);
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

const isMultiplier = (value: unknown): value is Multiplier =>
  MULTIPLIERS.some((multiplier) => multiplier === value);

function judge(state: RoomState, event: Extract<RoomEvent, { type: 'judged' }>): RoomState {
  if (state.phase !== 'locked') return state;
  if (event.opening !== state.opening) return state;

  switch (event.verdict) {
    case 'correct':
      return isMultiplier(event.multiplier)
        ? acceptAnswer(state, state.winnerId, event.multiplier)
        : state;
    case 'incorrect':
      return event.multiplier === undefined ? refuseAnswer(state, state.winnerId, event.at) : state;
    default: {
      const unreachable: never = event;
      return unreachable;
    }
  }
}

function acceptAnswer(state: RoomState, winnerId: PlayerId, multiplier: Multiplier): RoomState {
  const winner = state.players.find((player) => player.id === winnerId);
  if (winner === undefined || wouldPassCap(winner.score, multiplier)) return state;
  const points = multiplier * POINTS_PER_CORRECT;
  return {
    ...roomBase(state),
    players: state.players.map((player) =>
      player.id === winnerId ? { ...player, score: player.score + points } : player,
    ),
    lastJudgment: { playerId: winnerId, verdict: 'correct', points },
    phase: 'idle',
    interrupted: false,
  };
}

function refuseAnswer(state: RoomState, winnerId: PlayerId, at: number): RoomState {
  const base: RoomBase = {
    ...roomBase(state),
    barred: [...state.barred, { playerId: winnerId, reason: 'incorrect' }],
    lastJudgment: { playerId: winnerId, verdict: 'incorrect', points: 0 },
  };
  switch (state.settings.rebuzzRule) {
    case 'lockOutAndReopen':
      return anyoneMayBuzz(base)
        ? openBuzzer(base, at)
        : { ...base, phase: 'idle', interrupted: false };
    case 'wrongEndsQuestion':
      return { ...base, phase: 'idle', interrupted: false };
    default: {
      const unreachable: never = state.settings.rebuzzRule;
      return unreachable;
    }
  }
}

function editScore(state: RoomState, playerId: PlayerId, score: number): RoomState {
  if (state.phase === 'over') return state;
  if (!Number.isSafeInteger(score) || score < 0 || score > MAX_SCORE) return state;
  const target = state.players.find((player) => player.id === playerId);
  if (target === undefined || target.score === score) return state;
  const judged = state.lastJudgment;
  // Its points no longer describe the score, so a later undo could set a wrong value.
  const discardsUndo = judged?.playerId === playerId && judged.verdict === 'correct';
  return {
    ...state,
    players: state.players.map((player) =>
      player.id === playerId ? { ...player, score } : player,
    ),
    lastJudgment: discardsUndo ? null : judged,
  };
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
  if (state.phase === 'idle') return state.interrupted ? clearedIdle(state) : state;
  if (state.phase !== 'armed' && state.phase !== 'locked') return state;
  return { ...roomBase(state), barred: [], lastJudgment: null, phase: 'idle', interrupted: false };
}

function clearedIdle(state: RoomState): RoomState {
  return { ...roomBase(state), barred: [], lastJudgment: null, phase: 'idle', interrupted: false };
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
    interrupted: false,
  };
}
