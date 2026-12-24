import { describe, expect, it } from 'vitest';
import { createRoom, reduceRoom } from '../domain/reducer';
import type { PlayerId, RoomCode, RoomEvent, RoomState } from '../domain/types';
import { checkRestorableRoom } from './restorableRoom';

const CODE = 'ABCD' as RoomCode;
const ann = 'ann' as PlayerId;
const bob = 'bob' as PlayerId;

const play = (events: readonly RoomEvent[]): RoomState =>
  events.reduce(reduceRoom, createRoom(CODE));

const joined: readonly RoomEvent[] = [
  { type: 'playerJoined', player: { id: ann, name: 'Ann' } },
  { type: 'playerJoined', player: { id: bob, name: 'Bob' } },
];
const buzzed: readonly RoomEvent[] = [
  ...joined,
  { type: 'armed', at: 10 },
  { type: 'buzzReceived', playerId: ann, correctedAt: 20, opening: 1 },
  { type: 'buzzWindowClosed' },
];

const isValid = (room: RoomState): boolean => checkRestorableRoom(room).success;

describe('checkRestorableRoom', () => {
  it('accepts every state the reducer produces along a full game', () => {
    const states = [
      createRoom(CODE),
      play(joined),
      play([...joined, { type: 'armed', at: 10 }]),
      play(buzzed),
      play([...buzzed, { type: 'judged', opening: 1, verdict: 'correct', multiplier: 1, at: 30 }]),
      play([...buzzed, { type: 'judged', opening: 1, verdict: 'incorrect', at: 30 }]),
      play([
        ...buzzed,
        { type: 'judged', opening: 1, verdict: 'correct', multiplier: 1, at: 30 },
        { type: 'judgmentUndone', opening: 1 },
      ]),
      play([...buzzed, { type: 'roomRestored' }]),
      play([...joined, { type: 'armed', at: 10 }, { type: 'roomRestored' }]),
      play([
        ...buzzed,
        { type: 'judged', opening: 1, verdict: 'correct', multiplier: 1, at: 30 },
        { type: 'gameEnded' },
      ]),
    ];
    for (const state of states)
      expect(checkRestorableRoom(state)).toEqual({ success: true, data: undefined });
  });

  it('refuses a winner who is barred', () => {
    const room = play(buzzed);
    expect(isValid({ ...room, barred: [{ playerId: ann, reason: 'incorrect' }] })).toBe(false);
  });

  it('refuses a verdict worth more than the score', () => {
    const room = play([
      ...buzzed,
      { type: 'judged', opening: 1, verdict: 'correct', multiplier: 1, at: 30 },
    ]);
    const judgment = room.lastJudgment;
    if (judgment === null) throw new Error('expected a judgment');
    expect(isValid({ ...room, lastJudgment: { ...judgment, points: 5 } })).toBe(false);
  });

  it.each([1, 2, 3])('accepts a correct judgment worth %i points', (points) => {
    const room = play([
      ...buzzed,
      { type: 'judged', opening: 1, verdict: 'correct', multiplier: 1, at: 30 },
    ]);
    const withScore = {
      ...room,
      players: room.players.map((player) => (player.id === ann ? { ...player, score: 3 } : player)),
      lastJudgment: { playerId: ann, verdict: 'correct' as const, points },
    };
    expect(isValid(withScore)).toBe(true);
  });

  it.each([0, 4, 5, 1.5, -1])('refuses a correct judgment worth %s points', (points) => {
    const room = play([
      ...buzzed,
      { type: 'judged', opening: 1, verdict: 'correct', multiplier: 1, at: 30 },
    ]);
    const withScore = {
      ...room,
      players: room.players.map((player) => (player.id === ann ? { ...player, score: 9 } : player)),
      lastJudgment: { playerId: ann, verdict: 'correct' as const, points },
    };
    expect(isValid(withScore)).toBe(false);
  });

  it('accepts a room under either rule', () => {
    for (const rebuzzRule of ['lockOutAndReopen', 'wrongEndsQuestion'] as const) {
      expect(isValid({ ...play(buzzed), settings: { rebuzzRule } })).toBe(true);
    }
  });

  it('refuses a wrong verdict that scored points', () => {
    const room = play([...buzzed, { type: 'judged', opening: 1, verdict: 'incorrect', at: 30 }]);
    expect(
      isValid({ ...room, lastJudgment: { playerId: ann, verdict: 'incorrect', points: 1 } }),
    ).toBe(false);
  });

  it('refuses a buzz that is barred or earlier than the opening', () => {
    const armed = play([...joined, { type: 'armed', at: 10 }]);
    if (armed.phase !== 'armed') throw new Error('expected armed');
    const barredRoom = { ...armed, barred: [{ playerId: ann, reason: 'incorrect' as const }] };
    expect(isValid({ ...barredRoom, candidates: [{ playerId: ann, correctedAt: 20 }] })).toBe(
      false,
    );
    expect(isValid({ ...armed, candidates: [{ playerId: ann, correctedAt: 5 }] })).toBe(false);
  });

  it('refuses an open question in a room that never started', () => {
    const armed = play([...joined, { type: 'armed', at: 10 }]);
    expect(isValid({ ...armed, started: false })).toBe(false);
    expect(isValid({ ...armed, opening: 0 })).toBe(false);
    const idle = play(joined);
    expect(isValid({ ...idle, phase: 'idle', interrupted: true })).toBe(false);
  });

  it('refuses a locked room that still carries a verdict', () => {
    const room = play(buzzed);
    expect(
      isValid({ ...room, lastJudgment: { playerId: bob, verdict: 'incorrect', points: 0 } }),
    ).toBe(false);
  });

  it('refuses final standings that disagree with the players', () => {
    const room = play([
      ...buzzed,
      { type: 'judged', opening: 1, verdict: 'correct', multiplier: 1, at: 30 },
      { type: 'gameEnded' },
    ]);
    if (room.phase !== 'over') throw new Error('expected over');
    const [first, ...rest] = room.standings;
    if (first === undefined) throw new Error('expected standings');
    expect(isValid({ ...room, standings: [{ ...first, score: 9 }, ...rest] })).toBe(false);
    expect(isValid({ ...room, standings: [{ ...first, name: 'Eve' }, ...rest] })).toBe(false);
    expect(isValid({ ...room, started: false })).toBe(false);
  });
});
