import { describe, expect, it } from 'vitest';
import { createMemoryStore } from '../recovery/fakePorts';
import { createMuteStore, MUTE_STORAGE_KEY } from './muteStore';

describe('createMuteStore', () => {
  it('starts with sound on when nothing is saved', () => {
    expect(createMuteStore(createMemoryStore()).getState().muted).toBe(false);
  });

  it('remembers a mute across a reload', () => {
    const storage = createMemoryStore();
    createMuteStore(storage).getState().setMuted(true);
    expect(createMuteStore(storage).getState().muted).toBe(true);
  });

  it('remembers an unmute across a reload', () => {
    const storage = createMemoryStore();
    const first = createMuteStore(storage);
    first.getState().setMuted(true);
    first.getState().toggle();
    expect(first.getState().muted).toBe(false);
    expect(createMuteStore(storage).getState().muted).toBe(false);
  });

  it('writes under one key on each change and reads once at start', () => {
    const storage = createMemoryStore();
    const store = createMuteStore(storage);
    expect([...storage.raw.keys()]).toEqual([]);
    store.getState().toggle();
    expect([...storage.raw.keys()]).toEqual([MUTE_STORAGE_KEY]);
    storage.raw.set(MUTE_STORAGE_KEY, 'false');
    expect(store.getState().muted).toBe(true);
  });

  it('treats an unreadable saved value as sound on', () => {
    for (const saved of ['', 'yes', '1', '{"muted":true}']) {
      const storage = createMemoryStore();
      storage.raw.set(MUTE_STORAGE_KEY, saved);
      expect(createMuteStore(storage).getState().muted).toBe(false);
    }
  });

  it('keeps working for the page when storage is unavailable', () => {
    const storage = createMemoryStore();
    storage.setBroken(true);
    const store = createMuteStore(storage);
    expect(store.getState().muted).toBe(false);
    store.getState().toggle();
    expect(store.getState().muted).toBe(true);
    store.getState().setMuted(false);
    expect(store.getState().muted).toBe(false);
  });

  it('keeps one device from affecting another', () => {
    const first = createMuteStore(createMemoryStore());
    const second = createMuteStore(createMemoryStore());
    first.getState().setMuted(true);
    expect(second.getState().muted).toBe(false);
  });
});
