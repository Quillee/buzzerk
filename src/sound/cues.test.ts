import { describe, expect, it } from 'vitest';
import { createRoom, reduceRoom } from '../domain/reducer';
import {
  DEFAULT_ROOM_SETTINGS,
  type PlayerId,
  type RoomCode,
  type RoomEvent,
  type RoomSettings,
  type RoomState,
} from '../domain/types';
import { cuesForChange, type Listener, type SoundCue } from './cues';

const CODE = 'ABCD' as RoomCode;
const pid = (id: string) => id as PlayerId;
const HOST: Listener = { kind: 'host' };
const ANA: Listener = { kind: 'player', playerId: pid('ana') };
const BEN: Listener = { kind: 'player', playerId: pid('ben') };
const LISTENERS: readonly Listener[] = [HOST, ANA, BEN];

const run = (settings: RoomSettings, events: readonly RoomEvent[]): RoomState =>
  events.reduce(reduceRoom, createRoom(CODE, settings));

const join = (id: string): RoomEvent => ({
  type: 'playerJoined',
  player: { id: pid(id), name: id },
});
const buzz = (id: string, opening: number): RoomEvent => ({
  type: 'buzzReceived',
  playerId: pid(id),
  correctedAt: 1_000,
  opening,
});
const correct: RoomEvent = { type: 'judged', opening: 1, verdict: 'correct', multiplier: 1, at: 5 };
const wrong = (opening: number): RoomEvent => ({
  type: 'judged',
  opening,
  verdict: 'incorrect',
  at: 5,
});

const LOCK_OUT = DEFAULT_ROOM_SETTINGS;
const ENDS: RoomSettings = { rebuzzRule: 'wrongEndsQuestion' };
const lobby = [join('ana'), join('ben')] as const;
const armedEvents = [...lobby, { type: 'armed', at: 10 } as const] as const;
const lockedEvents = [...armedEvents, buzz('ana', 1), { type: 'buzzWindowClosed' } as const];

type Row = {
  readonly name: string;
  readonly settings?: RoomSettings;
  readonly before: readonly RoomEvent[];
  readonly after: readonly RoomEvent[];
  readonly cues: readonly SoundCue[];
};

const rows: readonly Row[] = [
  {
    name: 'buzzer opens from the lobby',
    before: lobby,
    after: [{ type: 'armed', at: 10 }],
    cues: ['buzzerOpen'],
  },
  { name: 'a buzz arrives while armed', before: armedEvents, after: [buzz('ana', 1)], cues: [] },
  {
    name: 'the window closes with a winner',
    before: [...armedEvents, buzz('ana', 1)],
    after: [{ type: 'buzzWindowClosed' }],
    cues: ['buzzWon'],
  },
  {
    name: 'the window closes with no candidate',
    before: armedEvents,
    after: [{ type: 'buzzWindowClosed' }],
    cues: [],
  },
  { name: 'a correct verdict', before: lockedEvents, after: [correct], cues: ['correct'] },
  {
    name: 'a wrong verdict that re-opens the buzzer',
    before: lockedEvents,
    after: [wrong(1)],
    cues: ['wrong', 'buzzerOpen'],
  },
  {
    name: 'a wrong verdict under the second rule',
    settings: ENDS,
    before: lockedEvents,
    after: [wrong(1)],
    cues: ['wrong'],
  },
  {
    name: 'a wrong verdict from the last player standing',
    before: [join('ana'), { type: 'armed', at: 10 }, buzz('ana', 1), { type: 'buzzWindowClosed' }],
    after: [wrong(1)],
    cues: ['wrong'],
  },
  {
    name: 'the host ends the game between questions',
    before: [...lockedEvents, correct],
    after: [{ type: 'gameEnded' }],
    cues: ['gameOver'],
  },
  {
    name: 'the host ends the game after a wrong verdict under the second rule',
    settings: ENDS,
    before: [...lockedEvents, wrong(1)],
    after: [{ type: 'gameEnded' }],
    cues: ['gameOver'],
  },
  {
    name: 'an end of game that the room ignores while locked',
    before: lockedEvents,
    after: [{ type: 'gameEnded' }],
    cues: [],
  },
  {
    name: 'an end of game that the room ignores before the first question',
    before: lobby,
    after: [{ type: 'gameEnded' }],
    cues: [],
  },
  {
    name: 'the host arms again after a correct verdict',
    before: [...lockedEvents, correct],
    after: [{ type: 'armed', at: 20 }],
    cues: ['buzzerOpen'],
  },
  {
    name: 'the host arms again after a wrong verdict under the second rule',
    settings: ENDS,
    before: [...lockedEvents, wrong(1)],
    after: [{ type: 'armed', at: 20 }],
    cues: ['buzzerOpen'],
  },
  {
    name: 'the host undoes a correct verdict',
    before: [...lockedEvents, correct],
    after: [{ type: 'judgmentUndone', opening: 1 }],
    cues: [],
  },
  {
    name: 'the host undoes a wrong verdict that re-opened',
    before: [...lockedEvents, wrong(1)],
    after: [{ type: 'judgmentUndone', opening: 2 }],
    cues: [],
  },
  {
    name: 'the host undoes a wrong verdict under the second rule',
    settings: ENDS,
    before: [...lockedEvents, wrong(1)],
    after: [{ type: 'judgmentUndone', opening: 1 }],
    cues: [],
  },
  { name: 'a player joins while armed', before: armedEvents, after: [join('cy')], cues: [] },
  {
    name: 'a player goes away and comes back',
    before: armedEvents,
    after: [
      { type: 'playerAway', playerId: pid('ben') },
      { type: 'playerBack', playerId: pid('ben') },
    ],
    cues: [],
  },
  {
    name: 'a player leaves a locked question that is not theirs',
    before: lockedEvents,
    after: [{ type: 'playerRemoved', playerId: pid('ben') }],
    cues: [],
  },
  {
    name: 'a score edit while locked',
    before: lockedEvents,
    after: [{ type: 'scoreEdited', playerId: pid('ben'), score: 7 }],
    cues: [],
  },
  {
    name: 'a score edit that discards undo',
    before: [...lockedEvents, correct],
    after: [{ type: 'scoreEdited', playerId: pid('ana'), score: 7 }],
    cues: [],
  },
  {
    name: 'the question ends from armed',
    before: armedEvents,
    after: [{ type: 'questionEnded' }],
    cues: [],
  },
  {
    name: 'a new game after the game ended',
    before: [...lockedEvents, correct, { type: 'gameEnded' }],
    after: [{ type: 'newGameStarted' }],
    cues: [],
  },
  {
    name: 'the host is restored mid-question',
    before: armedEvents,
    after: [{ type: 'roomRestored' }],
    cues: [],
  },
  {
    name: 'a missed snapshot: the buzzer re-opened for a later question',
    before: armedEvents,
    after: [buzz('ana', 1), { type: 'buzzWindowClosed' }, correct, { type: 'armed', at: 20 }],
    cues: ['buzzerOpen'],
  },
  {
    name: 'a missed snapshot: a verdict seen without the locked snapshot',
    before: armedEvents,
    after: [buzz('ana', 1), { type: 'buzzWindowClosed' }, correct],
    cues: [],
  },
  {
    name: 'a missed snapshot: a win at a later opening',
    before: armedEvents,
    after: [
      buzz('ana', 1),
      { type: 'buzzWindowClosed' },
      wrong(1),
      buzz('ben', 2),
      { type: 'buzzWindowClosed' },
    ],
    cues: [],
  },
  {
    name: 'a stale judgment for another opening',
    before: lockedEvents,
    after: [wrong(9)],
    cues: [],
  },
];

describe('cuesForChange table', () => {
  for (const row of rows) {
    for (const listener of LISTENERS) {
      const who = listener.kind === 'host' ? 'host' : `player ${listener.playerId}`;
      it(`${row.name}: ${who} hears ${row.cues.join(', ') || 'nothing'}`, () => {
        const settings = row.settings ?? LOCK_OUT;
        const previous = run(settings, row.before);
        const next = run(settings, [...row.before, ...row.after]);
        expect(cuesForChange(previous, next, listener)).toEqual(row.cues);
      });
    }
  }
});

describe('cuesForChange silence', () => {
  it('plays nothing on the first snapshot after joining, reconnecting or restoring', () => {
    const phases = [
      run(LOCK_OUT, lobby),
      run(LOCK_OUT, armedEvents),
      run(LOCK_OUT, lockedEvents),
      run(LOCK_OUT, [...lockedEvents, correct]),
      run(LOCK_OUT, [...lockedEvents, correct, { type: 'gameEnded' }]),
    ];
    for (const room of phases) {
      for (const listener of LISTENERS) expect(cuesForChange(null, room, listener)).toEqual([]);
    }
  });

  it('plays nothing when the same snapshot repeats', () => {
    const states = [
      run(LOCK_OUT, armedEvents),
      run(LOCK_OUT, lockedEvents),
      run(LOCK_OUT, [...lockedEvents, correct]),
      run(LOCK_OUT, [...lockedEvents, wrong(1)]),
      run(LOCK_OUT, [...lockedEvents, correct, { type: 'gameEnded' }]),
    ];
    for (const room of states) {
      for (const listener of LISTENERS) {
        expect(cuesForChange(room, room, listener)).toEqual([]);
        expect(cuesForChange(room, structuredClone(room), listener)).toEqual([]);
      }
    }
  });

  it('plays nothing when the snapshot belongs to a different room', () => {
    const previous = run(LOCK_OUT, lobby);
    const next = { ...run(LOCK_OUT, armedEvents), code: 'WXYZ' as RoomCode };
    expect(cuesForChange(previous, next, HOST)).toEqual([]);
  });

  it('plays the judgment cue again for an identical judgment in a later question', () => {
    const first = run(LOCK_OUT, [...lockedEvents, correct]);
    const second = run(LOCK_OUT, [
      ...lockedEvents,
      correct,
      { type: 'armed', at: 20 },
      buzz('ana', 2),
      { type: 'buzzWindowClosed' },
    ]);
    const judged = reduceRoom(second, { ...correct, opening: 2 });
    expect(first.lastJudgment).toEqual(judged.lastJudgment);
    expect(cuesForChange(second, judged, HOST)).toEqual(['correct']);
  });
});

describe('cuesForChange for a whole game', () => {
  it('lists the cues of a scripted round in order, the same for every listener', () => {
    const script: readonly RoomEvent[] = [
      ...lobby,
      { type: 'armed', at: 10 },
      buzz('ben', 1),
      { type: 'buzzWindowClosed' },
      wrong(1),
      buzz('ana', 2),
      { type: 'buzzWindowClosed' },
      { ...correct, opening: 2 },
      { type: 'gameEnded' },
    ];
    for (const listener of LISTENERS) {
      let room = createRoom(CODE, LOCK_OUT);
      const heard: SoundCue[] = [];
      for (const event of script) {
        const next = reduceRoom(room, event);
        heard.push(...cuesForChange(room, next, listener));
        room = next;
      }
      expect(heard).toEqual([
        'buzzerOpen',
        'buzzWon',
        'wrong',
        'buzzerOpen',
        'buzzWon',
        'correct',
        'gameOver',
      ]);
    }
  });
});
