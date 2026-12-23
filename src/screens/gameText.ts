import type { Judgment } from '../domain/types';

export const NO_WINNER = 'No winner this time';

// British English lists have no comma before "and".
const listFormat = new Intl.ListFormat('en-GB', { style: 'long', type: 'conjunction' });

export function verdictWords(verdict: Judgment['verdict']): string {
  switch (verdict) {
    case 'correct':
      return 'answered correctly';
    case 'incorrect':
      return 'answered incorrectly';
    default: {
      const unreachable: never = verdict;
      return unreachable;
    }
  }
}

export function winnersText(names: readonly string[]): string {
  if (names.length === 0) return NO_WINNER;
  return `${listFormat.format(names)} ${names.length === 1 ? 'wins' : 'win'}`;
}
