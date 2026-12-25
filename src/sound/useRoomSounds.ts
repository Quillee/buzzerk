import { useEffect } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import type { RoomState } from '../domain/types';
import { cuesForChange, type Listener } from './cues';
import type { SoundEngine } from './engine';

export type RoomSoundSource = { readonly room: RoomState; readonly listener: Listener };

// A snapshot seen while not live (reconnecting, not yet joined, a new store) forgets the last
// room, so the first snapshot after a connect, reconnect or restore plays nothing.
export function useRoomSounds<S>(
  store: StoreApi<S>,
  engine: SoundEngine,
  read: (state: S) => RoomSoundSource | null,
): void {
  useEffect(() => {
    let previous: RoomState | null = null;
    const hear = (state: S) => {
      const source = read(state);
      if (source === null) {
        previous = null;
        return;
      }
      engine.play(cuesForChange(previous, source.room, source.listener));
      previous = source.room;
    };
    hear(store.getState());
    return store.subscribe(hear);
  }, [store, engine, read]);
}
