import { MULTIPLIERS, POINTS_PER_CORRECT, type Judgment } from './types';

export function isPointsFor(verdict: Judgment['verdict'], points: number): boolean {
  if (verdict === 'incorrect') return points === 0;
  return MULTIPLIERS.some((multiplier) => multiplier * POINTS_PER_CORRECT === points);
}
