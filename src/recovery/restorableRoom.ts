import { err, ok, type Result } from '../domain/result';
import { isPointsFor } from '../domain/judgment';
import type { Barred, PlayerId, RoomState } from '../domain/types';

export type RoomCheckError = 'invalidRoom';

const invalid = err<RoomCheckError>('invalidRoom');

const hasIncorrectBar = (bar: Barred): boolean => bar.reason === 'incorrect';

// Under the second rule a wrong answer ends the question, so the buzzer never re-opens with it.
function obeysEndingRule(room: RoomState): boolean {
  if (room.settings.rebuzzRule !== 'wrongEndsQuestion') return true;
  const wrongBars = room.barred.filter(hasIncorrectBar);
  const questionOpen = room.phase === 'armed' || room.phase === 'locked' || isInterrupted(room);
  if (questionOpen) return wrongBars.length === 0 && room.lastJudgment === null;

  const [bar] = wrongBars;
  const judgment = room.lastJudgment;
  const wrongJudgment = judgment?.verdict === 'incorrect' ? judgment : null;
  if (bar === undefined) return wrongJudgment === null;
  return wrongBars.length === 1 && wrongJudgment?.playerId === bar.playerId;
}

const isInterrupted = (room: RoomState): boolean => room.phase === 'idle' && room.interrupted;

// The parser accepts shapes the rules cannot produce; a saved room must also obey the rules.
export function checkRestorableRoom(room: RoomState): Result<void, RoomCheckError> {
  const barred = new Set<PlayerId>(room.barred.map((bar) => bar.playerId));
  const scoreOf = new Map(room.players.map((player) => [player.id, player.score]));

  if (!obeysEndingRule(room)) return invalid;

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
