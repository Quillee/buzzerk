import { createStore, type StoreApi } from 'zustand/vanilla';
import type { KeyValueStore } from '../recovery/ports';

export const MUTE_STORAGE_KEY = 'buzzerk.sound.muted';

export type MuteState = {
  readonly muted: boolean;
  readonly setMuted: (muted: boolean) => void;
  readonly toggle: () => void;
};

export type MuteStore = StoreApi<MuteState>;

function readMuted(storage: KeyValueStore): boolean {
  const saved = storage.get(MUTE_STORAGE_KEY);
  return saved.success && saved.data === 'true';
}

export function createMuteStore(storage: KeyValueStore): MuteStore {
  return createStore<MuteState>()((set, get) => {
    const setMuted = (muted: boolean) => {
      set({ muted });
      storage.set(MUTE_STORAGE_KEY, muted ? 'true' : 'false');
    };
    return {
      muted: readMuted(storage),
      setMuted,
      toggle: () => setMuted(!get().muted),
    };
  });
}
