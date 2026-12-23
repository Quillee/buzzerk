import type { Player, PlayerId, RoomState } from '../domain/types';

export type LastResult =
  | { readonly verdict: 'correct'; readonly name: string; readonly points: number }
  | { readonly verdict: 'incorrect'; readonly isOwn: boolean };

export type BuzzerView =
  | { readonly kind: 'waiting' }
  | { readonly kind: 'between'; readonly last: LastResult | null }
  | {
      readonly kind: 'armed';
      readonly hasBuzzed: boolean;
      readonly isConfirmed: boolean;
      readonly wrongName: string | null;
    }
  | { readonly kind: 'won' }
  | { readonly kind: 'rival'; readonly winnerName: string }
  | {
      readonly kind: 'lockedOut';
      readonly winnerName: string | null;
      readonly wasJustWrong: boolean;
    }
  | { readonly kind: 'late'; readonly winnerName: string | null };

type QuestionRoom = Extract<RoomState, { readonly phase: 'armed' | 'locked' }>;

export function findWinnerName(players: readonly Player[], playerId: PlayerId): string {
  return players.find((player) => player.id === playerId)?.name ?? 'Another player';
}

export function deriveBuzzerView(
  room: RoomState | null,
  playerId: PlayerId | null,
  pressedOpening: number | null = null,
): BuzzerView {
  if (room === null) return { kind: 'waiting' };
  switch (room.phase) {
    case 'over':
      return { kind: 'waiting' };
    case 'idle':
      // Barred entries in an idle room are left over from the finished question.
      return room.started
        ? { kind: 'between', last: lastResult(room, playerId) }
        : { kind: 'waiting' };
    case 'armed': {
      const bar = barredView(room, playerId);
      if (bar !== null) return bar;
      const isConfirmed = room.candidates.some((candidate) => candidate.playerId === playerId);
      return {
        kind: 'armed',
        hasBuzzed: isConfirmed || pressedOpening === room.opening,
        isConfirmed,
        wrongName: wrongRivalName(room, playerId),
      };
    }
    case 'locked': {
      if (room.winnerId === playerId) return { kind: 'won' };
      return (
        barredView(room, playerId) ?? {
          kind: 'rival',
          winnerName: findWinnerName(room.players, room.winnerId),
        }
      );
    }
    default: {
      const unreachable: never = room;
      return unreachable;
    }
  }
}

function barredView(room: QuestionRoom, playerId: PlayerId | null): BuzzerView | null {
  const bar = room.barred.find((candidate) => candidate.playerId === playerId);
  if (bar === undefined) return null;
  const winnerName = room.phase === 'locked' ? findWinnerName(room.players, room.winnerId) : null;
  switch (bar.reason) {
    case 'incorrect':
      return {
        kind: 'lockedOut',
        winnerName,
        wasJustWrong: room.lastJudgment?.playerId === playerId,
      };
    case 'joinedLate':
      return { kind: 'late', winnerName };
    default: {
      const unreachable: never = bar.reason;
      return unreachable;
    }
  }
}

function wrongRivalName(room: QuestionRoom, playerId: PlayerId | null): string | null {
  const judgment = room.lastJudgment;
  if (judgment?.verdict !== 'incorrect' || judgment.playerId === playerId) return null;
  return findWinnerName(room.players, judgment.playerId);
}

function lastResult(room: RoomState, playerId: PlayerId | null): LastResult | null {
  const judgment = room.lastJudgment;
  if (judgment === null) return null;
  switch (judgment.verdict) {
    case 'correct':
      return {
        verdict: 'correct',
        name: findWinnerName(room.players, judgment.playerId),
        points: judgment.points,
      };
    case 'incorrect':
      return { verdict: 'incorrect', isOwn: judgment.playerId === playerId };
    default: {
      const unreachable: never = judgment.verdict;
      return unreachable;
    }
  }
}
