import { describe, expect, it } from 'vitest';
import { createRoom, reduceRoom } from '../domain/reducer';
import type { PlayerId, RoomCode, RoomEvent, RoomSettings, RoomState } from '../domain/types';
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

const WRONG_ENDS: RoomSettings = { rebuzzRule: 'wrongEndsQuestion' };
const playUnder = (settings: RoomSettings, events: readonly RoomEvent[]): RoomState =>
  events.reduce(reduceRoom, createRoom(CODE, settings));
const withScore = (room: RoomState, id: PlayerId, score: number): RoomState => ({
  ...room,
  players: room.players.map((player) => (player.id === id ? { ...player, score } : player)),
});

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

  it('refuses a judgment worth more than the score even when its points are allowed', () => {
    const room = play([
      ...buzzed,
      { type: 'judged', opening: 1, verdict: 'correct', multiplier: 1, at: 30 },
    ]);
    const judgment = { playerId: ann, verdict: 'correct' as const, points: 3 };
    expect(isValid({ ...withScore(room, ann, 2), lastJudgment: judgment })).toBe(false);
    expect(isValid({ ...withScore(room, ann, 3), lastJudgment: judgment })).toBe(true);
    expect(isValid({ ...withScore(room, ann, 5), lastJudgment: judgment })).toBe(true);
  });

  it('refuses a wrong verdict that carries points even when the score covers them', () => {
    const room = play([...buzzed, { type: 'judged', opening: 1, verdict: 'incorrect', at: 30 }]);
    const judgment = { playerId: ann, verdict: 'incorrect' as const, points: 1 };
    expect(isValid({ ...withScore(room, ann, 5), lastJudgment: judgment })).toBe(false);
  });
});

describe('checkRestorableRoom under the second re-buzz rule', () => {
  const wrongAnswer: readonly RoomEvent[] = [
    ...buzzed,
    { type: 'judged', opening: 1, verdict: 'incorrect', at: 30 },
  ];
  const ended = playUnder(WRONG_ENDS, wrongAnswer);
  const reopened = play(wrongAnswer);
  const annBar = { playerId: ann, reason: 'incorrect' as const };
  const annWrong = { playerId: ann, verdict: 'incorrect' as const, points: 0 };
  const interrupted = (room: RoomState): RoomState => ({
    ...room,
    phase: 'idle',
    interrupted: true,
  });

  it('accepts what the reducer makes: a question ended by a wrong answer', () => {
    expect(ended).toMatchObject({ phase: 'idle', barred: [annBar], lastJudgment: annWrong });
    expect(isValid(ended)).toBe(true);
  });

  it('accepts the state the first rule makes, which is armed with a wrong answer', () => {
    expect(reopened.phase).toBe('armed');
    expect(isValid(reopened)).toBe(true);
  });

  it('refuses a re-opened buzzer that still carries the wrong answer', () => {
    expect(isValid({ ...reopened, settings: WRONG_ENDS })).toBe(false);
  });

  it('refuses an armed room with a lockout for a wrong answer', () => {
    const armed = playUnder(WRONG_ENDS, [...joined, { type: 'armed', at: 10 }]);
    expect(isValid({ ...armed, barred: [annBar] })).toBe(false);
    expect(isValid({ ...armed, barred: [{ playerId: ann, reason: 'joinedLate' }] })).toBe(true);
  });

  it('refuses an interrupted room that carries a wrong answer or its lockout', () => {
    expect(isValid(interrupted({ ...ended, settings: WRONG_ENDS }))).toBe(false);
    expect(isValid(interrupted({ ...ended, lastJudgment: null }))).toBe(false);
    expect(isValid(interrupted({ ...ended, barred: [], lastJudgment: annWrong }))).toBe(false);
  });

  it('refuses a locked room with a lockout for a wrong answer', () => {
    const locked = playUnder(WRONG_ENDS, buzzed);
    expect(isValid({ ...locked, barred: [{ playerId: bob, reason: 'incorrect' }] })).toBe(false);
  });

  it('refuses an ended question whose lockout and verdict disagree', () => {
    expect(isValid({ ...ended, barred: [] })).toBe(false);
    expect(isValid({ ...ended, lastJudgment: null })).toBe(false);
    expect(isValid({ ...ended, barred: [{ playerId: bob, reason: 'incorrect' }] })).toBe(false);
    expect(isValid({ ...ended, barred: [annBar, { playerId: bob, reason: 'incorrect' }] })).toBe(
      false,
    );
  });

  it('accepts a late joiner beside the lockout, and a finished game that kept it', () => {
    const late = playUnder(WRONG_ENDS, [
      ...wrongAnswer,
      { type: 'playerJoined', player: { id: 'cat' as PlayerId, name: 'Cat' } },
    ]);
    expect(isValid(late)).toBe(true);
    expect(isValid(playUnder(WRONG_ENDS, [...wrongAnswer, { type: 'gameEnded' }]))).toBe(true);
  });

  it('accepts a correct answer and an undone wrong answer', () => {
    const correct = {
      type: 'judged',
      opening: 1,
      verdict: 'correct',
      multiplier: 2,
      at: 30,
    } as const;
    expect(isValid(playUnder(WRONG_ENDS, [...buzzed, correct]))).toBe(true);
    const undone = playUnder(WRONG_ENDS, [...wrongAnswer, { type: 'judgmentUndone', opening: 1 }]);
    expect(isValid(undone)).toBe(true);
  });

  it('accepts a restored room, and arming it again', () => {
    const restored = playUnder(WRONG_ENDS, [
      ...joined,
      { type: 'armed', at: 10 },
      { type: 'roomRestored' },
    ]);
    expect(isValid(restored)).toBe(true);
    expect(isValid(reduceRoom(restored, { type: 'armed', at: 20 }))).toBe(true);
  });
});
