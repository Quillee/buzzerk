import { act, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { RoomState } from '../domain/types';
import { createMemoryStore } from '../recovery/fakePorts';
import { armedRoom, idleRoom, lockedRoom, overRoom, player } from '../screens/fakeStores';
import type { SoundCue } from './cues';
import { createSoundEngine, type SoundEngine } from './engine';
import { createRecordingAudio } from './fakeAudio';
import { createMuteStore } from './muteStore';
import { useRoomSounds, type RoomSoundSource } from './useRoomSounds';

const alice = player('a', 'Alice');
const bob = player('b', 'Bob');
const players = [alice, bob];

type Live = { readonly status: 'connected' | 'reconnecting'; readonly room: RoomState };

const readConnected = (state: Live): RoomSoundSource | null =>
  state.status === 'connected' ? { room: state.room, listener: { kind: 'host' } } : null;

function setup(initial: Live) {
  const audio = createRecordingAudio();
  const engine: SoundEngine = createSoundEngine({
    audio,
    mute: createMuteStore(createMemoryStore()),
    foreground: null,
  });
  engine.unlock();
  const store = createStore<Live>()(() => initial);
  const active = trackSubscriptions(store);
  const Listener = ({ target }: { readonly target: StoreApi<Live> }) => {
    useRoomSounds(target, engine, readConnected);
    return null;
  };
  const view = render(<Listener target={store} />);
  const set = (next: Live) => {
    act(() => {
      store.setState(next);
    });
  };
  const heard = (): readonly SoundCue[] => audio.played.map((entry) => entry.cue);
  return { store, view, Listener, set, heard, active };
}

function trackSubscriptions(store: StoreApi<Live>) {
  const subscribe = store.subscribe;
  let active = 0;
  store.subscribe = (listener) => {
    active += 1;
    const stop = subscribe(listener);
    return () => {
      active -= 1;
      stop();
    };
  };
  return () => active;
}

describe('useRoomSounds', () => {
  it('plays nothing for the first snapshot a device sees', () => {
    const { heard } = setup({ status: 'connected', room: armedRoom(players) });

    expect(heard()).toEqual([]);
  });

  it('plays the buzzer-open cue when the buzzer arms', () => {
    const { heard, set } = setup({ status: 'connected', room: idleRoom(players) });

    set({ status: 'connected', room: armedRoom(players) });

    expect(heard()).toEqual(['buzzerOpen']);
  });

  it('plays the verdict cue for a correct judgment', () => {
    const { heard, set } = setup({ status: 'connected', room: lockedRoom(players, alice.id) });

    set({
      status: 'connected',
      room: {
        ...idleRoom([{ ...alice, score: 1 }, bob]),
        opening: 1,
        started: true,
        lastJudgment: { playerId: alice.id, verdict: 'correct', points: 1 },
      },
    });

    expect(heard()).toEqual(['correct']);
  });

  it('plays nothing after a reconnect, even when the room moved on while away', () => {
    const { heard, set } = setup({ status: 'connected', room: idleRoom(players) });
    set({ status: 'reconnecting', room: idleRoom(players) });

    set({ status: 'connected', room: { ...armedRoom(players), opening: 4 } });

    expect(heard()).toEqual([]);
  });

  it('plays a cue for a change after the reconnect snapshot', () => {
    const { heard, set } = setup({ status: 'connected', room: idleRoom(players) });
    set({ status: 'reconnecting', room: idleRoom(players) });
    set({ status: 'connected', room: idleRoom(players) });

    set({ status: 'connected', room: armedRoom(players) });

    expect(heard()).toEqual(['buzzerOpen']);
  });

  it('plays game over once the game ends', () => {
    const { heard, set } = setup({ status: 'connected', room: armedRoom(players) });

    set({ status: 'connected', room: overRoom(players) });

    expect(heard()).toEqual(['gameOver']);
  });

  it('keeps one subscription across re-renders and drops it on unmount', () => {
    const { view, Listener, store, active } = setup({
      status: 'connected',
      room: idleRoom(players),
    });

    view.rerender(<Listener target={store} />);
    view.rerender(<Listener target={store} />);
    expect(active()).toBe(1);

    view.unmount();
    expect(active()).toBe(0);
  });
});
