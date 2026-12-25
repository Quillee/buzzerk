import {
  MAX_SCORE,
  MULTIPLIERS,
  POINTS_PER_CORRECT,
  type Judgment,
  type Multiplier,
} from './types';

export function isPointsFor(verdict: Judgment['verdict'], points: number): boolean {
  if (verdict === 'incorrect') return points === 0;
  return MULTIPLIERS.some((multiplier) => multiplier * POINTS_PER_CORRECT === points);
}

export function wouldPassCap(score: number, multiplier: Multiplier): boolean {
  return score + multiplier * POINTS_PER_CORRECT > MAX_SCORE;
}
