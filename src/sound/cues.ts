import type { PlayerId, RoomState } from '../domain/types';

export const SOUND_CUES = ['buzzerOpen', 'buzzWon', 'correct', 'wrong', 'gameOver'] as const;

export type SoundCue = (typeof SOUND_CUES)[number];

export type Listener =
  { readonly kind: 'host' } | { readonly kind: 'player'; readonly playerId: PlayerId };

const sameJudgment = (previous: RoomState['lastJudgment'], next: RoomState['lastJudgment']) =>
  previous !== null &&
  next !== null &&
  previous.playerId === next.playerId &&
  previous.verdict === next.verdict &&
  previous.points === next.points;

function judgmentCue(previous: RoomState, next: RoomState): SoundCue | null {
  if (previous.phase !== 'locked') return null;
  if (next.opening < previous.opening) return null;
  const judgment = next.lastJudgment;
  if (judgment === null || sameJudgment(previous.lastJudgment, judgment)) return null;
  switch (judgment.verdict) {
    case 'correct':
      return 'correct';
    case 'incorrect':
      return 'wrong';
    default: {
      const unreachable: never = judgment.verdict;
      return unreachable;
    }
  }
}

function openedBuzzer(previous: RoomState, next: RoomState): boolean {
  if (next.phase !== 'armed') return false;
  return previous.phase !== 'armed' || next.opening > previous.opening;
}

function wonBuzz(previous: RoomState, next: RoomState): boolean {
  if (previous.phase !== 'armed' || next.phase !== 'locked') return false;
  if (next.opening !== previous.opening) return false;
  // An undo also goes from armed to locked, with the judged player back as the winner.
  return previous.lastJudgment?.playerId !== next.winnerId;
}

// Every listener hears the same cues: a player's own win and a rival's share one sound.
export function cuesForChange(
  previous: RoomState | null,
  next: RoomState,
  _listener: Listener,
): readonly SoundCue[] {
  if (previous === null || previous.code !== next.code) return [];
  const cues: SoundCue[] = [];
  const judgment = judgmentCue(previous, next);
  if (judgment !== null) cues.push(judgment);
  if (wonBuzz(previous, next)) cues.push('buzzWon');
  if (openedBuzzer(previous, next)) cues.push('buzzerOpen');
  if (next.phase === 'over' && previous.phase !== 'over') cues.push('gameOver');
  return cues;
}
