import { err, ok, type Result } from '../domain/result';
import { MULTIPLIERS, POINTS_PER_CORRECT, type PlayerId, type RoomState } from '../domain/types';

export type RoomCheckError = 'invalidRoom';

const invalid = err<RoomCheckError>('invalidRoom');

function isPointsFor(verdict: 'correct' | 'incorrect', points: number): boolean {
  if (verdict === 'incorrect') return points === 0;
  return MULTIPLIERS.some((multiplier) => multiplier * POINTS_PER_CORRECT === points);
}

// The parser accepts shapes the rules cannot produce; a saved room must also obey the rules.
export function checkRestorableRoom(room: RoomState): Result<void, RoomCheckError> {
  const barred = new Set<PlayerId>(room.barred.map((bar) => bar.playerId));
  const scoreOf = new Map(room.players.map((player) => [player.id, player.score]));

  const judgment = room.lastJudgment;
  if (judgment !== null) {
    const score = scoreOf.get(judgment.playerId);
    if (score === undefined || judgment.points > score) return invalid;
    if (!isPointsFor(judgment.verdict, judgment.points)) return invalid;
  }

  switch (room.phase) {
    case 'idle':
      return room.interrupted && !room.started ? invalid : ok(undefined);
    case 'armed':
      if (!room.started || room.opening < 1) return invalid;
      return room.candidates.every(
        (candidate) => !barred.has(candidate.playerId) && candidate.correctedAt >= room.armedAt,
      )
        ? ok(undefined)
        : invalid;
    case 'locked':
      if (!room.started || room.opening < 1) return invalid;
      if (barred.has(room.winnerId) || room.lastJudgment !== null) return invalid;
      return ok(undefined);
    case 'over': {
      if (!room.started) return invalid;
      const consistent = room.standings.every((standing) => {
        const score = scoreOf.get(standing.playerId);
        const player = room.players.find((candidate) => candidate.id === standing.playerId);
        return score === undefined || (score === standing.score && player?.name === standing.name);
      });
      return consistent ? ok(undefined) : invalid;
    }
    default: {
      const unreachable: never = room;
      return unreachable;
    }
  }
}
