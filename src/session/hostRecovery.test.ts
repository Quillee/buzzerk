import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostMessage } from '../domain/protocol';
import type { Result } from '../domain/result';
import type { PlayerTransport, Transport } from '../domain/transport';
import type { PlayerId, RoomCode, RoomSettings, RoomState } from '../domain/types';
import { createRoom } from '../domain/reducer';
import {
  createFakeCrypto,
  createFakeRandom,
  createMemoryRoomLock,
  createMemoryStore,
  type MemoryStore,
} from '../recovery/fakePorts';
import type { LockHandle, RoomLock } from '../recovery/ports';
import {
  createHostRoomSave,
  createPlayerSeats,
  createHostTabMarker,
  HOST_ROOM_KEY,
  SAVE_MAX_AGE_MS,
  type HostRoomSave,
} from '../recovery/savedSessions';
import { createFakeNetwork, type FakeNetwork } from '../transport/fakeTransport';
import {
  createHostStore,
  planHostStart,
  resumeHostRoom,
  type HostRecovery,
  type HostStore,
} from './hostStore';
import { createPlayerStore, type PlayerStore } from './playerStore';

const CODE = 'ABCD' as RoomCode;
const OTHER_CODE = 'WXYZ' as RoomCode;
const SECRET = 'S'.repeat(43);
const TOKEN = 'T'.repeat(43);
const crypto = createFakeCrypto();

const settle = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function expectOk<T, E>(result: Result<T, E>): T {
  if (!result.success) throw new Error(`expected ok, got ${String(result.error)}`);
  return result.data;
}

function expectErr<T, E>(result: Result<T, E>): E {
  if (result.success) throw new Error('expected an error');
  return result.error;
}

function counterIds(prefix = 'player'): () => PlayerId {
  let count = 0;
  return () => {
    count += 1;
    return `${prefix}-${count}` as PlayerId;
  };
}

type Browser = {
  readonly local: MemoryStore;
  readonly session: MemoryStore;
  readonly lock: RoomLock;
  readonly rooms: HostRoomSave;
  readonly recovery: HostRecovery;
  readonly clockNow: { offset: number };
};

type BrowserOptions = { readonly lock?: RoomLock };

function newBrowser(options: BrowserOptions = {}): Browser {
  const local = createMemoryStore();
  const session = createMemoryStore();
  const lock = options.lock ?? createMemoryRoomLock();
  const clockNow = { offset: 0 };
  const clock = () => Date.now() + clockNow.offset;
  const rooms = createHostRoomSave({ store: local, clock });
  return {
    local,
    session,
    lock,
    rooms,
    recovery: { rooms, lock, tab: createHostTabMarker(session) },
    clockNow,
  };
}

const hostClock = (browser: Browser) => () => Date.now() + browser.clockNow.offset;

// Another tab of the same browser: shared storage and locks, its own session storage.
function otherTab(browser: Browser): Browser {
  const session = createMemoryStore();
  return {
    ...browser,
    session,
    recovery: { ...browser.recovery, tab: createHostTabMarker(session) },
  };
}

function hostDeps(network: FakeNetwork, browser: Browser, peerId = 'host', transport?: Transport) {
  return {
    transport: transport ?? network.createTransport({ peerId }),
    clock: hostClock(browser),
    createPlayerId: counterIds(),
    random: createFakeRandom(),
    crypto,
    recovery: browser.recovery,
  };
}

async function openNewHost(
  network: FakeNetwork,
  browser: Browser,
  peerId = 'host',
  code: RoomCode = CODE,
): Promise<HostStore> {
  const host = createHostStore({ ...hostDeps(network, browser, peerId), code });
  await settle(0);
  return host;
}

async function resume(
  network: FakeNetwork,
  browser: Browser,
  peerId = 'host-2',
): Promise<Awaited<ReturnType<typeof resumeHostRoom>>> {
  const result = await resumeHostRoom(hostDeps(network, browser, peerId));
  await settle(0);
  return result;
}

type Tab = { readonly store: PlayerStore; readonly name: string };

async function seat(network: FakeNetwork, name: string, local: MemoryStore): Promise<Tab> {
  const seats = createPlayerSeats({
    local,
    session: createMemoryStore(),
    clock: () => Date.now(),
  });
  const store = createPlayerStore({
    transport: network.createTransport({ peerId: name.toLowerCase() }),
    clock: () => Date.now(),
    seats,
    crypto,
    jitter: () => 0.5,
  });
  await store.getState().join(CODE, name);
  await settle(3_000);
  return { store, name };
}

const players = (host: HostStore) => host.getState().room.players;
const scoreOf = (host: HostStore, name: string) =>
  players(host).find((player) => player.name === name)?.score;
const presenceOf = (host: HostStore, name: string) =>
  players(host).find((player) => player.name === name)?.presence;
const saved = (browser: Browser, code: RoomCode = CODE) => expectOk(browser.rooms.load(code));
const hasSave = (browser: Browser, code: RoomCode = CODE) => browser.rooms.load(code).success;

async function score(host: HostStore, tab: Tab): Promise<void> {
  host.getState().arm();
  await settle(50);
  tab.store.getState().buzz();
  await settle(1_000);
  host.getState().judge(host.getState().room.opening, 'correct');
  await settle(50);
}

async function crashHost(network: FakeNetwork, host: HostStore, peerId = 'host'): Promise<void> {
  network.crash(peerId);
  host.getState().close();
  await settle(0);
}

type RawClient = { readonly received: HostMessage[]; readonly transport: PlayerTransport };

async function rawClient(network: FakeNetwork, peerId: string): Promise<RawClient> {
  const transport = expectOk(await network.createTransport({ peerId }).join(CODE));
  const received: HostMessage[] = [];
  transport.onMessage((message) => {
    received.push(message);
    if (message.type !== 'syncPing') return;
    transport.send({ type: 'syncPong', pingId: message.pingId, clientAt: Date.now() });
  });
  return { received, transport };
}

function lockSpy(inner: RoomLock, events: string[]): RoomLock {
  return {
    isHeld: inner.isHeld,
    acquire: async (code) => {
      events.push('lock');
      const result = await inner.acquire(code);
      if (!result.success) return result;
      const handle: LockHandle = {
        release: () => {
          events.push('release');
          return result.data.release();
        },
      };
      return { success: true, data: handle };
    },
  };
}

function hostCallSpy(transport: Transport, events: string[]): Transport {
  return {
    join: transport.join,
    host: (code, options) => {
      events.push('host');
      return transport.host(code, options);
    },
  };
}

const lockIsFree = async (browser: Browser, code: RoomCode = CODE): Promise<boolean> => {
  const attempt = await browser.lock.acquire(code);
  if (attempt.success) attempt.data.release();
  return attempt.success;
};

describe('host room recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('saving the room', () => {
    it('saves the empty room once it is open, with a broker token', async () => {
      const browser = newBrowser();
      const host = await openNewHost(createFakeNetwork(), browser);

      expect(host.getState().status).toBe('open');
      expect(host.getState().persistence).toBe('saved');
      expect(saved(browser).state).toEqual(host.getState().room);
      expect(saved(browser).brokerToken).toHaveLength(43);
      expect(createHostTabMarker(browser.session).get()).toBe(CODE);
    });

    it('takes the lock before it asks the broker for the code', async () => {
      const events: string[] = [];
      const network = createFakeNetwork();
      const browser = newBrowser({ lock: lockSpy(createMemoryRoomLock(), events) });
      const transport = hostCallSpy(network.createTransport({ peerId: 'host' }), events);
      createHostStore({ ...hostDeps(network, browser, 'host', transport), code: CODE });
      await settle(0);

      expect(events).toEqual(['lock', 'host']);
    });

    it('saves after a join, an arm, a decided buzz, a judgment, an away and a removal', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      const ann = await seat(network, 'Ann', createMemoryStore());
      expect(saved(browser).state.players.map((player) => player.name)).toEqual(['Ann']);
      expect(saved(browser).seatSecrets.size).toBe(1);

      host.getState().arm();
      expect(saved(browser).state.phase).toBe('armed');

      await settle(50);
      ann.store.getState().buzz();
      await settle(1_000);
      expect(saved(browser).state.phase).toBe('locked');

      host.getState().judge(host.getState().room.opening, 'correct');
      expect(saved(browser).state.players[0]?.score).toBe(1);

      ann.store.getState().close();
      await settle(100);
      expect(presenceOf(host, 'Ann')).toBe('away');
      expect(saved(browser).state.players[0]?.presence).toBe('away');

      host.getState().removePlayer(players(host)[0]?.id as PlayerId);
      expect(saved(browser).state.players).toEqual([]);
      expect(saved(browser).seatSecrets.size).toBe(0);
      host.getState().close();
    });

    it('saves a change before any player is sent it', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const inner = network.createTransport({ peerId: 'host' });
      const sentScores: { readonly sent: number; readonly saved: number }[] = [];
      const transport: Transport = {
        join: inner.join,
        host: async (code, options) => {
          const hosted = await inner.host(code, options);
          if (!hosted.success) return hosted;
          return {
            success: true,
            data: {
              ...hosted.data,
              send: (peer, message) => {
                if (message.type === 'snapshot') {
                  const onDisk = browser.rooms.load(CODE);
                  sentScores.push({
                    sent: message.state.players[0]?.score ?? -1,
                    saved: onDisk.success ? (onDisk.data.state.players[0]?.score ?? -1) : -2,
                  });
                }
                hosted.data.send(peer, message);
              },
            },
          };
        },
      };
      const host = createHostStore({
        ...hostDeps(network, browser, 'host', transport),
        code: CODE,
      });
      await settle(0);
      const client = await rawClient(network, 'raw');
      client.transport.send({ type: 'join', name: 'Raw' });
      await settle(100);
      host.getState().arm();
      await settle(50);
      client.transport.send({ type: 'buzz', clientAt: Date.now(), opening: 1 });
      await settle(1_000);
      host.getState().judge(1, 'correct');
      await settle(100);

      expect(sentScores.some((entry) => entry.sent === 1)).toBe(true);
      for (const entry of sentScores) expect(entry.saved).toBe(entry.sent);
      host.getState().close();
    });

    it('never puts the broker token or a seat secret into a message', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      const ann = await rawClient(network, 'ann-raw');
      const bob = await rawClient(network, 'bob-raw');
      ann.transport.send({ type: 'join', name: 'Ann' });
      bob.transport.send({ type: 'join', name: 'Bob' });
      await settle(100);
      host.getState().arm();
      await settle(100);

      const token = saved(browser).brokerToken;
      const annSecret = [...saved(browser).seatSecrets.values()][0] as string;
      const bobTraffic = JSON.stringify(bob.received);
      expect(JSON.stringify([ann.received, bob.received])).not.toContain(token);
      expect(bobTraffic).not.toContain(annSecret);
      expect(JSON.stringify(host.getState())).not.toContain(token);
      host.getState().close();
    });

    it('keeps the game going and says so when the browser cannot save', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      const ann = await seat(network, 'Ann', createMemoryStore());
      browser.local.setBroken(true);

      await score(host, ann);

      expect(scoreOf(host, 'Ann')).toBe(1);
      expect(host.getState().persistence).toBe('failing');

      browser.local.setBroken(false);
      host.getState().arm();
      expect(host.getState().persistence).toBe('saved');
      host.getState().close();
    });

    it('does not save, and says so, when the browser has no locks', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser({ lock: createMemoryRoomLock({ available: false }) });
      const host = await openNewHost(network, browser);

      expect(host.getState().status).toBe('open');
      expect(host.getState().persistence).toBe('off');
      expect(browser.local.raw.has(HOST_ROOM_KEY)).toBe(false);
      host.getState().close();
    });

    it('behaves as before when no recovery ports are given', async () => {
      const network = createFakeNetwork();
      const host = createHostStore({
        transport: network.createTransport({ peerId: 'host' }),
        clock: () => Date.now(),
        code: CODE,
      });
      await settle(0);

      expect(host.getState().status).toBe('open');
      expect(host.getState().persistence).toBe('off');
      host.getState().close();
    });
  });

  describe('resuming after a crash', () => {
    it('brings players back to their seats with their scores', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      const playerBrowser = createMemoryStore();
      const ann = await seat(network, 'Ann', playerBrowser);
      const bob = await seat(network, 'Bob', playerBrowser);
      await score(host, ann);
      await score(host, ann);
      await score(host, bob);

      await crashHost(network, host);
      const resumed = expectOk(await resume(network, browser));
      expect(presenceOf(resumed, 'Ann')).toBe('away');
      expect(resumed.getState().status).toBe('open');

      await settle(60_000);

      expect(presenceOf(resumed, 'Ann')).toBe('connected');
      expect(presenceOf(resumed, 'Bob')).toBe('connected');
      expect(scoreOf(resumed, 'Ann')).toBe(2);
      expect(scoreOf(resumed, 'Bob')).toBe(1);
      expect(ann.store.getState().status).toBe('connected');
      expect(ann.store.getState().playerId).toBe('player-1');
      expect(ann.store.getState().room?.players.find((p) => p.name === 'Ann')?.score).toBe(2);
      expect(bob.store.getState().status).toBe('connected');

      await score(resumed, bob);
      expect(scoreOf(resumed, 'Bob')).toBe(2);
      resumed.getState().close();
      ann.store.getState().close();
      bob.store.getState().close();
    });

    it('resumes with the settings it was opened with, not the defaults', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const wrongEndsQuestion: RoomSettings = { rebuzzRule: 'wrongEndsQuestion' };
      const host = createHostStore({
        ...hostDeps(network, browser),
        code: CODE,
        settings: wrongEndsQuestion,
      });
      await settle(0);

      await crashHost(network, host);
      const resumed = expectOk(await resume(network, browser));
      expect(resumed.getState().room.settings).toEqual(wrongEndsQuestion);
      expect(saved(browser).state.settings).toEqual(wrongEndsQuestion);
      resumed.getState().close();
    });

    it('closes an open buzzer, keeps the lockouts, and reopens the same question on arm', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      const playerBrowser = createMemoryStore();
      const ann = await seat(network, 'Ann', playerBrowser);
      const bob = await seat(network, 'Bob', playerBrowser);
      host.getState().arm();
      await settle(50);
      ann.store.getState().buzz();
      await settle(1_000);
      host.getState().judge(1, 'incorrect');
      await settle(50);
      expect(host.getState().room.phase).toBe('armed');
      expect(host.getState().room.opening).toBe(2);

      await crashHost(network, host);
      const resumed = expectOk(await resume(network, browser));
      await settle(60_000);

      const room = resumed.getState().room;
      expect(room.phase).toBe('idle');
      expect(room.phase === 'idle' && room.interrupted).toBe(true);
      expect(room.barred.map((bar) => bar.playerId)).toEqual(['player-1']);
      expect(bob.store.getState().room?.phase).toBe('idle');

      resumed.getState().arm();
      await settle(50);
      const reopened = resumed.getState().room;
      expect(reopened.phase).toBe('armed');
      expect(reopened.opening).toBe(3);
      expect(reopened.barred.map((bar) => bar.playerId)).toEqual(['player-1']);

      ann.store.getState().buzz();
      await settle(1_000);
      expect(resumed.getState().room.phase).toBe('armed');
      const open = resumed.getState().room;
      expect(open.phase === 'armed' && open.candidates).toEqual([]);
      resumed.getState().close();
      ann.store.getState().close();
      bob.store.getState().close();
    });

    it('keeps a decided winner', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      const ann = await seat(network, 'Ann', createMemoryStore());
      host.getState().arm();
      await settle(50);
      ann.store.getState().buzz();
      await settle(1_000);
      expect(host.getState().room.phase).toBe('locked');

      await crashHost(network, host);
      const resumed = expectOk(await resume(network, browser));
      await settle(60_000);

      const room = resumed.getState().room;
      expect(room.phase).toBe('locked');
      expect(room.phase === 'locked' && room.winnerId).toBe('player-1');
      expect(ann.store.getState().room?.phase).toBe('locked');

      resumed.getState().judge(room.opening, 'correct');
      expect(scoreOf(resumed, 'Ann')).toBe(1);
      resumed.getState().close();
      ann.store.getState().close();
    });

    it('keeps saving after it is resumed', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      await seat(network, 'Ann', createMemoryStore());
      await crashHost(network, host);
      const resumed = expectOk(await resume(network, browser));
      await settle(60_000);

      resumed.getState().arm();

      expect(saved(browser).state.phase).toBe('armed');
      expect(resumed.getState().persistence).toBe('saved');
      resumed.getState().close();
    });

    it('takes the lock before it reclaims the code, and holds it while it hosts', async () => {
      const events: string[] = [];
      const network = createFakeNetwork();
      const first = newBrowser();
      const host = await openNewHost(network, first);
      await crashHost(network, host);
      const browser: Browser = {
        ...first,
        lock: lockSpy(first.lock, events),
        recovery: { ...first.recovery, lock: lockSpy(first.lock, events) },
      };
      const transport = hostCallSpy(network.createTransport({ peerId: 'host-2' }), events);

      const resumed = expectOk(
        await resumeHostRoom(hostDeps(network, browser, 'host-2', transport)),
      );
      await settle(0);

      expect(events).toEqual(['lock', 'host']);
      expect(await lockIsFree(first)).toBe(false);
      resumed.getState().close();
    });

    it('does not host while the room is open in another tab', async () => {
      const events: string[] = [];
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      const transport = hostCallSpy(network.createTransport({ peerId: 'host-2' }), events);

      const result = await resumeHostRoom(hostDeps(network, browser, 'host-2', transport));

      expect(expectErr(result)).toBe('openElsewhere');
      expect(events).toEqual([]);
      expect(host.getState().status).toBe('open');
      expect(saved(browser).state.code).toBe(CODE);
      host.getState().close();
    });

    it('cannot resume when the browser has no locks', async () => {
      const events: string[] = [];
      const network = createFakeNetwork();
      const first = newBrowser();
      const host = await openNewHost(network, first);
      await crashHost(network, host);
      const browser: Browser = {
        ...first,
        recovery: { ...first.recovery, lock: createMemoryRoomLock({ available: false }) },
      };
      const transport = hostCallSpy(network.createTransport({ peerId: 'host-2' }), events);

      const result = await resumeHostRoom(hostDeps(network, browser, 'host-2', transport));

      expect(expectErr(result)).toBe('locksUnavailable');
      expect(events).toEqual([]);
      expect(first.rooms.load(CODE).success).toBe(true);
    });

    it('reads the save again once it holds the lock', async () => {
      const network = createFakeNetwork();
      const first = newBrowser();
      const host = await openNewHost(network, first);
      await crashHost(network, host);
      const lock: RoomLock = {
        isHeld: first.lock.isHeld,
        acquire: (code) => {
          first.rooms.remove(CODE);
          return first.lock.acquire(code);
        },
      };
      const browser: Browser = { ...first, recovery: { ...first.recovery, lock } };

      const result = await resumeHostRoom(hostDeps(network, browser, 'host-2'));

      expect(expectErr(result)).toBe('none');
      expect(await lockIsFree(first)).toBe(true);
    });

    it('reports a missing save as none', async () => {
      const result = await resumeHostRoom(hostDeps(createFakeNetwork(), newBrowser()));
      expect(expectErr(result)).toBe('none');
    });

    it('reports a corrupt save and discards it', async () => {
      const browser = newBrowser();
      browser.local.raw.set(HOST_ROOM_KEY, '{not json');
      const result = await resumeHostRoom(hostDeps(createFakeNetwork(), browser));

      expect(expectErr(result)).toBe('corrupt');
      expect(browser.local.raw.has(HOST_ROOM_KEY)).toBe(false);
      expect(await lockIsFree(browser)).toBe(true);
    });

    it('reports an expired save and discards it', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      await crashHost(network, host);
      browser.clockNow.offset = SAVE_MAX_AGE_MS + 60_000;

      const result = await resume(network, browser);

      expect(expectErr(result)).toBe('expired');
      expect(hasSave(browser)).toBe(false);
    });

    it('reports a clock that moved back and keeps the save', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      browser.clockNow.offset = 3 * 60 * 60 * 1000;
      const host = await openNewHost(network, browser);
      await crashHost(network, host);
      browser.clockNow.offset = 0;

      const result = await resume(network, browser);

      expect(expectErr(result)).toBe('clockSkew');
      expect(browser.local.raw.has(HOST_ROOM_KEY)).toBe(true);
      expect(await lockIsFree(browser)).toBe(true);
    });

    it('reports broken storage and keeps nothing locked', async () => {
      const browser = newBrowser();
      browser.local.setBroken(true);
      const result = await resumeHostRoom(hostDeps(createFakeNetwork(), browser));

      expect(expectErr(result)).toBe('storageUnavailable');
      expect(await lockIsFree(browser)).toBe(true);
    });

    it('refuses a save the rules cannot produce, and discards it', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const base = createRoom(CODE);
      const impossible: RoomState = {
        ...base,
        players: [{ id: 'p1' as PlayerId, name: 'Ann', score: 0, presence: 'away' }],
        started: true,
        opening: 1,
        barred: [{ playerId: 'p1' as PlayerId, reason: 'incorrect' }],
        phase: 'locked',
        winnerId: 'p1' as PlayerId,
      };
      expectOk(
        browser.rooms.save({
          state: impossible,
          seatSecrets: new Map([['p1' as PlayerId, SECRET]]),
          brokerToken: TOKEN,
        }),
      );

      const result = await resume(network, browser);

      expect(expectErr(result)).toBe('invalidRoom');
      expect(hasSave(browser)).toBe(false);
      expect(await lockIsFree(browser)).toBe(true);
    });

    it('fails, keeps the save and frees the lock when the code cannot be reclaimed', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      expectOk(
        browser.rooms.save({
          state: createRoom(CODE),
          seatSecrets: new Map(),
          brokerToken: TOKEN,
        }),
      );
      expectOk(await network.createTransport({ peerId: 'squatter' }).host(CODE));

      const store = expectOk(await resume(network, browser));

      expect(store.getState().status).toBe('failed');
      expect(store.getState().error).toBe('codeTaken');
      expect(browser.rooms.load(CODE).success).toBe(true);
      expect(await lockIsFree(browser)).toBe(true);
    });

    it('does not let a second tab resume the room a first tab has resumed', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      await crashHost(network, host);
      const resumed = expectOk(await resume(network, browser));

      const second = await resumeHostRoom(hostDeps(network, browser, 'host-3'));

      expect(expectErr(second)).toBe('openElsewhere');
      expect(resumed.getState().status).toBe('open');
      resumed.getState().close();
    });
  });

  describe('closing the room versus losing the tab', () => {
    it('tells players, deletes the save, clears the marker and frees the lock when closed on purpose', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      const ann = await seat(network, 'Ann', createMemoryStore());

      host.getState().closeRoom();
      await settle(2_000);

      expect(ann.store.getState().status).toBe('roomClosed');
      expect(ann.store.getState().reason).toBe('hostClosed');
      expect(hasSave(browser)).toBe(false);
      expect(createHostTabMarker(browser.session).get()).toBeNull();
      expect(await lockIsFree(browser)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('keeps the save and the marker, and frees the lock, when the page goes away', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      const ann = await seat(network, 'Ann', createMemoryStore());

      host.getState().close();
      await settle(1_000);

      expect(ann.store.getState().status).not.toBe('roomClosed');
      expect(hasSave(browser)).toBe(true);
      expect(createHostTabMarker(browser.session).get()).toBe(CODE);
      expect(await lockIsFree(browser)).toBe(true);
      ann.store.getState().close();
    });

    it('releases every timer when the host closes', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      const client = await rawClient(network, 'raw');
      client.transport.send({ type: 'join', name: 'Raw' });
      await settle(100);
      host.getState().arm();

      host.getState().close();
      client.transport.close();
      await settle(2_000);

      expect(vi.getTimerCount()).toBe(0);
    });

    it('frees the lock if the host is closed while it is still waiting for it', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = createHostStore({ ...hostDeps(network, browser), code: CODE });
      host.getState().close();
      await settle(0);

      expect(await lockIsFree(browser)).toBe(true);
      expect(hasSave(browser)).toBe(false);
    });

    it('deletes a resumed room that never finished opening when it is closed on purpose', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      await crashHost(network, host);
      const resumed = expectOk(await resumeHostRoom(hostDeps(network, browser, 'host-2')));

      resumed.getState().closeRoom();
      await settle(0);

      expect(hasSave(browser)).toBe(false);
      expect(await lockIsFree(browser)).toBe(true);
    });
  });

  describe('starting a new room while a save exists', () => {
    it('saves the new room beside the old one, and only after it is hosted', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const old = await openNewHost(network, browser, 'old', OTHER_CODE);
      await crashHost(network, old, 'old');
      expect(saved(browser, OTHER_CODE).state.code).toBe(OTHER_CODE);

      const events: string[] = [];
      const transport = network.createTransport({ peerId: 'host' });
      const slow: Transport = {
        join: transport.join,
        host: async (code, options) => {
          events.push(`hosting:${hasSave(browser, OTHER_CODE)}:${hasSave(browser, CODE)}`);
          return transport.host(code, options);
        },
      };
      const host = createHostStore({ ...hostDeps(network, browser, 'host', slow), code: CODE });
      await settle(0);

      expect(events).toEqual(['hosting:true:false']);
      expect(host.getState().status).toBe('open');
      expect(saved(browser).state.code).toBe(CODE);
      expect(saved(browser, OTHER_CODE).state.code).toBe(OTHER_CODE);
      host.getState().close();
    });

    it('keeps the old save when the new room cannot be hosted', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const old = await openNewHost(network, browser, 'old', OTHER_CODE);
      await crashHost(network, old, 'old');
      expectOk(await network.createTransport({ peerId: 'squatter' }).host(CODE));

      const host = await openNewHost(network, browser, 'host', CODE);

      expect(host.getState().status).toBe('failed');
      expect(host.getState().error).toBe('codeTaken');
      expect(saved(browser, OTHER_CODE).state.code).toBe(OTHER_CODE);
      expect(await lockIsFree(browser, CODE)).toBe(true);
    });

    it('does not delete the old save when a new room that never saved is closed on purpose', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const old = await openNewHost(network, browser, 'old', OTHER_CODE);
      await crashHost(network, old, 'old');
      const host = createHostStore({ ...hostDeps(network, browser, 'host'), code: CODE });

      host.getState().closeRoom();
      await settle(0);

      expect(saved(browser, OTHER_CODE).state.code).toBe(OTHER_CODE);
    });

    it('fails with codeTaken when another tab already holds the lock for the code', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const other = await openNewHost(network, browser, 'other', CODE);

      const host = await openNewHost(network, browser, 'host', CODE);

      expect(host.getState().status).toBe('failed');
      expect(host.getState().error).toBe('codeTaken');
      expect(other.getState().status).toBe('open');
      other.getState().close();
    });
  });

  describe('what a screen can offer', () => {
    it('offers a new room when nothing is saved', async () => {
      const plan = await planHostStart(newBrowser().recovery);
      expect(plan).toEqual({ kind: 'newRoom' });
    });

    it('offers to resume the saved room and asks first in a new tab', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      await seat(network, 'Ann', createMemoryStore());
      await crashHost(network, host);
      createHostTabMarker(browser.session).clear();

      expect(await planHostStart(browser.recovery)).toEqual({
        kind: 'resume',
        code: CODE,
        playerCount: 1,
        automatic: false,
      });
    });

    it('resumes a plain refresh without asking', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      await crashHost(network, host);

      const plan = await planHostStart(browser.recovery);

      expect(plan).toEqual({ kind: 'resume', code: CODE, playerCount: 0, automatic: true });
    });

    it('says the room is open elsewhere and offers no takeover', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);

      expect(await planHostStart(browser.recovery)).toEqual({ kind: 'openElsewhere', code: CODE });
      host.getState().close();
    });

    it('says why a saved room cannot be resumed', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      await crashHost(network, host);

      const noLocks = { ...browser.recovery, lock: createMemoryRoomLock({ available: false }) };
      expect(await planHostStart(noLocks)).toEqual({
        kind: 'cannotResume',
        reason: 'locksUnavailable',
      });

      browser.local.setBroken(true);
      expect(await planHostStart(browser.recovery)).toEqual({
        kind: 'cannotResume',
        reason: 'storageUnavailable',
      });
      browser.local.setBroken(false);

      browser.local.raw.set(HOST_ROOM_KEY, 'garbage');
      expect(await planHostStart(browser.recovery)).toEqual({
        kind: 'cannotResume',
        reason: 'corrupt',
      });
      expect(await planHostStart(browser.recovery)).toEqual({ kind: 'newRoom' });
    });
  });

  describe('two tabs, two rooms', () => {
    const THIRD = 'EFGH' as RoomCode;
    const FOURTH = 'JKLM' as RoomCode;

    it('closing one tab’s room leaves the other tab’s save, and its refresh resumes it', async () => {
      const network = createFakeNetwork();
      const tabA = newBrowser();
      const tabB = otherTab(tabA);
      const hostA = await openNewHost(network, tabA, 'host-a', CODE);
      await seat(network, 'Ann', createMemoryStore());
      const hostB = await openNewHost(network, tabB, 'host-b', OTHER_CODE);
      expect(hasSave(tabA, CODE)).toBe(true);
      expect(hasSave(tabA, OTHER_CODE)).toBe(true);

      hostB.getState().closeRoom();
      await settle(2_000);

      expect(hasSave(tabA, OTHER_CODE)).toBe(false);
      expect(hasSave(tabA, CODE)).toBe(true);
      await crashHost(network, hostA, 'host-a');
      expect(await planHostStart(tabA.recovery)).toEqual({
        kind: 'resume',
        code: CODE,
        playerCount: 1,
        automatic: true,
      });
      const resumed = expectOk(await resumeHostRoom(hostDeps(network, tabA, 'host-a2')));
      expect(resumed.getState().room.code).toBe(CODE);
      resumed.getState().close();
    });

    it('starting a new room in a second tab leaves the first tab’s save, which keeps saving', async () => {
      const network = createFakeNetwork();
      const tabA = newBrowser();
      const tabB = otherTab(tabA);
      const hostA = await openNewHost(network, tabA, 'host-a', CODE);
      const hostB = await openNewHost(network, tabB, 'host-b', OTHER_CODE);

      hostA.getState().arm();
      hostB.getState().arm();

      expect(saved(tabA, CODE).state.code).toBe(CODE);
      expect(saved(tabA, OTHER_CODE).state.code).toBe(OTHER_CODE);
      expect(hostA.getState().persistence).toBe('saved');
      expect(hostB.getState().persistence).toBe('saved');
      hostA.getState().close();
      hostB.getState().close();
    });

    it('lets the fourth room evict the oldest save', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const hosts: HostStore[] = [];
      for (const [index, code] of [CODE, OTHER_CODE, THIRD, FOURTH].entries()) {
        hosts.push(await openNewHost(network, otherTab(browser), `host-${index}`, code));
      }

      expect(hasSave(browser, CODE)).toBe(false);
      for (const code of [OTHER_CODE, THIRD, FOURTH]) expect(hasSave(browser, code)).toBe(true);
      for (const host of hosts) host.getState().close();
    });

    it('does not lose the other rooms when one entry is corrupt', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const hostA = await openNewHost(network, browser, 'host-a', CODE);
      await crashHost(network, hostA, 'host-a');
      const stored = JSON.parse(String(browser.local.raw.get(HOST_ROOM_KEY))) as {
        entries: unknown[];
      };
      stored.entries.unshift({ savedAt: Date.now(), state: 'junk' });
      browser.local.raw.set(HOST_ROOM_KEY, JSON.stringify(stored));

      expect(await planHostStart(otherTab(browser).recovery)).toMatchObject({
        kind: 'resume',
        code: CODE,
      });
      expect(hasSave(browser, CODE)).toBe(true);
    });

    it('offers a new tab the newest room that is not open elsewhere', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const closed = await openNewHost(network, otherTab(browser), 'host-a', CODE);
      await crashHost(network, closed, 'host-a');
      const live = await openNewHost(network, otherTab(browser), 'host-b', OTHER_CODE);

      const newTab = otherTab(browser);
      expect(await planHostStart(newTab.recovery)).toMatchObject({
        kind: 'resume',
        code: CODE,
        automatic: false,
      });
      const resumed = expectOk(await resumeHostRoom(hostDeps(network, newTab, 'host-c')));
      expect(resumed.getState().room.code).toBe(CODE);

      expect(await planHostStart(otherTab(browser).recovery)).toEqual({
        kind: 'openElsewhere',
        code: OTHER_CODE,
      });
      resumed.getState().close();
      live.getState().close();
    });

    it('resumes the refreshed tab’s own room, not a newer one', async () => {
      const network = createFakeNetwork();
      const tabA = newBrowser();
      const hostA = await openNewHost(network, tabA, 'host-a', CODE);
      const hostB = await openNewHost(network, otherTab(tabA), 'host-b', OTHER_CODE);
      await crashHost(network, hostA, 'host-a');
      await crashHost(network, hostB, 'host-b');

      expect(await planHostStart(tabA.recovery)).toMatchObject({
        kind: 'resume',
        code: CODE,
        automatic: true,
      });
      const resumed = expectOk(await resumeHostRoom(hostDeps(network, tabA, 'host-a2')));
      expect(resumed.getState().room.code).toBe(CODE);
      resumed.getState().close();
    });
  });

  describe('lock and close edge cases', () => {
    it('frees the lock when the store is closed while the broker is still being asked', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const inner = network.createTransport({ peerId: 'host' });
      let answer: (() => void) | undefined;
      const pending: Transport = {
        join: inner.join,
        host: (code, options) =>
          new Promise((resolve) => {
            answer = () => {
              resolve(inner.host(code, options));
            };
          }),
      };
      const host = createHostStore({ ...hostDeps(network, browser, 'host', pending), code: CODE });
      await settle(0);
      expect(await lockIsFree(browser)).toBe(false);

      host.getState().close();
      answer?.();
      await settle(0);

      expect(await lockIsFree(browser)).toBe(true);
      expect(await network.createTransport({ peerId: 'late' }).join(CODE)).toEqual({
        success: false,
        error: 'roomNotFound',
      });
    });

    it('is refused by the lock alone when the transport would allow the room', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const holder = expectOk(await browser.lock.acquire(CODE));
      const events: string[] = [];
      const transport = hostCallSpy(network.createTransport({ peerId: 'host' }), events);

      const host = createHostStore({
        ...hostDeps(network, browser, 'host', transport),
        code: CODE,
      });
      await settle(0);

      expect(host.getState().status).toBe('failed');
      expect(host.getState().error).toBe('codeTaken');
      expect(events).toEqual([]);
      holder.release();
    });

    it('saves a joining player and its seat secret before the secret is sent', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const inner = network.createTransport({ peerId: 'host' });
      const checks: boolean[] = [];
      const transport: Transport = {
        join: inner.join,
        host: async (code, options) => {
          const hosted = await inner.host(code, options);
          if (!hosted.success) return hosted;
          return {
            success: true,
            data: {
              ...hosted.data,
              send: (peer, message) => {
                if (message.type === 'seatGranted') {
                  const onDisk = browser.rooms.load(CODE);
                  checks.push(
                    onDisk.success &&
                      onDisk.data.state.players.length === 1 &&
                      [...onDisk.data.seatSecrets.values()][0] === message.seatSecret,
                  );
                }
                hosted.data.send(peer, message);
              },
            },
          };
        },
      };
      const host = createHostStore({
        ...hostDeps(network, browser, 'host', transport),
        code: CODE,
      });
      await settle(0);

      const client = await rawClient(network, 'raw');
      client.transport.send({ type: 'join', name: 'Raw' });
      await settle(100);

      expect(checks).toEqual([true]);
      host.getState().close();
    });

    it('does not keep a player in the save when the join drops while it is answered', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      const client = await rawClient(network, 'raw');
      client.transport.send({ type: 'join', name: 'Raw' });
      await settle(100);

      expect(saved(browser).state.players).toHaveLength(1);
      expect(saved(browser).seatSecrets.size).toBe(1);
      host.getState().close();
    });

    it('shows that the room could not be deleted when closed on purpose', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);
      expect(host.getState().persistence).toBe('saved');
      browser.local.setBroken(true);

      host.getState().closeRoom();
      await settle(0);

      expect(host.getState().status).toBe('closed');
      expect(host.getState().persistence).toBe('failing');
    });

    it('stays saved when the room is deleted cleanly', async () => {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const host = await openNewHost(network, browser);

      host.getState().closeRoom();
      await settle(0);

      expect(host.getState().persistence).toBe('saved');
    });
  });
});

describe('closing a host room', () => {
  const deferred = () => createMemoryRoomLock({ deferRelease: (done) => queueMicrotask(done) });

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('settles close() only once the room lock is free', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser({ lock: deferred() });
    const host = await openNewHost(network, browser);

    const closing = host.getState().close();

    expect(await browser.lock.isHeld(CODE)).toEqual({ success: true, data: true });
    await closing;
    expect(await browser.lock.isHeld(CODE)).toEqual({ success: true, data: false });
  });

  it('settles close() after the lock a still-opening room took is free', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser({ lock: deferred() });
    const host = createHostStore({ ...hostDeps(network, browser), code: CODE });

    await host.getState().close();

    expect(await browser.lock.isHeld(CODE)).toEqual({ success: true, data: false });
    await settle(0);
    expect(await browser.lock.isHeld(CODE)).toEqual({ success: true, data: false });
  });

  it('returns the same settled promise when closed twice', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser({ lock: deferred() });
    const host = await openNewHost(network, browser);

    const first = host.getState().close();
    const second = host.getState().close();
    await second;

    expect(await browser.lock.isHeld(CODE)).toEqual({ success: true, data: false });
    await first;
  });
});
