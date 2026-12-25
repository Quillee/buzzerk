export function pointsUnit(score: number): string {
  return score === 1 ? 'point' : 'points';
}

export function pointsText(score: number): string {
  return `${score} ${pointsUnit(score)}`;
}

export function gainText(points: number): string {
  return `+${points} ${pointsUnit(points)}`;
}
