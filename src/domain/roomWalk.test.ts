import { describe, expect, it } from 'vitest';
import { parseRoomState } from './protocol';
import { createRoom, reduceRoom } from './reducer';
import type { PlayerId, RoomCode, RoomEvent, RoomState } from './types';

const WALKS = 80;
const STEPS = 150;
const SCORING_EVENTS: ReadonlySet<RoomEvent['type']> = new Set<RoomEvent['type']>([
  'judged',
  'judgmentUndone',
  'newGameStarted',
]);
const IDS = ['a', 'b', 'c', 'd', 'e'].map((id) => id as PlayerId);

type Random = (below: number) => number;

// mulberry32: small, seeded, and the same on every machine.
function seededRandom(seed: number): Random {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

function pick<T>(random: Random, items: readonly T[]): T {
  const item = items[random(items.length)];
  if (item === undefined) throw new Error('nothing to pick from');
  return item;
}

function randomEvent(random: Random, state: RoomState, now: number): RoomEvent {
  const playerId = pick(random, IDS);
  const opening = Math.max(0, state.opening + pick(random, [0, 0, 0, 0, -1, 1]));
  const events: readonly RoomEvent[] = [
    { type: 'playerJoined', player: { id: playerId, name: `Player ${playerId}` } },
    { type: 'playerJoined', player: { id: playerId, name: `Player ${playerId}` } },
    { type: 'playerAway', playerId },
    { type: 'playerAway', playerId },
    { type: 'playerBack', playerId },
    { type: 'playerRemoved', playerId },
    { type: 'armed', at: now },
    { type: 'armed', at: now },
    { type: 'buzzReceived', playerId, correctedAt: now - random(3), opening },
    { type: 'buzzReceived', playerId, correctedAt: now - random(3), opening },
    { type: 'buzzWindowClosed' },
    { type: 'buzzWindowClosed' },
    { type: 'judged', opening, verdict: 'incorrect', at: now },
    { type: 'judged', opening, verdict: 'incorrect', at: now },
    { type: 'judged', opening, verdict: 'correct', at: now },
    { type: 'judged', opening, verdict: 'correct', at: now },
    { type: 'judgmentUndone', opening },
    { type: 'questionEnded' },
    { type: 'gameEnded' },
    { type: 'newGameStarted' },
  ];
  return pick(random, events);
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

const isUnique = (ids: readonly PlayerId[]): boolean => new Set(ids).size === ids.length;

const isWithin = (ids: readonly PlayerId[], all: readonly PlayerId[]): boolean =>
  ids.every((id) => all.includes(id));

// Calling Vitest's expect for each of these made the walk slow enough to time out.
function check(holds: boolean, problem: string): void {
  if (!holds) throw new Error(problem);
}

function expectSoundStep(before: RoomState, event: RoomEvent, after: RoomState): void {
  if (after === before) return;
  check(JSON.stringify(after) !== JSON.stringify(before), `${event.type} copied the same state`);

  const opens = after.phase === 'armed' && before.phase !== 'armed';
  check(after.opening === before.opening + (opens ? 1 : 0), `${event.type} broke the opening`);

  const present = after.players.map((player) => player.id);
  const barredIds = after.barred.map((bar) => bar.playerId);
  check(isUnique(present), 'a player is listed twice');
  check(isUnique(barredIds) && isWithin(barredIds, present), 'unsound barred list');
  if (after.phase === 'armed') {
    const candidateIds = after.candidates.map((candidate) => candidate.playerId);
    check(isUnique(candidateIds) && isWithin(candidateIds, present), 'unsound candidates');
    check(!candidateIds.some((id) => barredIds.includes(id)), 'a barred player is a candidate');
  }

  if (!SCORING_EVENTS.has(event.type)) {
    for (const player of after.players) {
      const earlier = before.players.find((other) => other.id === player.id);
      check(player.score === (earlier?.score ?? 0), `${event.type} changed a score`);
    }
  }
  if (event.type === 'judged') {
    const undone = reduceRoom(after, { type: 'judgmentUndone', opening: after.opening });
    expect(undone).toStrictEqual({ ...before, opening: after.opening });
  }

  expect(parseRoomState(JSON.parse(JSON.stringify(after)))).toStrictEqual({
    success: true,
    data: after,
  });
}

function describeStep(before: RoomState, event: RoomEvent, after: RoomState): string {
  if (after === before) return `${event.type} ignored in ${before.phase}`;
  return `${event.type}: ${before.phase} to ${after.phase}`;
}

describe('random walks through the room', () => {
  it('keeps every invariant and survives JSON and the parser at each step', () => {
    const seen = new Set<string>();
    let highestScore = 0;

    for (let seed = 1; seed <= WALKS; seed += 1) {
      const random = seededRandom(seed);
      let state = deepFreeze(createRoom('ABCD' as RoomCode));
      for (let step = 1; step <= STEPS; step += 1) {
        const event = deepFreeze(randomEvent(random, state, step * 2));
        const next = deepFreeze(reduceRoom(state, event));
        expectSoundStep(state, event, next);
        seen.add(describeStep(state, event, next));
        highestScore = Math.max(highestScore, ...next.players.map((player) => player.score));
        state = next;
      }
    }

    expect(highestScore).toBeGreaterThan(1);
    expect([...seen]).toEqual(
      expect.arrayContaining([
        'playerJoined: idle to idle',
        'playerJoined: armed to armed',
        'playerJoined: locked to locked',
        'playerJoined: over to over',
        'playerRemoved: idle to idle',
        'playerRemoved: armed to armed',
        'playerRemoved: armed to idle',
        'playerRemoved: locked to locked',
        'playerRemoved: locked to idle',
        'playerRemoved: over to over',
        'armed: idle to armed',
        'buzzReceived: armed to armed',
        'buzzReceived ignored in armed',
        'buzzWindowClosed: armed to locked',
        'judged: locked to armed',
        'judged: locked to idle',
        'judged ignored in locked',
        'judgmentUndone: idle to locked',
        'judgmentUndone: armed to locked',
        'judgmentUndone ignored in idle',
        'judgmentUndone ignored in armed',
        'judgmentUndone ignored in locked',
        'judgmentUndone ignored in over',
        'questionEnded: armed to idle',
        'questionEnded: locked to idle',
        'gameEnded: idle to over',
        'gameEnded ignored in idle',
        'newGameStarted: over to idle',
      ]),
    );
  });
});
