import { describe, expect, it } from 'vitest';
import { rankStandings, toStandings, winnersOf } from './ranking';
import type { PlayerId, Standing } from './types';

const entry = (name: string, score: number): Standing => ({
  playerId: name.toLowerCase() as PlayerId,
  name,
  score,
});

const ranksOf = (entries: readonly Standing[]) =>
  rankStandings(entries).map(({ rank, name }) => [rank, name]);

const namesOf = (entries: readonly Standing[]) => entries.map(({ name }) => name);

describe('rankStandings', () => {
  it('puts the highest score first and keeps each entry whole', () => {
    expect(rankStandings([entry('Ann', 1), entry('Bob', 12), entry('Cid', 9)])).toEqual([
      { playerId: 'bob', name: 'Bob', score: 12, rank: 1 },
      { playerId: 'cid', name: 'Cid', score: 9, rank: 2 },
      { playerId: 'ann', name: 'Ann', score: 1, rank: 3 },
    ]);
  });

  it('shares a rank between ties in input order and skips the ranks they fill', () => {
    const entries = [
      entry('Low', 0),
      entry('Zoe', 5),
      entry('Mid', 3),
      entry('Ann', 5),
      entry('Kim', 3),
      entry('Bob', 3),
    ];
    expect(ranksOf(entries)).toEqual([
      [1, 'Zoe'],
      [1, 'Ann'],
      [3, 'Mid'],
      [3, 'Kim'],
      [3, 'Bob'],
      [6, 'Low'],
    ]);
  });

  it('ranks everyone first when all scores are zero', () => {
    expect(ranksOf([entry('Bob', 0), entry('Ann', 0)])).toEqual([
      [1, 'Bob'],
      [1, 'Ann'],
    ]);
  });

  it('returns nothing for no entries', () => {
    expect(rankStandings([])).toEqual([]);
  });

  it('does not change its input', () => {
    const entries = Object.freeze([entry('Ann', 1), entry('Bob', 2)]);
    rankStandings(entries);
    expect(namesOf(entries)).toEqual(['Ann', 'Bob']);
  });
});

describe('winnersOf', () => {
  it('names the single winner', () => {
    expect(namesOf(winnersOf([entry('Ann', 1), entry('Bob', 2)]))).toEqual(['Bob']);
  });

  it('names joint winners in input order', () => {
    const entries = [entry('Zoe', 2), entry('Bob', 1), entry('Ann', 2)];
    expect(namesOf(winnersOf(entries))).toEqual(['Zoe', 'Ann']);
  });

  it('names nobody when every score is zero or nobody played', () => {
    expect(winnersOf([entry('Ann', 0), entry('Bob', 0)])).toEqual([]);
    expect(winnersOf([])).toEqual([]);
  });
});

describe('toStandings', () => {
  it('turns room players into standing entries in join order', () => {
    const players = [
      { id: 'b' as PlayerId, name: 'Bob', score: 0, presence: 'connected' as const },
      { id: 'a' as PlayerId, name: 'Ann', score: 4, presence: 'connected' as const },
    ];
    expect(toStandings(players)).toEqual([
      { playerId: 'b', name: 'Bob', score: 0 },
      { playerId: 'a', name: 'Ann', score: 4 },
    ]);
  });
});
