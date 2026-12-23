import type { Player, Standing } from './types';

export type RankedStanding = Standing & { readonly rank: number };

export function toStandings(players: readonly Player[]): readonly Standing[] {
  return players.map(({ id, name, score }) => ({ playerId: id, name, score }));
}

export function rankStandings(entries: readonly Standing[]): readonly RankedStanding[] {
  return entries
    .map((entry) => ({
      ...entry,
      rank: 1 + entries.filter((other) => other.score > entry.score).length,
    }))
    .sort((a, b) => a.rank - b.rank);
}

export function winnersOf(entries: readonly Standing[]): readonly RankedStanding[] {
  if (entries.every((entry) => entry.score === 0)) return [];
  return rankStandings(entries).filter((entry) => entry.rank === 1);
}
