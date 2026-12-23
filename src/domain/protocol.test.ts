import { describe, expect, it } from 'vitest';
import { parseHostMessage, parsePlayerMessage, parseRoomState } from './protocol';

const invalid = { success: false, error: 'invalidMessage' };

const ada = { id: 'p1', name: 'Ada', score: 2 };
const base = {
  code: 'ABCD',
  players: [ada],
  started: true,
  opening: 3,
  barred: [],
  lastJudgment: null,
};
const lockedState = { ...base, phase: 'locked', winnerId: 'p1' };
const armedState = {
  ...base,
  phase: 'armed',
  armedAt: 1000,
  candidates: [{ playerId: 'p1', correctedAt: 1010 }],
};
const idleState = { ...base, players: [], started: false, opening: 0, phase: 'idle' };
const reopenedState = {
  ...base,
  players: [ada, { id: 'p2', name: 'Bo', score: 0 }, { id: 'p3', name: 'Cy', score: 0 }],
  barred: [
    { playerId: 'p1', reason: 'incorrect' },
    { playerId: 'p3', reason: 'joinedLate' },
  ],
  lastJudgment: { playerId: 'p1', verdict: 'incorrect', points: 0 },
  phase: 'armed',
  armedAt: 2000,
  candidates: [],
};
const overState = {
  ...base,
  lastJudgment: { playerId: 'p1', verdict: 'correct', points: 1 },
  phase: 'over',
  standings: [
    { playerId: 'p1', name: 'Ada', score: 2 },
    { playerId: 'gone', name: 'Bo', score: 0 },
  ],
};

describe('parsePlayerMessage', () => {
  it('parses each valid variant', () => {
    expect(parsePlayerMessage({ type: 'join', name: 'Ada' })).toEqual({
      success: true,
      data: { type: 'join', name: 'Ada' },
    });
    expect(parsePlayerMessage({ type: 'syncPong', pingId: 3, clientAt: 1234.5 })).toEqual({
      success: true,
      data: { type: 'syncPong', pingId: 3, clientAt: 1234.5 },
    });
    expect(parsePlayerMessage({ type: 'buzz', clientAt: 99, opening: 2 })).toEqual({
      success: true,
      data: { type: 'buzz', clientAt: 99, opening: 2 },
    });
  });

  it('strips extra fields', () => {
    expect(parsePlayerMessage({ type: 'buzz', clientAt: 99, opening: 2, extra: 'x' })).toEqual({
      success: true,
      data: { type: 'buzz', clientAt: 99, opening: 2 },
    });
  });

  it.each([
    null,
    'join',
    {},
    { type: 'unknown' },
    { type: 'join', name: 42 },
    { type: 'buzz', clientAt: NaN, opening: 1 },
    { type: 'buzz', clientAt: '1', opening: 1 },
    { type: 'buzz', clientAt: 1 },
    { type: 'buzz', clientAt: 1, opening: '1' },
    { type: 'buzz', clientAt: 1, opening: -1 },
    { type: 'buzz', clientAt: 1, opening: 1.5 },
    { type: 'buzz', clientAt: 1, opening: NaN },
    { type: 'buzz', clientAt: 1, opening: 2 ** 53 },
    { type: 'syncPong', clientAt: 1 },
    { type: 'syncPong', pingId: 1, clientAt: NaN },
    { type: 'syncPong', pingId: 1, clientAt: Infinity },
    { type: 'joinAccepted', playerId: 'p1' },
  ])('rejects %j', (raw) => {
    expect(parsePlayerMessage(raw)).toEqual(invalid);
  });

  it('rejects host messages', () => {
    expect(parsePlayerMessage({ type: 'syncPing', pingId: 1 })).toEqual(invalid);
  });
});

describe('parseHostMessage', () => {
  it('parses each valid variant', () => {
    expect(parseHostMessage({ type: 'joinAccepted', playerId: 'p1' })).toEqual({
      success: true,
      data: { type: 'joinAccepted', playerId: 'p1' },
    });
    expect(parseHostMessage({ type: 'joinRejected', reason: 'nameTaken' })).toEqual({
      success: true,
      data: { type: 'joinRejected', reason: 'nameTaken' },
    });
    expect(parseHostMessage({ type: 'syncPing', pingId: 7 })).toEqual({
      success: true,
      data: { type: 'syncPing', pingId: 7 },
    });
    expect(parseHostMessage({ type: 'roomClosed', extra: 1 })).toEqual({
      success: true,
      data: { type: 'roomClosed' },
    });
    expect(parseHostMessage({ type: 'snapshot', state: idleState })).toEqual({
      success: true,
      data: { type: 'snapshot', state: idleState },
    });
    expect(parseHostMessage({ type: 'snapshot', state: armedState })).toEqual({
      success: true,
      data: { type: 'snapshot', state: armedState },
    });
    expect(parseHostMessage({ type: 'snapshot', state: lockedState })).toEqual({
      success: true,
      data: { type: 'snapshot', state: lockedState },
    });
  });

  it('round-trips a snapshot and strips extra fields from nested state', () => {
    const raw = {
      type: 'snapshot',
      state: { ...armedState, leftover: true, players: [{ ...ada, ping: 4 }] },
    };
    expect(parseHostMessage(raw)).toEqual({
      success: true,
      data: { type: 'snapshot', state: armedState },
    });
  });

  it.each([
    null,
    'syncPing',
    {},
    { type: 'unknown' },
    { type: 'joinRejected', reason: 'bogus' },
    { type: 'syncPing' },
    { type: 'snapshot', state: { ...armedState, candidates: undefined } },
    { type: 'snapshot', state: { ...idleState, code: 'AB0D' } },
    { type: 'snapshot', state: { ...lockedState, winnerId: undefined } },
    { type: 'snapshot', state: { ...idleState, phase: 'armed' } },
    { type: 'snapshot', state: { ...idleState, phase: 'paused' } },
    { type: 'snapshot', state: { ...idleState, players: [{ ...ada, name: 1 }] } },
    { type: 'snapshot', state: { ...armedState, armedAt: NaN } },
    {
      type: 'snapshot',
      state: { ...armedState, candidates: [{ playerId: 'p1', correctedAt: '1' }] },
    },
  ])('rejects %j', (raw) => {
    expect(parseHostMessage(raw)).toEqual(invalid);
  });

  it('rejects player messages', () => {
    expect(parseHostMessage({ type: 'buzz', clientAt: 1, opening: 1 })).toEqual(invalid);
    expect(parseHostMessage({ type: 'join', name: 'Ada' })).toEqual(invalid);
  });
});

describe('parseRoomState', () => {
  it.each([
    ['idle', idleState],
    ['armed', armedState],
    ['re-opened', reopenedState],
    ['locked', lockedState],
    ['over', overState],
  ])('keeps every field of the %s state', (_name, state) => {
    expect(parseRoomState(JSON.parse(JSON.stringify(state)))).toStrictEqual({
      success: true,
      data: state,
    });
  });

  it('strips extra fields from barred players, the last judgment and standings', () => {
    const raw = {
      ...overState,
      barred: [{ playerId: 'p1', reason: 'incorrect', x: 1 }],
      lastJudgment: { ...overState.lastJudgment, x: 1 },
      standings: [{ playerId: 'gone', name: 'Bo', score: 0, x: 1 }],
    };
    expect(parseRoomState(raw)).toStrictEqual({
      success: true,
      data: {
        ...overState,
        barred: [{ playerId: 'p1', reason: 'incorrect' }],
        standings: [{ playerId: 'gone', name: 'Bo', score: 0 }],
      },
    });
  });

  const badCounts = [undefined, null, '1', -1, 0.5, NaN, Infinity, 2 ** 53];
  const bar = { playerId: 'p1', reason: 'incorrect' };
  const lastJudgment = { playerId: 'p1', verdict: 'correct', points: 1 };
  const standing = { playerId: 'p1', name: 'Ada', score: 2 };

  it.each(badCounts)('refuses %s as a score, an opening or points', (count) => {
    expect(parseRoomState({ ...lockedState, players: [{ ...ada, score: count }] })).toEqual(
      invalid,
    );
    expect(parseRoomState({ ...lockedState, opening: count })).toEqual(invalid);
    expect(
      parseRoomState({ ...lockedState, lastJudgment: { ...lastJudgment, points: count } }),
    ).toEqual(invalid);
    expect(parseRoomState({ ...overState, standings: [{ ...standing, score: count }] })).toEqual(
      invalid,
    );
  });

  it.each([
    ['a missing started flag', { ...idleState, started: undefined }],
    ['a started flag that is not a boolean', { ...idleState, started: 1 }],
    ['two players with one id', { ...lockedState, players: [ada, { ...ada, name: 'Bo' }] }],
    ['a missing barred list', { ...lockedState, barred: undefined }],
    ['an unknown bar reason', { ...lockedState, barred: [{ ...bar, reason: 'late' }] }],
    ['a barred id that is not a string', { ...lockedState, barred: [{ ...bar, playerId: 1 }] }],
    ['a player barred twice', { ...lockedState, barred: [bar, { ...bar, reason: 'joinedLate' }] }],
    ['a barred player who is absent', { ...lockedState, barred: [{ ...bar, playerId: 'gone' }] }],
    ['a missing last judgment', { ...lockedState, lastJudgment: undefined }],
    ['an unknown verdict', { ...lockedState, lastJudgment: { ...lastJudgment, verdict: 'maybe' } }],
    [
      'a last judgment of an absent player',
      { ...lockedState, lastJudgment: { ...lastJudgment, playerId: 'gone' } },
    ],
    ['a winner who is absent', { ...lockedState, winnerId: 'gone' }],
    [
      'a candidate who is absent',
      { ...armedState, candidates: [{ playerId: 'gone', correctedAt: 1010 }] },
    ],
    [
      'two candidates with one id',
      { ...armedState, candidates: [...armedState.candidates, ...armedState.candidates] },
    ],
    ['missing standings', { ...overState, standings: undefined }],
    ['a standing without a name', { ...overState, standings: [{ playerId: 'p1', score: 2 }] }],
    ['a standing without an id', { ...overState, standings: [{ name: 'Ada', score: 2 }] }],
    ['two standings with one id', { ...overState, standings: [standing, standing] }],
  ])('refuses %s', (_name, state) => {
    expect(parseRoomState(state)).toEqual(invalid);
  });
});
