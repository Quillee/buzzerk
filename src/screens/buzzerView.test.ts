import { describe, expect, it } from 'vitest';
import { deriveBuzzerView } from './buzzerView';
import { armedRoom, idleRoom, lockedRoom, overRoom, player } from './fakeStores';

const alice = player('a', 'Alice');
const bob = player('b', 'Bob');

const open = { kind: 'armed', hasBuzzed: false, isConfirmed: false, wrongName: null };

describe('deriveBuzzerView', () => {
  it('is waiting without a room', () => {
    expect(deriveBuzzerView(null, alice.id)).toEqual({ kind: 'waiting' });
  });

  it('is waiting while the room is idle', () => {
    expect(deriveBuzzerView(idleRoom([alice]), alice.id)).toEqual({ kind: 'waiting' });
  });

  it('is waiting once the game is over', () => {
    expect(deriveBuzzerView(overRoom([alice]), alice.id)).toEqual({ kind: 'waiting' });
  });

  it('is armed without a buzz when I am not a candidate', () => {
    const room = armedRoom([alice, bob], ['b']);
    expect(deriveBuzzerView(room, alice.id)).toEqual(open);
  });

  it('sits me out while others may buzz when I am barred', () => {
    const room = {
      ...armedRoom([alice, bob]),
      barred: [{ playerId: alice.id, reason: 'joinedLate' as const }],
    };
    expect(deriveBuzzerView(room, alice.id)).toEqual({ kind: 'late', winnerName: null });
    expect(deriveBuzzerView(room, bob.id)).toEqual(open);
  });

  it('is armed with a buzz when I am a candidate', () => {
    const room = armedRoom([alice, bob], ['a', 'b']);
    expect(deriveBuzzerView(room, alice.id)).toEqual({
      ...open,
      hasBuzzed: true,
      isConfirmed: true,
    });
  });

  it('is armed without a buzz when I am unknown', () => {
    const room = armedRoom([alice, bob], ['a']);
    expect(deriveBuzzerView(room, null)).toEqual(open);
  });

  it('is won when I am the locked winner', () => {
    const room = lockedRoom([alice, bob], 'a');
    expect(deriveBuzzerView(room, alice.id)).toEqual({ kind: 'won' });
  });

  it('names the rival when someone else won', () => {
    const room = lockedRoom([alice, bob], 'b');
    expect(deriveBuzzerView(room, alice.id)).toEqual({ kind: 'rival', winnerName: 'Bob' });
  });

  it('names an unknown winner as another player', () => {
    const room = lockedRoom([alice], 'gone');
    expect(deriveBuzzerView(room, alice.id)).toEqual({
      kind: 'rival',
      winnerName: 'Another player',
    });
  });

  it('shows the rival to a spectator who is not in the room', () => {
    const room = lockedRoom([alice, bob], 'a');
    expect(deriveBuzzerView(room, null)).toEqual({ kind: 'rival', winnerName: 'Alice' });
  });
});
