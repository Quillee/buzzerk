import { describe, expect, it } from 'vitest';
import type { RoomCode } from '../domain/types';
import { createBrowserRoomLock } from './browserPorts';
import { createMemoryRoomLock } from './fakePorts';

const code = 'ABCD' as RoomCode;
const other = 'WXYZ' as RoomCode;

describe('memory room lock', () => {
  it('lets the first tab take a room and refuses the second', async () => {
    const lock = createMemoryRoomLock();
    const first = await lock.acquire(code);
    expect(first.success).toBe(true);
    expect(await lock.acquire(code)).toEqual({ success: false, error: 'held' });
  });

  it('reports a held room without taking it', async () => {
    const lock = createMemoryRoomLock();
    expect(await lock.isHeld(code)).toEqual({ success: true, data: false });
    await lock.acquire(code);
    expect(await lock.isHeld(code)).toEqual({ success: true, data: true });
    expect(await lock.isHeld(other)).toEqual({ success: true, data: false });
  });

  it('lets a different room be taken while one is held', async () => {
    const lock = createMemoryRoomLock();
    await lock.acquire(code);
    expect((await lock.acquire(other)).success).toBe(true);
  });

  it('frees the room on release, and release twice is harmless', async () => {
    const lock = createMemoryRoomLock();
    const first = await lock.acquire(code);
    if (!first.success) throw new Error('not acquired');
    first.data.release();
    first.data.release();
    expect((await lock.acquire(code)).success).toBe(true);
  });

  it('a stale handle cannot release a lock a later tab now holds', async () => {
    const lock = createMemoryRoomLock();
    const first = await lock.acquire(code);
    if (!first.success) throw new Error('not acquired');
    first.data.release();
    await lock.acquire(code);
    first.data.release();
    expect(await lock.acquire(code)).toEqual({ success: false, error: 'held' });
  });

  it('frees the room at once by default, and only later with a deferred release', async () => {
    const eager = createMemoryRoomLock();
    const first = await eager.acquire(code);
    if (first.success) void first.data.release();
    expect(await eager.isHeld(code)).toEqual({ success: true, data: false });

    const deferred = createMemoryRoomLock({ deferRelease: (done) => queueMicrotask(done) });
    const second = await deferred.acquire(code);
    if (!second.success) throw new Error('not acquired');
    const released = second.data.release();
    expect(await deferred.isHeld(code)).toEqual({ success: true, data: true });
    await released;
    expect(await deferred.isHeld(code)).toEqual({ success: true, data: false });
  });

  it('reports unavailable when the browser has no locks', async () => {
    const lock = createMemoryRoomLock({ available: false });
    expect(await lock.acquire(code)).toEqual({ success: false, error: 'unavailable' });
    expect(await lock.isHeld(code)).toEqual({ success: false, error: 'unavailable' });
  });
});

type LockOptions = { readonly ifAvailable?: boolean };
type LockCallback = (lock: object | null) => unknown;

function fakeNavigatorLocks() {
  const held = new Set<string>();
  return {
    request: async (name: string, options: LockOptions, callback: LockCallback) => {
      if (held.has(name)) {
        if (options.ifAvailable === true) return callback(null);
        throw new Error('would wait');
      }
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
      }
    },
    query: () => Promise.resolve({ held: [...held].map((name) => ({ name })), pending: [] }),
  };
}

describe('browser room lock over navigator.locks', () => {
  it('holds the lock until released and refuses a second tab meanwhile', async () => {
    const locks = fakeNavigatorLocks();
    const lock = createBrowserRoomLock(() => locks);
    const first = await lock.acquire(code);
    expect(first.success).toBe(true);
    expect(await lock.acquire(code)).toEqual({ success: false, error: 'held' });
    expect(await lock.isHeld(code)).toEqual({ success: true, data: true });
    if (first.success) first.data.release();
    await Promise.resolve();
    await Promise.resolve();
    expect(await lock.isHeld(code)).toEqual({ success: true, data: false });
  });

  it('settles the release only once the browser has freed the lock', async () => {
    const locks = fakeNavigatorLocks();
    const lock = createBrowserRoomLock(() => locks);
    const first = await lock.acquire(code);
    if (!first.success) throw new Error('not acquired');

    await first.data.release();

    expect(await lock.isHeld(code)).toEqual({ success: true, data: false });
  });

  it('reports a lock held for one room as not held for another', async () => {
    const locks = fakeNavigatorLocks();
    const lock = createBrowserRoomLock(() => locks);
    await lock.acquire(code);
    expect(await lock.isHeld(other)).toEqual({ success: true, data: false });
    expect((await lock.acquire(other)).success).toBe(true);
  });

  it('reports unavailable when navigator.locks is missing', async () => {
    const lock = createBrowserRoomLock(() => undefined);
    expect(await lock.acquire(code)).toEqual({ success: false, error: 'unavailable' });
    expect(await lock.isHeld(code)).toEqual({ success: false, error: 'unavailable' });
  });

  it('reports unavailable when the lock request throws', async () => {
    const lock = createBrowserRoomLock(() => ({
      request: () => Promise.reject(new Error('insecure context')),
      query: () => Promise.reject(new Error('insecure context')),
    }));
    expect(await lock.acquire(code)).toEqual({ success: false, error: 'unavailable' });
    expect(await lock.isHeld(code)).toEqual({ success: false, error: 'unavailable' });
  });

  it('reports unavailable when reading the lock manager throws', async () => {
    const lock = createBrowserRoomLock(() => {
      throw new Error('denied');
    });
    expect(await lock.acquire(code)).toEqual({ success: false, error: 'unavailable' });
  });
});
