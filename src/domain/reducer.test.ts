import { describe, expect, it } from 'vitest';
import { checkJoin, createRoom, reduceRoom } from './reducer';
import {
  POINTS_PER_CORRECT,
  type Barred,
  type BuzzCandidate,
  type Judgment,
  type Player,
  type PlayerId,
  type RoomBase,
  type RoomCode,
  type RoomEvent,
  type RoomState,
  type Standing,
} from './types';

const CODE = 'ABCD' as RoomCode;
const pid = (s: string) => s as PlayerId;
const player = (id: string, name = id, score = 0): Player => ({ id: pid(id), name, score });
const candidate = (id: string, correctedAt: number): BuzzCandidate => ({
  playerId: pid(id),
  correctedAt,
});
const barred = (id: string, reason: Barred['reason'] = 'incorrect'): Barred => ({
  playerId: pid(id),
  reason,
});
const judgment = (id: string, verdict: Judgment['verdict']): Judgment => ({
  playerId: pid(id),
  verdict,
  points: verdict === 'correct' ? POINTS_PER_CORRECT : 0,
});
const standing = (id: string, name: string, score: number): Standing => ({
  playerId: pid(id),
  name,
  score,
});
const twelvePlayers = (): Player[] => Array.from({ length: 12 }, (_, index) => player(`p${index}`));

type Extras = Partial<Pick<RoomBase, 'started' | 'opening' | 'barred' | 'lastJudgment'>>;

const base = (players: readonly Player[], extras: Extras): RoomBase => ({
  code: CODE,
  players,
  started: true,
  opening: 1,
  barred: [],
  lastJudgment: null,
  ...extras,
});
const lobby = (players: readonly Player[]): RoomState => ({
  ...base(players, { started: false, opening: 0 }),
  phase: 'idle',
});
const idle = (players: readonly Player[], extras: Extras = {}): RoomState => ({
  ...base(players, extras),
  phase: 'idle',
});
const armed = (
  players: readonly Player[],
  armedAt: number,
  candidates: readonly BuzzCandidate[],
  extras: Extras = {},
): RoomState => ({ ...base(players, extras), phase: 'armed', armedAt, candidates });
const locked = (players: readonly Player[], winnerId: string, extras: Extras = {}): RoomState => ({
  ...base(players, extras),
  phase: 'locked',
  winnerId: pid(winnerId),
});
const over = (
  players: readonly Player[],
  standings: readonly Standing[],
  extras: Extras = {},
): RoomState => ({ ...base(players, extras), phase: 'over', standings });

const joined = (id: string, name = id): RoomEvent => ({
  type: 'playerJoined',
  player: { id: pid(id), name },
});
const left = (id: string): RoomEvent => ({ type: 'playerLeft', playerId: pid(id) });
const armAt = (at: number): RoomEvent => ({ type: 'armed', at });
const buzzed = (id: string, correctedAt: number, opening = 1): RoomEvent => ({
  type: 'buzzReceived',
  playerId: pid(id),
  correctedAt,
  opening,
});
const windowClosed: RoomEvent = { type: 'buzzWindowClosed' };
const judge = (verdict: Judgment['verdict'], opening = 1, at = 2000): RoomEvent => ({
  type: 'judged',
  opening,
  verdict,
  at,
});
const undo = (opening = 1): RoomEvent => ({ type: 'judgmentUndone', opening });
const questionEnded: RoomEvent = { type: 'questionEnded' };
const gameEnded: RoomEvent = { type: 'gameEnded' };
const newGameStarted: RoomEvent = { type: 'newGameStarted' };
const play = (state: RoomState, ...events: readonly RoomEvent[]): RoomState =>
  events.reduce(reduceRoom, state);

const a = player('a', 'Ada');
const b = player('b');
const c = player('c');

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

describe('createRoom', () => {
  it('creates an idle room with the given code and no players', () => {
    expect(createRoom(CODE)).toEqual({
      phase: 'idle',
      code: CODE,
      players: [],
      started: false,
      opening: 0,
      barred: [],
      lastJudgment: null,
    });
  });
});

describe('playerJoined', () => {
  it('adds a player to an idle room', () => {
    expect(reduceRoom(idle([a]), joined('b'))).toEqual(idle([a, b]));
  });

  it('bars a player who joins while armed and keeps armedAt and candidates', () => {
    const state = armed([a], 1000, [candidate('a', 1010)]);
    expect(reduceRoom(state, joined('b'))).toEqual(
      armed([a, b], 1000, [candidate('a', 1010)], { barred: [barred('b', 'joinedLate')] }),
    );
  });

  it('ignores a player whose id is already in the room', () => {
    const state = idle([a]);
    expect(reduceRoom(state, joined('a', 'Other'))).toBe(state);
  });

  it('ignores a join when the room already has 12 players', () => {
    const state = idle(twelvePlayers());
    expect(reduceRoom(state, joined('extra'))).toBe(state);
  });
});

describe('playerLeft', () => {
  it('removes the player', () => {
    expect(reduceRoom(idle([a, b]), left('a'))).toEqual(idle([b]));
  });

  it('ignores an unknown player', () => {
    const state = idle([a, b]);
    expect(reduceRoom(state, left('z'))).toBe(state);
  });

  it("removes the leaver's candidate while armed", () => {
    const state = armed([a, b, c], 1000, [
      candidate('a', 1010),
      candidate('b', 1020),
      candidate('c', 1030),
    ]);
    expect(reduceRoom(state, left('b'))).toEqual(
      armed([a, c], 1000, [candidate('a', 1010), candidate('c', 1030)]),
    );
  });

  it('returns to idle when the winner leaves a locked room', () => {
    expect(reduceRoom(locked([a, b, c], 'b'), left('b'))).toEqual(idle([a, c]));
  });

  it('stays locked when a non-winner leaves a locked room', () => {
    expect(reduceRoom(locked([a, b, c], 'b'), left('a'))).toEqual(locked([b, c], 'b'));
  });
});

describe('armed', () => {
  const arm = armAt(1000);

  it('moves an idle room to armed with armedAt and no candidates', () => {
    expect(reduceRoom(lobby([a, b]), arm)).toEqual(armed([a, b], 1000, []));
  });

  it('is ignored when the room has no players', () => {
    const empty = lobby([]);
    expect(reduceRoom(empty, arm)).toBe(empty);
    const between = idle([], { opening: 3 });
    expect(reduceRoom(between, arm)).toBe(between);
  });

  it('is ignored when already armed', () => {
    const state = armed([a], 500, [candidate('a', 510)]);
    expect(reduceRoom(state, arm)).toBe(state);
  });

  it('is ignored when locked', () => {
    const state = locked([a, b], 'a');
    expect(reduceRoom(state, arm)).toBe(state);
  });
});

describe('buzzReceived', () => {
  it('records a candidate while armed', () => {
    expect(reduceRoom(armed([a, b], 1000, []), buzzed('a', 1010))).toEqual(
      armed([a, b], 1000, [candidate('a', 1010)]),
    );
  });

  it('is ignored in idle', () => {
    const state = idle([a, b]);
    expect(reduceRoom(state, buzzed('a', 1010))).toBe(state);
  });

  it('is ignored when locked', () => {
    const state = locked([a, b], 'a');
    expect(reduceRoom(state, buzzed('b', 1010))).toBe(state);
  });

  it('is ignored from an unknown player', () => {
    const state = armed([a], 1000, []);
    expect(reduceRoom(state, buzzed('z', 1010))).toBe(state);
  });

  it('is ignored when correctedAt is before armedAt', () => {
    const state = armed([a], 1000, []);
    expect(reduceRoom(state, buzzed('a', 999))).toBe(state);
  });

  it('is accepted when correctedAt equals armedAt', () => {
    expect(reduceRoom(armed([a], 1000, []), buzzed('a', 1000))).toEqual(
      armed([a], 1000, [candidate('a', 1000)]),
    );
  });

  it('keeps the first candidate when a player buzzes twice', () => {
    const first = reduceRoom(armed([a], 1000, []), buzzed('a', 1010));
    expect(first).toEqual(armed([a], 1000, [candidate('a', 1010)]));
    expect(reduceRoom(first, buzzed('a', 1020))).toBe(first);
  });

  it('keeps the first candidate when the second press claims an earlier time', () => {
    const first = armed([a, b], 1000, [candidate('a', 1020), candidate('b', 1010)]);
    expect(reduceRoom(first, buzzed('a', 1005))).toBe(first);
  });
});

describe('buzzWindowClosed', () => {
  it('locks the room with the only candidate as winner', () => {
    expect(reduceRoom(armed([a, b], 1000, [candidate('a', 1010)]), windowClosed)).toEqual(
      locked([a, b], 'a'),
    );
  });

  it('picks the earliest correctedAt even if it arrived last', () => {
    const state = armed([a, b], 1000, [candidate('b', 1050), candidate('a', 1020)]);
    expect(reduceRoom(state, windowClosed)).toEqual(locked([a, b], 'a'));
  });

  it('breaks an exact tie by the smallest player id', () => {
    const state = armed([a, b], 1000, [candidate('b', 1020), candidate('a', 1020)]);
    expect(reduceRoom(state, windowClosed)).toEqual(locked([a, b], 'a'));
  });

  it('is ignored while armed with no candidates', () => {
    const state = armed([a, b], 1000, []);
    expect(reduceRoom(state, windowClosed)).toBe(state);
  });

  it('is ignored in idle', () => {
    const state = idle([a, b]);
    expect(reduceRoom(state, windowClosed)).toBe(state);
  });

  it('is ignored when locked', () => {
    const state = locked([a, b], 'a');
    expect(reduceRoom(state, windowClosed)).toBe(state);
  });
});

describe('questionEnded', () => {
  it('returns an armed room to idle and keeps players', () => {
    expect(reduceRoom(armed([a, b], 1000, [candidate('a', 1010)]), questionEnded)).toEqual(
      idle([a, b]),
    );
  });

  it('returns a locked room to idle and keeps players', () => {
    expect(reduceRoom(locked([a, b], 'a'), questionEnded)).toEqual(idle([a, b]));
  });

  it('is ignored in idle', () => {
    const state = idle([a, b]);
    expect(reduceRoom(state, questionEnded)).toBe(state);
  });
});

describe('checkJoin', () => {
  it('returns the trimmed name', () => {
    expect(checkJoin(idle([a]), '  Bea ')).toEqual({ success: true, data: 'Bea' });
  });

  it('rejects an empty or whitespace-only name', () => {
    expect(checkJoin(idle([]), '')).toEqual({ success: false, error: 'invalidName' });
    expect(checkJoin(idle([]), '   ')).toEqual({ success: false, error: 'invalidName' });
  });

  it('accepts a 20 character name and rejects 21', () => {
    expect(checkJoin(idle([]), 'x'.repeat(20))).toEqual({ success: true, data: 'x'.repeat(20) });
    expect(checkJoin(idle([]), 'x'.repeat(21))).toEqual({ success: false, error: 'invalidName' });
  });

  it('rejects a name padded with invisible characters beyond the length limit', () => {
    expect(checkJoin(idle([]), `Ann${'\u200B'.repeat(5000)}`)).toEqual({
      success: false,
      error: 'invalidName',
    });
  });

  it('rejects a name already taken, ignoring case and surrounding spaces', () => {
    expect(checkJoin(idle([a]), '  ada ')).toEqual({ success: false, error: 'nameTaken' });
  });

  it('rejects when the room has 12 players', () => {
    expect(checkJoin(idle(twelvePlayers()), 'New')).toEqual({ success: false, error: 'roomFull' });
  });

  it('reports invalidName before roomFull', () => {
    expect(checkJoin(idle(twelvePlayers()), '   ')).toEqual({
      success: false,
      error: 'invalidName',
    });
  });

  it('reports nameTaken before roomFull', () => {
    expect(checkJoin(idle(twelvePlayers()), 'P0')).toEqual({ success: false, error: 'nameTaken' });
  });

  it('rejects a name made only of zero-width or control characters', () => {
    expect(checkJoin(idle([]), '\u200B')).toEqual({ success: false, error: 'invalidName' });
    expect(checkJoin(idle([]), ' \u200B\u0007\u200C ')).toEqual({
      success: false,
      error: 'invalidName',
    });
  });

  it('treats a name with an invisible character as taken', () => {
    expect(checkJoin(idle([player('x', 'Ann')]), 'Ann\u200B')).toEqual({
      success: false,
      error: 'nameTaken',
    });
  });

  it.each(['\u3164', '\u2800', '\u034F', ' \u2800\u3164 '])(
    'rejects a name that only looks blank (%j)',
    (name) => {
      expect(checkJoin(idle([]), name)).toEqual({ success: false, error: 'invalidName' });
    },
  );

  it('treats a name padded with blank-looking characters as taken', () => {
    expect(checkJoin(idle([a]), 'A\u034Fda\u2800')).toEqual({ success: false, error: 'nameTaken' });
  });

  it('treats a name as taken when an invisible character splits an accent from its letter', () => {
    expect(checkJoin(idle([player('x', 'Ren\u00E9')]), 'Rene\u200B\u0301')).toEqual({
      success: false,
      error: 'nameTaken',
    });
  });

  it('removes direction overrides and control characters from the accepted name', () => {
    const unsafe =
      '\u061C\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069\u0007\n';
    expect(checkJoin(idle([]), `Be${unsafe}a`)).toEqual({ success: true, data: 'Bea' });
    expect(checkJoin(idle([]), 'Bea \u202E')).toEqual({ success: true, data: 'Bea' });
  });

  it('keeps an emoji joined by zero-width joiners intact', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    const heart = '\u2764\uFE0F';
    expect(checkJoin(idle([]), `${family}${heart}`)).toEqual({
      success: true,
      data: `${family}${heart}`,
    });
  });
});

describe('opening number', () => {
  it('goes up on every arm and re-open and survives a new game', () => {
    const second = play(
      lobby([a, b]),
      armAt(1000),
      questionEnded,
      armAt(1100),
      buzzed('a', 1110, 2),
      windowClosed,
    );
    expect(second).toEqual(locked([a, b], 'a', { opening: 2 }));

    const reopened = reduceRoom(second, judge('incorrect', 2));
    expect(reopened).toMatchObject({ phase: 'armed', opening: 3 });

    const newGame = play(reopened, questionEnded, gameEnded, newGameStarted);
    expect(newGame).toMatchObject({ phase: 'idle', started: false, opening: 3 });
    expect(reduceRoom(newGame, armAt(3000))).toMatchObject({ phase: 'armed', opening: 4 });
  });
});

describe('arming a new question', () => {
  it('clears the barred list and last judgment, and keeps scores', () => {
    const scored = [player('a', 'Ada', 3), b];
    const between = idle(scored, {
      opening: 4,
      barred: [barred('b')],
      lastJudgment: judgment('a', 'correct'),
    });
    expect(reduceRoom(between, armAt(5000))).toEqual(armed(scored, 5000, [], { opening: 5 }));
  });

  it('clears the bar of a late joiner, who may then buzz', () => {
    const between = play(locked([a, b], 'a'), joined('c'), judge('correct'));
    expect(between).toMatchObject({ phase: 'idle', barred: [barred('c', 'joinedLate')] });
    const next = play(between, armAt(3000), buzzed('c', 3010, 2));
    expect(next).toMatchObject({ barred: [], candidates: [candidate('c', 3010)] });
  });
});

describe('who may buzz', () => {
  it.each([0, 2])('drops a buzz for opening %d during opening 1', (opening) => {
    const state = armed([a, b], 1000, []);
    expect(reduceRoom(state, buzzed('a', 1010, opening))).toBe(state);
  });

  it.each(['incorrect', 'joinedLate'] as const)(
    'drops a buzz from a player barred as %s',
    (why) => {
      const state = armed([a, b], 1000, [], { barred: [barred('a', why)] });
      expect(reduceRoom(state, buzzed('a', 1010))).toBe(state);
      expect(reduceRoom(state, buzzed('b', 1010))).toMatchObject({
        candidates: [candidate('b', 1010)],
      });
    },
  );
});

describe('deciding the buzz', () => {
  it('clears the last judgment and keeps the barred list and opening', () => {
    const state = armed([a, b, c], 2000, [candidate('b', 2010)], {
      opening: 2,
      barred: [barred('a')],
      lastJudgment: judgment('a', 'incorrect'),
    });
    expect(reduceRoom(state, windowClosed)).toEqual(
      locked([a, b, c], 'b', { opening: 2, barred: [barred('a')] }),
    );
  });
});

describe('judged correct', () => {
  it('gives only the winner the points and goes idle', () => {
    const state = locked([player('a', 'Ada', 2), player('b', 'b', 5)], 'a');
    expect(reduceRoom(state, judge('correct'))).toEqual(
      idle([player('a', 'Ada', 2 + POINTS_PER_CORRECT), player('b', 'b', 5)], {
        lastJudgment: { playerId: pid('a'), verdict: 'correct', points: POINTS_PER_CORRECT },
      }),
    );
  });

  it('is worth one point', () => {
    expect(POINTS_PER_CORRECT).toBe(1);
  });

  it('keeps the barred list, which undo needs, until the next question', () => {
    const state = locked([a, b], 'a', { barred: [barred('b')] });
    expect(reduceRoom(state, judge('correct'))).toMatchObject({
      phase: 'idle',
      barred: [barred('b')],
    });
  });
});

describe('judged incorrect', () => {
  it('bars the winner and opens the buzzer again for the others', () => {
    const state = locked([player('a', 'Ada', 2), b, c], 'a');
    expect(reduceRoom(state, judge('incorrect', 1, 2000))).toEqual(
      armed([player('a', 'Ada', 2), b, c], 2000, [], {
        opening: 2,
        barred: [barred('a')],
        lastJudgment: { playerId: pid('a'), verdict: 'incorrect', points: 0 },
      }),
    );
  });

  it('keeps earlier bars and carries no press over', () => {
    const third = play(
      armed([a, b, c], 1000, []),
      buzzed('a', 1010),
      buzzed('b', 1020),
      windowClosed,
      judge('incorrect', 1, 2000),
      buzzed('b', 2010, 2),
      windowClosed,
      judge('incorrect', 2, 3000),
    );
    expect(third).toEqual(
      armed([a, b, c], 3000, [], {
        opening: 3,
        barred: [barred('a'), barred('b')],
        lastJudgment: judgment('b', 'incorrect'),
      }),
    );
  });

  it('goes idle without a new opening when everyone else is barred', () => {
    const bars = [barred('b'), barred('c', 'joinedLate')];
    const state = locked([a, b, c], 'a', { opening: 2, barred: bars });
    expect(reduceRoom(state, judge('incorrect', 2))).toEqual(
      idle([a, b, c], {
        opening: 2,
        barred: [...bars, barred('a')],
        lastJudgment: judgment('a', 'incorrect'),
      }),
    );
  });

  it('goes idle when the winner is the only player', () => {
    expect(reduceRoom(locked([a], 'a'), judge('incorrect'))).toMatchObject({
      phase: 'idle',
      opening: 1,
    });
  });

  it('lets everyone buzz again in the next question', () => {
    const next = play(locked([a], 'a'), judge('incorrect'), armAt(3000), buzzed('a', 3010, 2));
    expect(next).toMatchObject({ phase: 'armed', candidates: [candidate('a', 3010)] });
  });
});

describe('judging another opening', () => {
  it.each([
    ['correct', 1],
    ['correct', 3],
    ['incorrect', 1],
    ['incorrect', 3],
  ] as const)('ignores %s for opening %d while opening 2 is locked', (verdict, opening) => {
    const state = locked([a, b], 'b', { opening: 2 });
    expect(reduceRoom(state, judge(verdict, opening))).toBe(state);
  });

  it('judges one player only when Incorrect is pressed twice around the next buzz', () => {
    const next = play(
      locked([a, b, c], 'a'),
      judge('incorrect', 1),
      buzzed('b', 2010, 2),
      windowClosed,
      judge('incorrect', 1),
    );
    expect(next).toEqual(locked([a, b, c], 'b', { opening: 2, barred: [barred('a')] }));
  });
});

describe('ending the question', () => {
  const extras = {
    opening: 2,
    barred: [barred('a')],
    lastJudgment: judgment('a', 'incorrect'),
  };

  it.each([
    ['armed', armed([a, b], 2000, [candidate('b', 2010)], extras)],
    ['locked', locked([a, b], 'b', extras)],
  ])('clears the barred list and last judgment while %s', (_phase, state) => {
    expect(reduceRoom(state, questionEnded)).toEqual(idle([a, b], { opening: 2 }));
  });
});

describe('ending the game', () => {
  it('freezes the standings in join order', () => {
    const players = [player('a', 'Ada', 1), player('b', 'Bo', 4), player('c', 'Cy', 1)];
    expect(reduceRoom(idle(players), gameEnded)).toEqual(
      over(players, [standing('a', 'Ada', 1), standing('b', 'Bo', 4), standing('c', 'Cy', 1)]),
    );
  });

  it('keeps the barred list and the last judgment', () => {
    const extras = {
      barred: [barred('b'), barred('c', 'joinedLate')],
      lastJudgment: judgment('b', 'incorrect'),
    };
    const state = reduceRoom(idle([a, b, c], extras), gameEnded);
    expect(state).toMatchObject({ phase: 'over', ...extras });
  });

  it('is ignored in the lobby before the first question', () => {
    const state = lobby([a, b]);
    expect(reduceRoom(state, gameEnded)).toBe(state);
  });
});

describe('starting a new game', () => {
  it('keeps the players, clears scores and everything about the last question', () => {
    const state = over([player('a', 'Ada', 3), player('b', 'b', 1)], [standing('a', 'Ada', 3)], {
      opening: 7,
      barred: [barred('b')],
      lastJudgment: judgment('a', 'correct'),
    });
    expect(reduceRoom(state, newGameStarted)).toEqual(idle([a, b], { started: false, opening: 7 }));
  });
});

describe('events that do not fit the phase', () => {
  const states = {
    lobby: lobby([a, b]),
    idle: idle([a, b]),
    armed: armed([a, b], 1000, [candidate('a', 1010)]),
    locked: locked([a, b], 'a'),
    over: over([a, b], [standing('a', 'Ada', 0)]),
  };
  const everywhereBut = (...fitting: readonly (keyof typeof states)[]) =>
    Object.entries(states).filter(([name]) => fitting.every((fit) => fit !== name));
  const cases: readonly (readonly [RoomEvent, readonly (keyof typeof states)[]])[] = [
    [armAt(3000), ['lobby', 'idle']],
    [buzzed('b', 1020), ['armed']],
    [windowClosed, ['armed']],
    [judge('correct'), ['locked']],
    [judge('incorrect'), ['locked']],
    [questionEnded, ['armed', 'locked']],
    [gameEnded, ['idle']],
    [newGameStarted, ['over']],
  ];

  it.each(
    cases.flatMap(([event, fitting]) =>
      everywhereBut(...fitting).map(([name, state]) => ({ event, name, state })),
    ),
  )('ignores $event.type in $name', ({ event, state }) => {
    expect(reduceRoom(state, event)).toBe(state);
  });

  it.each(Object.entries(states))('ignores unknown leavers and known joiners in %s', (_, state) => {
    expect(reduceRoom(state, left('z'))).toBe(state);
    expect(reduceRoom(state, joined('a'))).toBe(state);
  });
});

describe('joining in each phase', () => {
  it('starts everyone at zero points, whatever the event carries', () => {
    const carriesScore = { id: pid('b'), name: 'b', score: 9 };
    const event: RoomEvent = { type: 'playerJoined', player: carriesScore };
    expect(reduceRoom(idle([a]), event)).toEqual(idle([a, b]));
  });

  it.each(['correct', 'incorrect'] as const)(
    'is barred until the next question while a %s verdict can still be undone',
    (verdict) => {
      const extras = { lastJudgment: judgment('a', verdict) };
      const between = reduceRoom(idle([a], extras), joined('b'));
      expect(between).toEqual(idle([a, b], { ...extras, barred: [barred('b', 'joinedLate')] }));
      expect(reduceRoom(between, armAt(3000))).toMatchObject({ phase: 'armed', barred: [] });
    },
  );

  it('is not barred between questions when nothing can be undone', () => {
    const extras = { barred: [barred('a')] };
    expect(reduceRoom(idle([a], extras), joined('b'))).toEqual(idle([a, b], extras));
  });

  it('loses a bar from between questions when a new game starts', () => {
    const state = play(locked([a], 'a'), judge('correct'), joined('b'), gameEnded, newGameStarted);
    expect(state).toEqual(idle([a, b], { started: false }));
  });

  it('adds no bar in a finished game, even with a last judgment', () => {
    const state = over([a], [standing('a', 'Ada', 1)], { lastJudgment: judgment('a', 'correct') });
    expect(reduceRoom(state, joined('b'))).toEqual({ ...state, players: [a, b] });
  });

  it('is barred when joining while locked', () => {
    expect(reduceRoom(locked([a, b], 'a'), joined('c'))).toEqual(
      locked([a, b, c], 'a', { barred: [barred('c', 'joinedLate')] }),
    );
  });

  it('does not re-open for late joiners alone', () => {
    const next = play(locked([a], 'a'), joined('b'), judge('incorrect'));
    expect(next).toMatchObject({ phase: 'idle', opening: 1 });
  });

  it('joins a finished game without a bar or a standing', () => {
    const standings = [standing('a', 'Ada', 2)];
    const state = over([player('a', 'Ada', 2)], standings);
    expect(reduceRoom(state, joined('b'))).toEqual(over([player('a', 'Ada', 2), b], standings));
  });
});

describe('leaving in each phase', () => {
  const extras = {
    opening: 2,
    barred: [barred('a'), barred('c', 'joinedLate')],
    lastJudgment: judgment('a', 'incorrect'),
  };
  const withoutA = { opening: 2, barred: [barred('c', 'joinedLate')] };
  const withoutC = { ...extras, barred: [barred('a')] };

  it('takes the bar and last judgment of the leaver along while idle', () => {
    expect(reduceRoom(idle([a, b, c], extras), left('a'))).toEqual(idle([b, c], withoutA));
    expect(reduceRoom(idle([a, b, c], extras), left('c'))).toEqual(idle([a, b], withoutC));
  });

  it('takes the bar and last judgment of the leaver along while armed', () => {
    const presses = [candidate('b', 2010)];
    const state = armed([a, b, c], 2000, presses, extras);
    expect(reduceRoom(state, left('a'))).toEqual(armed([b, c], 2000, presses, withoutA));
    expect(reduceRoom(state, left('c'))).toEqual(armed([a, b], 2000, presses, withoutC));
  });

  it('takes the bar of the leaver along while locked', () => {
    const state = locked([a, b, c], 'b', { opening: 2, barred: extras.barred });
    expect(reduceRoom(state, left('a'))).toEqual(locked([b, c], 'b', withoutA));
  });

  it('ends the question but keeps what undo needs when the last player who may buzz leaves', () => {
    const state = armed([a, b, c], 2000, [candidate('b', 2010)], extras);
    expect(reduceRoom(state, left('b'))).toEqual(idle([a, c], extras));
  });

  it('clears the bars when that leave follows no judgment', () => {
    const state = armed([b, c], 2000, [], withoutA);
    expect(reduceRoom(state, left('b'))).toEqual(idle([c], { opening: 2 }));
  });

  it('ends the question when an armed room empties', () => {
    expect(reduceRoom(armed([a], 1000, []), left('a'))).toEqual(idle([]));
  });

  it('ends the question without points or bars when the winner leaves', () => {
    const state = locked([a, player('b', 'b', 2), c], 'b', { barred: [barred('a')] });
    expect(reduceRoom(state, left('b'))).toEqual(idle([a, c]));
  });

  it('keeps the frozen standings when a player leaves a finished game', () => {
    const standings = [standing('a', 'Ada', 2), standing('b', 'b', 0)];
    const state = over([player('a', 'Ada', 2), b], standings, {
      barred: [barred('a')],
      lastJudgment: judgment('a', 'correct'),
    });
    expect(reduceRoom(state, left('a'))).toEqual(over([b], standings));
  });
});

describe('leaving and joining again', () => {
  it.each(['a', 'a2'])('does not lift a bar for a player who returns as %s', (returnsAs) => {
    const state = armed([a, b], 2000, [], {
      opening: 2,
      barred: [barred('a')],
      lastJudgment: judgment('a', 'incorrect'),
    });
    const returned = play(state, left('a'), joined(returnsAs));
    expect(returned).toEqual(
      armed([b, player(returnsAs)], 2000, [], {
        opening: 2,
        barred: [barred(returnsAs, 'joinedLate')],
      }),
    );
    expect(reduceRoom(returned, buzzed(returnsAs, 2010, 2))).toBe(returned);
  });
});

describe('undoing the last judgment', () => {
  it('takes the points of a correct answer back', () => {
    const before = locked([player('a', 'Ada', 2), player('b', 'b', 5)], 'a', {
      barred: [barred('b')],
    });
    expect(play(before, judge('correct'), undo())).toEqual(before);
  });

  it('takes back the points that were given, not the current constant', () => {
    const state = idle([player('a', 'Ada', 7)], {
      lastJudgment: { playerId: pid('a'), verdict: 'correct', points: 3 },
    });
    expect(reduceRoom(state, undo())).toEqual(locked([player('a', 'Ada', 4)], 'a'));
  });

  it.each([
    ['without presses waiting', []],
    ['with presses waiting', [buzzed('b', 2010, 2), buzzed('c', 2005, 2)]],
  ])('closes a re-opened buzzer %s and keeps its opening number', (_, presses) => {
    const undone = play(locked([a, b, c], 'a'), judge('incorrect'), ...presses, undo(2));
    expect(undone).toStrictEqual(locked([a, b, c], 'a', { opening: 2 }));
  });

  it('works after an incorrect answer with nobody left, and keeps the other bars', () => {
    const before = locked([a, b, c], 'a', {
      opening: 2,
      barred: [barred('b'), barred('c', 'joinedLate')],
    });
    expect(play(before, judge('incorrect', 2), undo(2))).toEqual(before);
  });

  it('goes back one step only', () => {
    const once = play(
      locked([a, b, c], 'a'),
      judge('incorrect'),
      buzzed('b', 2010, 2),
      windowClosed,
      judge('incorrect', 2),
      undo(3),
    );
    expect(once).toEqual(locked([a, b, c], 'b', { opening: 3, barred: [barred('a')] }));
    expect(reduceRoom(once, undo(3))).toBe(once);
  });

  it.each([1, 3])('ignores opening %d while opening 2 is current', (opening) => {
    const reopened = play(locked([a, b], 'a'), judge('incorrect'));
    expect(reduceRoom(reopened, undo(opening))).toBe(reopened);
    const between = play(locked([a, b], 'a', { opening: 2 }), judge('correct', 2));
    expect(reduceRoom(between, undo(opening))).toBe(between);
  });

  it('is ignored once the next buzz is decided', () => {
    const decided = play(
      locked([a, b], 'a'),
      judge('incorrect'),
      buzzed('b', 2010, 2),
      windowClosed,
    );
    expect(decided).toMatchObject({ phase: 'locked', winnerId: pid('b') });
    expect(reduceRoom(decided, undo(2))).toBe(decided);
  });

  it('is ignored after a new question or End question', () => {
    const asked = play(locked([a, b], 'a'), judge('correct'), armAt(3000));
    expect(reduceRoom(asked, undo(2))).toBe(asked);
    const ended = play(locked([a, b], 'a'), judge('incorrect'), questionEnded);
    expect(reduceRoom(ended, undo(2))).toBe(ended);
  });

  it('is ignored while locked and at game over, even with a last judgment', () => {
    const extras = { lastJudgment: judgment('a', 'correct') };
    const states = [locked([a, b], 'b', extras), over([a, b], [], extras)];
    for (const state of states) expect(reduceRoom(state, undo())).toBe(state);
  });

  it.each(['correct', 'incorrect'] as const)(
    'is ignored when the player judged %s has left, even if they return',
    (verdict) => {
      const gone = play(locked([a, b], 'a'), judge(verdict), left('a'));
      expect(reduceRoom(gone, undo(gone.opening))).toBe(gone);
      const returned = reduceRoom(gone, joined('a', 'Ada'));
      expect(reduceRoom(returned, undo(returned.opening))).toBe(returned);
    },
  );

  it('works after the only player who could still buzz left', () => {
    const undone = play(locked([a, b], 'a'), judge('incorrect'), left('b'), undo(2));
    expect(undone).toEqual(locked([a], 'a', { opening: 2 }));
  });

  it.each([
    ['correct', 1],
    ['incorrect', 2],
  ] as const)('keeps joins and leaves that followed a %s verdict', (verdict, opening) => {
    const undone = play(
      locked([a, b, c], 'a'),
      judge(verdict),
      joined('d'),
      left('b'),
      undo(opening),
    );
    expect(undone).toEqual(
      locked([a, c, player('d')], 'a', { opening, barred: [barred('d', 'joinedLate')] }),
    );
  });

  it('gives no second try to a player who left and joined again', () => {
    const again = play(
      locked([a, b], 'b', { opening: 2, barred: [barred('a')] }),
      judge('incorrect', 2),
      left('a'),
      joined('a', 'Ada'),
      undo(2),
      judge('incorrect', 2),
    );
    expect(again).toEqual(
      idle([b, a], {
        opening: 2,
        barred: [barred('a', 'joinedLate'), barred('b')],
        lastJudgment: judgment('b', 'incorrect'),
      }),
    );
  });

  it('allows the opposite verdict with the current opening', () => {
    const nowCorrect = play(locked([a, b], 'a'), judge('incorrect'), undo(2), judge('correct', 2));
    expect(nowCorrect).toEqual(
      idle([player('a', 'Ada', POINTS_PER_CORRECT), b], {
        opening: 2,
        lastJudgment: judgment('a', 'correct'),
      }),
    );

    const nowIncorrect = play(
      locked([a, b], 'a'),
      judge('correct'),
      undo(),
      judge('incorrect', 1, 4000),
    );
    expect(nowIncorrect).toEqual(
      armed([a, b], 4000, [], {
        opening: 2,
        barred: [barred('a')],
        lastJudgment: judgment('a', 'incorrect'),
      }),
    );
  });

  it('ignores a verdict that names the opening from before the undo', () => {
    const undone = play(locked([a, b], 'a'), judge('incorrect'), undo(2));
    expect(reduceRoom(undone, judge('incorrect', 1))).toBe(undone);
  });
});

describe('purity', () => {
  it('does not mutate its input', () => {
    const extras = {
      opening: 2,
      barred: [barred('d')],
      lastJudgment: judgment('d', 'incorrect'),
    };
    const players = [a, b, c, player('d')];
    const states: readonly RoomState[] = [
      idle(players, extras),
      armed(players, 1000, [candidate('a', 1010), candidate('b', 1020)], extras),
      locked(players, 'a', extras),
      over(players, [standing('a', 'Ada', 1)], extras),
    ];
    const events: readonly RoomEvent[] = [
      joined('e'),
      left('a'),
      left('d'),
      armAt(2000),
      buzzed('c', 1030, 2),
      windowClosed,
      judge('correct', 2),
      judge('incorrect', 2),
      undo(2),
      questionEnded,
      gameEnded,
      newGameStarted,
    ];

    expect(() => {
      for (const state of deepFreeze(states)) {
        for (const event of events) reduceRoom(state, event);
      }
    }).not.toThrow();
  });
});
