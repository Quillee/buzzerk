import { describe, expect, it } from 'vitest';
import { parseHostMessage, parsePlayerMessage, parseRoomState } from './protocol';

const invalid = { success: false, error: 'invalidMessage' };
const token = (fill: string): string => fill.repeat(43);
const WRONG_TOKENS = [
  'ab12',
  'a'.repeat(42),
  'a'.repeat(44),
  `${'a'.repeat(42)}+`,
  `${'a'.repeat(42)}=`,
  `${'a'.repeat(42)} `,
  `${'a'.repeat(42)}\n`,
  `${'a'.repeat(42)}é`,
];

const ada = { id: 'p1', name: 'Ada', score: 2, presence: 'connected' };
const lockOutSettings = { rebuzzRule: 'lockOutAndReopen' };
const base = {
  code: 'ABCD',
  settings: lockOutSettings,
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
const idleState = {
  ...base,
  players: [],
  started: false,
  opening: 0,
  phase: 'idle',
  interrupted: false,
};
const reopenedState = {
  ...base,
  players: [
    ada,
    { id: 'p2', name: 'Bo', score: 0, presence: 'away' },
    { id: 'p3', name: 'Cy', score: 0, presence: 'connected' },
  ],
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

describe('room settings', () => {
  it.each(['lockOutAndReopen', 'wrongEndsQuestion'])('keeps the %s rule in every phase', (rule) => {
    const settings = { rebuzzRule: rule };
    for (const state of [
      { ...idleState, settings },
      { ...armedState, settings },
      { ...lockedState, settings },
      { ...overState, settings },
    ]) {
      expect(parseRoomState(JSON.parse(JSON.stringify(state)))).toStrictEqual({
        success: true,
        data: state,
      });
    }
  });

  it('carries the rule in a snapshot', () => {
    const state = { ...lockedState, settings: { rebuzzRule: 'wrongEndsQuestion' } };
    expect(parseHostMessage({ type: 'snapshot', state })).toStrictEqual({
      success: true,
      data: { type: 'snapshot', state },
    });
  });

  it('rebuilds the settings from the known field only', () => {
    const raw = { ...lockedState, settings: { rebuzzRule: 'wrongEndsQuestion', extra: 1 } };
    expect(parseRoomState(raw)).toStrictEqual({
      success: true,
      data: { ...lockedState, settings: { rebuzzRule: 'wrongEndsQuestion' } },
    });
  });

  it.each([
    ['missing settings', undefined],
    ['null settings', null],
    ['a string for settings', 'lockOutAndReopen'],
    ['a list for settings', ['lockOutAndReopen']],
    ['empty settings', {}],
    ['an unknown rule', { rebuzzRule: 'nobodyLocked' }],
    ['a rule in the wrong case', { rebuzzRule: 'lockoutandreopen' }],
    ['a numeric rule', { rebuzzRule: 1 }],
    ['a null rule', { rebuzzRule: null }],
    ['an inherited rule name', { rebuzzRule: 'constructor' }],
  ])('refuses %s', (_name, settings) => {
    expect(parseRoomState({ ...lockedState, settings })).toEqual(invalid);
    expect(parseHostMessage({ type: 'snapshot', state: { ...idleState, settings } })).toEqual(
      invalid,
    );
  });

  it('refuses a snapshot that has no settings key at all', () => {
    const legacy: Record<string, unknown> = { ...lockedState };
    delete legacy.settings;
    expect(parseRoomState(legacy)).toEqual(invalid);
    expect(parseHostMessage({ type: 'snapshot', state: legacy })).toEqual(invalid);
  });

  it('accepts a score at the maximum and refuses one above it', () => {
    expect(parseRoomState({ ...lockedState, players: [{ ...ada, score: 9999 }] }).success).toBe(
      true,
    );
    expect(parseRoomState({ ...lockedState, players: [{ ...ada, score: 10000 }] })).toEqual(
      invalid,
    );
    const standing = { playerId: 'p1', name: 'Ada', score: 10000 };
    expect(parseRoomState({ ...overState, standings: [standing] })).toEqual(invalid);
  });
});

describe('points of the last judgment', () => {
  const judgmentOf = (verdict: string, points: unknown) => ({
    ...lockedState,
    lastJudgment: { playerId: 'p1', verdict, points },
  });

  it.each([1, 2, 3])('accepts a correct judgment worth %i', (points) => {
    expect(parseRoomState(judgmentOf('correct', points)).success).toBe(true);
  });

  it.each([0, 4, 5, 10, 2 ** 40])('refuses a correct judgment worth %s', (points) => {
    expect(parseRoomState(judgmentOf('correct', points))).toEqual(invalid);
    expect(parseHostMessage({ type: 'snapshot', state: judgmentOf('correct', points) })).toEqual(
      invalid,
    );
  });

  it('accepts an incorrect judgment worth nothing', () => {
    expect(parseRoomState(judgmentOf('incorrect', 0)).success).toBe(true);
  });

  it.each([1, 2, 3, 4, 100])('refuses an incorrect judgment worth %s', (points) => {
    expect(parseRoomState(judgmentOf('incorrect', points))).toEqual(invalid);
  });
});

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

  it('accepts a proof of exactly 43 characters from the URL-safe alphabet', () => {
    const proof = `${'A'.repeat(20)}-_${'9'.repeat(21)}`;
    expect(parsePlayerMessage({ type: 'rejoinProof', proof })).toEqual({
      success: true,
      data: { type: 'rejoinProof', proof },
    });
  });

  it.each(WRONG_TOKENS)('rejects the proof %j', (proof) => {
    expect(parsePlayerMessage({ type: 'rejoinProof', proof })).toEqual(invalid);
  });

  it('parses a rejoin request and its proof, dropping extra fields', () => {
    expect(parsePlayerMessage({ type: 'rejoin', playerId: 'p1', seatSecret: 's' })).toEqual({
      success: true,
      data: { type: 'rejoin', playerId: 'p1' },
    });
    expect(parsePlayerMessage({ type: 'rejoinProof', proof: token('b'), x: 1 })).toEqual({
      success: true,
      data: { type: 'rejoinProof', proof: token('b') },
    });
  });

  it.each([
    { type: 'rejoin' },
    { type: 'rejoin', playerId: 1 },
    { type: 'rejoin', playerId: '' },
    { type: 'rejoinProof' },
    { type: 'rejoinProof', proof: 12 },
    { type: 'rejoinProof', proof: '' },
    { type: 'rejoinProof', proof: 'a'.repeat(1025) },
  ])('rejects %j', (raw) => {
    expect(parsePlayerMessage(raw)).toEqual(invalid);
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

  it('parses the seat and rejoin messages, dropping extra fields', () => {
    expect(parseHostMessage({ type: 'seatGranted', seatSecret: token('a'), x: 1 })).toEqual({
      success: true,
      data: { type: 'seatGranted', seatSecret: token('a') },
    });
    expect(parseHostMessage({ type: 'rejoinChallenge', challenge: token('c') })).toEqual({
      success: true,
      data: { type: 'rejoinChallenge', challenge: token('c') },
    });
    expect(parseHostMessage({ type: 'rejoinRejected', reason: 'seatGone' })).toEqual({
      success: true,
      data: { type: 'rejoinRejected', reason: 'seatGone' },
    });
    expect(parseHostMessage({ type: 'rejoinRejected', reason: 'proofFailed' })).toEqual({
      success: true,
      data: { type: 'rejoinRejected', reason: 'proofFailed' },
    });
    expect(parseHostMessage({ type: 'seatReplaced', x: 1 })).toEqual({
      success: true,
      data: { type: 'seatReplaced' },
    });
    expect(parseHostMessage({ type: 'playerRemoved' })).toEqual({
      success: true,
      data: { type: 'playerRemoved' },
    });
  });

  it.each([
    { type: 'seatGranted' },
    { type: 'seatGranted', seatSecret: '' },
    { type: 'seatGranted', seatSecret: 5 },
    { type: 'seatGranted', seatSecret: 'a'.repeat(1025) },
    { type: 'rejoinChallenge' },
    { type: 'rejoinChallenge', challenge: '' },
    { type: 'rejoinChallenge', challenge: null },
    { type: 'rejoinRejected' },
    { type: 'rejoinRejected', reason: 'nameTaken' },
  ])('rejects %j', (raw) => {
    expect(parseHostMessage(raw)).toEqual(invalid);
  });

  it.each(WRONG_TOKENS)('rejects the seat secret and challenge %j', (value) => {
    expect(parseHostMessage({ type: 'seatGranted', seatSecret: value })).toEqual(invalid);
    expect(parseHostMessage({ type: 'rejoinChallenge', challenge: value })).toEqual(invalid);
  });

  it('rejects player messages', () => {
    expect(parseHostMessage({ type: 'rejoin', playerId: 'p1' })).toEqual(invalid);
    expect(parseHostMessage({ type: 'rejoinProof', proof: 'ab' })).toEqual(invalid);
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

  it('keeps an interrupted idle room and strips the flag from other phases', () => {
    const interrupted = { ...idleState, interrupted: true };
    expect(parseRoomState(interrupted)).toStrictEqual({ success: true, data: interrupted });
    expect(parseRoomState({ ...armedState, interrupted: true })).toStrictEqual({
      success: true,
      data: armedState,
    });
  });

  it.each([undefined, null, 'true', 1, 0])('refuses %s as the interrupted flag', (flag) => {
    expect(parseRoomState({ ...idleState, interrupted: flag })).toEqual(invalid);
  });

  const roster = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      ...ada,
      id: `p${index}`,
      name: `N${index}`,
    }));

  it.each([
    ['an empty player id', [{ ...ada, id: '' }]],
    ['a player id over 128 characters', [{ ...ada, id: 'x'.repeat(129) }]],
    ['an empty player name', [{ ...ada, name: '' }]],
    ['a player name over the limit', [{ ...ada, name: 'x'.repeat(21) }]],
    ['more than 12 players', roster(13)],
    ['duplicate player ids', [ada, { ...ada, name: 'Bo' }]],
  ])('refuses %s', (_name, players) => {
    expect(parseRoomState({ ...idleState, players })).toEqual(invalid);
  });

  it('accepts 12 players, a 128 character id and a 20 character name', () => {
    expect(parseRoomState({ ...idleState, players: roster(12) }).success).toBe(true);
    const edge = [{ ...ada, id: 'x'.repeat(128), name: 'y'.repeat(20) }];
    expect(parseRoomState({ ...idleState, players: edge }).success).toBe(true);
  });

  it('keeps who is away in every phase', () => {
    const awayAda = { ...ada, presence: 'away' };
    for (const state of [
      { ...idleState, players: [awayAda] },
      { ...armedState, players: [awayAda] },
      { ...lockedState, players: [awayAda] },
      { ...overState, players: [awayAda] },
    ]) {
      expect(parseRoomState(JSON.parse(JSON.stringify(state)))).toStrictEqual({
        success: true,
        data: state,
      });
    }
  });

  it.each([undefined, null, 'gone', 'Away', true, 1])('refuses %s as presence', (presence) => {
    expect(parseRoomState({ ...lockedState, players: [{ ...ada, presence }] })).toEqual(invalid);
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
