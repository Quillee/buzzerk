import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostMessage, PlayerMessage } from '../domain/protocol';
import { err, ok, type Result } from '../domain/result';
import type { PlayerTransport, Transport } from '../domain/transport';
import {
  DEFAULT_ROOM_SETTINGS,
  type PlayerId,
  type RoomCode,
  type RoomState,
} from '../domain/types';
import { createFakeCrypto, createFakeRandom, createMemoryStore } from '../recovery/fakePorts';
import type { MemoryStore } from '../recovery/fakePorts';
import type { ProofCrypto } from '../recovery/ports';
import { createPlayerSeats, SAVE_MAX_AGE_MS, type PlayerSeats } from '../recovery/savedSessions';
import { createFakeNetwork, type FakeNetwork } from '../transport/fakeTransport';
import { createHostStore, HEARTBEAT_LIMIT_MS, type HostStore } from './hostStore';
import {
  createPlayerStore,
  JOIN_REPLY_TIMEOUT_MS,
  RECONNECT_GRACE_MS,
  type PlayerStore,
} from './playerStore';

const CODE = 'ABCD' as RoomCode;
const crypto = createFakeCrypto();
const OTHER_SECRET = 'Z'.repeat(43);

const settle = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function expectOk<T, E>(result: Result<T, E>): T {
  if (!result.success) throw new Error(`expected ok, got ${String(result.error)}`);
  return result.data;
}

function counterIds(): () => PlayerId {
  let count = 0;
  return () => {
    count += 1;
    return `player-${count}` as PlayerId;
  };
}

async function openHost(network: FakeNetwork): Promise<HostStore> {
  const host = createHostStore({
    transport: network.createTransport({ peerId: 'host' }),
    clock: () => Date.now(),
    code: CODE,
    createPlayerId: counterIds(),
    random: createFakeRandom(),
    crypto,
  });
  await settle(0);
  return host;
}

type Stats = {
  joins: number;
  open: number;
  maxOpen: number;
  inFlight: number;
  maxInFlight: number;
  readonly sent: PlayerMessage[];
};

type Tab = {
  readonly store: PlayerStore;
  readonly seats: PlayerSeats;
  readonly stats: Stats;
};

type Browser = { readonly local: MemoryStore };
const newBrowser = (): Browser => ({ local: createMemoryStore() });

type TabOptions = {
  readonly peerId: string;
  readonly session?: MemoryStore;
  readonly crypto?: ProofCrypto;
  readonly delayMs?: number;
  readonly jitter?: () => number;
  readonly holdJoin?: Promise<void>;
  readonly spoilProofs?: number;
};

type Hooks = {
  readonly holdJoin?: Promise<void> | undefined;
  readonly spoilProofs?: number | undefined;
};

function trace(transport: Transport, stats: Stats, hooks: Hooks = {}): Transport {
  let spoilLeft = hooks.spoilProofs ?? 0;
  return {
    host: transport.host,
    join: async (code) => {
      stats.joins += 1;
      await hooks.holdJoin;
      stats.inFlight += 1;
      stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
      const result = await transport.join(code);
      stats.inFlight -= 1;
      if (!result.success) return result;
      stats.open += 1;
      stats.maxOpen = Math.max(stats.maxOpen, stats.open);
      let ended = false;
      const connection: PlayerTransport = {
        ...result.data,
        send: (message) => {
          stats.sent.push(message);
          if (message.type === 'rejoinProof' && spoilLeft > 0) {
            spoilLeft -= 1;
            result.data.send({ type: 'rejoinProof', proof: OTHER_SECRET });
            return;
          }
          result.data.send(message);
        },
        close: () => {
          if (!ended) {
            ended = true;
            stats.open -= 1;
          }
          result.data.close();
        },
      };
      return ok(connection);
    },
  };
}

function openTab(network: FakeNetwork, browser: Browser, options: TabOptions): Tab {
  const stats: Stats = {
    joins: 0,
    open: 0,
    maxOpen: 0,
    inFlight: 0,
    maxInFlight: 0,
    sent: [],
  };
  const seats = createPlayerSeats({
    local: browser.local,
    session: options.session ?? createMemoryStore(),
    clock: () => Date.now(),
  });
  const delayMs = options.delayMs ?? 0;
  const transport = trace(network.createTransport({ peerId: options.peerId, delayMs }), stats, {
    holdJoin: options.holdJoin,
    spoilProofs: options.spoilProofs,
  });
  const store = createPlayerStore({
    transport,
    clock: () => Date.now(),
    seats,
    crypto: options.crypto ?? crypto,
    jitter: options.jitter ?? (() => 0.5),
  });
  return { store, seats, stats };
}

async function seat(
  network: FakeNetwork,
  browser: Browser,
  name: string,
  peerId = name.toLowerCase(),
): Promise<Tab> {
  const session = createMemoryStore();
  const tab = openTab(network, browser, { peerId, session });
  await tab.store.getState().join(CODE, name);
  await settle(3_000);
  return tab;
}

const status = (tab: Tab) => tab.store.getState().status;
const scoreOf = (host: HostStore, name: string) =>
  host.getState().room.players.find((player) => player.name === name)?.score;
const presenceOf = (host: HostStore, name: string) =>
  host.getState().room.players.find((player) => player.name === name)?.presence;

async function scoreAPoint(host: HostStore, tab: Tab): Promise<void> {
  host.getState().arm();
  await settle(50);
  tab.store.getState().buzz();
  await settle(1_000);
  const { room } = host.getState();
  host.getState().judge(room.opening, 'correct');
  await settle(50);
}

describe('player reconnect', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('saving the seat', () => {
    it('saves the seat once the host grants it, and keeps the secret out of the state', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');

      const saved = expectOk(ann.seats.loadMine());
      expect(saved).toMatchObject({ code: CODE, name: 'Ann', playerId: 'player-1' });
      expect(JSON.stringify(ann.store.getState())).not.toContain(saved.seatSecret);
      expect(JSON.stringify(ann.stats.sent)).not.toContain(saved.seatSecret);
    });

    it('plays on when the browser cannot save', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      browser.local.setBroken(true);
      const ann = await seat(network, browser, 'Ann');

      expect(status(ann)).toBe('connected');
      expect(presenceOf(host, 'Ann')).toBe('connected');
    });
  });

  describe('refreshing the page', () => {
    it('returns to the seat with the score after a refresh mid-round', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      await seat(network, browser, 'Bob');
      await scoreAPoint(host, ann);
      expect(scoreOf(host, 'Ann')).toBe(1);

      ann.store.getState().close();
      await settle(100);
      expect(presenceOf(host, 'Ann')).toBe('away');

      const reborn = openTab(network, browser, { peerId: 'ann-2', session });
      expect(reborn.store.getState()).toMatchObject({ status: 'reconnecting', room: null });
      await settle(3_000);

      expect(reborn.store.getState()).toMatchObject({
        status: 'connected',
        reason: null,
        graceEndsAt: null,
        playerId: 'player-1',
      });
      expect(reborn.store.getState().room?.phase).toBe('idle');
      expect(
        reborn.store.getState().room?.players.find((player) => player.id === 'player-1'),
      ).toMatchObject({ score: 1, presence: 'connected' });
      expect(presenceOf(host, 'Ann')).toBe('connected');
    });

    it('returns to an open buzzer after a refresh while armed', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      host.getState().arm();
      await settle(50);
      ann.store.getState().close();
      await settle(100);

      const reborn = openTab(network, browser, { peerId: 'ann-2', session });
      await settle(3_000);
      reborn.store.getState().buzz();
      await settle(500);

      expect(reborn.store.getState().room).toMatchObject({ phase: 'locked', winnerId: 'player-1' });
      expect(host.getState().room).toMatchObject({ phase: 'locked', winnerId: 'player-1' });
    });

    it('answers the challenge with a proof and never sends the secret', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      const { seatSecret } = expectOk(ann.seats.loadMine());
      ann.store.getState().close();
      await settle(100);

      const reborn = openTab(network, browser, { peerId: 'ann-2', session });
      await settle(3_000);

      expect(status(reborn)).toBe('connected');
      const types = reborn.stats.sent.map((message) => message.type);
      expect(types).toContain('rejoin');
      expect(types).toContain('rejoinProof');
      expect(types).not.toContain('join');
      expect(JSON.stringify(reborn.stats.sent)).not.toContain(seatSecret);
      expect(JSON.stringify(reborn.store.getState())).not.toContain(seatSecret);
    });

    it('does not press for a seat whose buzzer is off while reconnecting', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      await settle(100);
      host.getState().arm();

      const reborn = openTab(network, browser, { peerId: 'ann-2', session });
      reborn.store.getState().buzz();
      expect(reborn.stats.sent.filter((message) => message.type === 'buzz')).toEqual([]);
      expect(reborn.store.getState().pressedOpening).toBeNull();
    });
  });

  describe('a dropped link', () => {
    it('shows reconnecting with no connection, then returns to the seat when the link is back', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');
      await scoreAPoint(host, ann);
      host.getState().endQuestion();
      host.getState().arm();
      await settle(50);

      network.dropLink('ann');
      network.goOffline();
      await settle(HEARTBEAT_LIMIT_MS + 2_000);

      expect(ann.store.getState()).toMatchObject({
        status: 'reconnecting',
        reason: 'noConnection',
        pressedOpening: null,
      });
      expect(ann.store.getState().room).not.toBeNull();
      const buzzesBefore = ann.stats.sent.filter((message) => message.type === 'buzz').length;
      ann.store.getState().buzz();
      expect(ann.stats.sent.filter((message) => message.type === 'buzz')).toHaveLength(
        buzzesBefore,
      );
      expect(presenceOf(host, 'Ann')).toBe('away');

      network.goOnline();
      network.restoreLink('ann');
      await settle(6_000);

      expect(ann.store.getState()).toMatchObject({ status: 'connected', reason: null });
      expect(presenceOf(host, 'Ann')).toBe('connected');
      expect(scoreOf(host, 'Ann')).toBe(1);
      expect(ann.stats.maxOpen).toBe(1);
    });

    it('retries at once when told the connection is back', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');
      network.dropLink('ann');
      network.goOffline();
      await settle(HEARTBEAT_LIMIT_MS + 2_000);
      network.goOnline();
      network.restoreLink('ann');
      const before = ann.stats.joins;

      ann.store.getState().retry();
      await settle(10);

      expect(ann.stats.joins).toBe(before + 1);
      expect(status(ann)).toBe('connected');
    });

    it('measures the clock afresh on the new connection', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');
      network.dropLink('ann');
      network.goOffline();
      await settle(HEARTBEAT_LIMIT_MS + 2_000);
      network.goOnline();
      network.restoreLink('ann');
      await settle(6_000);
      expect(status(ann)).toBe('connected');

      host.getState().arm();
      await settle(50);
      ann.store.getState().buzz();
      await settle(500);
      expect(host.getState().room).toMatchObject({ phase: 'locked', winnerId: 'player-1' });
      expect(ann.stats.sent.filter((message) => message.type === 'buzz')).toHaveLength(1);
    });
  });

  describe('an away host', () => {
    it('says the host is away with a countdown when the room is missing from the broker', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');

      const before = Date.now();
      host.getState().close();
      await settle(100);

      expect(ann.store.getState()).toMatchObject({ status: 'reconnecting', reason: 'hostAway' });
      const deadline = ann.store.getState().graceEndsAt ?? 0;
      expect(deadline).toBeGreaterThanOrEqual(before + RECONNECT_GRACE_MS);
      expect(deadline).toBeLessThanOrEqual(before + RECONNECT_GRACE_MS + 100);
    });

    it('returns to the seat when the host comes back within the grace period', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');
      await scoreAPoint(host, ann);

      network.dropLink('host');
      await settle(HEARTBEAT_LIMIT_MS + 2_000);
      expect(ann.store.getState()).toMatchObject({
        status: 'reconnecting',
        reason: 'hostUnreachable',
      });

      await settle(30_000);
      network.restoreLink('host');
      await settle(6_000);

      expect(ann.store.getState()).toMatchObject({
        status: 'connected',
        reason: null,
        graceEndsAt: null,
      });
      expect(scoreOf(host, 'Ann')).toBe(1);
      expect(presenceOf(host, 'Ann')).toBe('connected');
    });

    it('reports the room closed when the grace period ends, and stops retrying', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');
      host.getState().close();
      await settle(100);
      const startedAt = Date.now();

      await settle(RECONNECT_GRACE_MS - 1_000);
      expect(status(ann)).toBe('reconnecting');
      const deadline = ann.store.getState().graceEndsAt ?? 0;
      await settle(deadline - Date.now());

      expect(ann.store.getState()).toMatchObject({
        status: 'roomClosed',
        reason: 'hostDidNotReturn',
        graceEndsAt: null,
      });
      expect(Date.now() - startedAt).toBeLessThanOrEqual(RECONNECT_GRACE_MS);
      const joins = ann.stats.joins;
      await settle(60_000);
      expect(ann.stats.joins).toBe(joins);
      expect(ann.stats.open).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('reports the host did not return when the broker could not be reached, and retry recovers', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const ann = await seat(network, newBrowser(), 'Ann');
      network.dropLink('ann');
      network.goOffline();
      await settle(RECONNECT_GRACE_MS + HEARTBEAT_LIMIT_MS + 5_000);
      expect(ann.store.getState()).toMatchObject({
        status: 'roomClosed',
        reason: 'hostDidNotReturn',
      });

      network.goOnline();
      network.restoreLink('ann');
      ann.store.getState().retry();
      await settle(3_000);

      expect(ann.store.getState()).toMatchObject({ status: 'connected', reason: null });
    });

    it('still reports room not found for a first join to a code nobody hosts', async () => {
      const network = createFakeNetwork();
      const stranger = openTab(network, newBrowser(), { peerId: 'new-tab' });

      await stranger.store.getState().join(CODE, 'Ann');

      expect(stranger.store.getState()).toMatchObject({ status: 'failed', error: 'roomNotFound' });
    });

    it('lets a manual try again return to the seat when the host is back after the wait', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');
      await scoreAPoint(host, ann);

      network.dropLink('host');
      await settle(RECONNECT_GRACE_MS + HEARTBEAT_LIMIT_MS + 5_000);
      expect(ann.store.getState()).toMatchObject({
        status: 'roomClosed',
        reason: 'hostDidNotReturn',
      });

      network.restoreLink('host');
      ann.store.getState().retry();
      expect(status(ann)).toBe('reconnecting');
      await settle(3_000);

      expect(ann.store.getState()).toMatchObject({ status: 'connected', reason: null });
      expect(scoreOf(host, 'Ann')).toBe(1);
    });

    it('starts a new grace period on a manual try again that finds nobody', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await seat(network, newBrowser(), 'Ann');
      host.getState().close();
      await settle(RECONNECT_GRACE_MS + 5_000);
      expect(status(ann)).toBe('roomClosed');

      ann.store.getState().retry();
      await settle(10);

      expect(ann.store.getState()).toMatchObject({ status: 'reconnecting', reason: 'hostAway' });
      expect(ann.store.getState().graceEndsAt).toBeGreaterThan(
        Date.now() + RECONNECT_GRACE_MS - 1_000,
      );
    });

    it('starts a new grace period for a page that loads while the host is away', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      host.getState().close();
      await settle(RECONNECT_GRACE_MS);

      const reloaded = openTab(network, browser, { peerId: 'ann-2', session });
      await settle(100);

      expect(reloaded.store.getState()).toMatchObject({
        status: 'reconnecting',
        reason: 'hostAway',
        room: null,
      });
      expect(reloaded.store.getState().graceEndsAt).toBeGreaterThan(Date.now() + 100_000);
    });

    it('goes straight to room closed when the host closes the room, and keeps the seat', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');

      host.getState().closeRoom();
      await settle(2_000);

      expect(ann.store.getState()).toMatchObject({ status: 'roomClosed', reason: 'hostClosed' });
      expect(ann.seats.loadMine()).toMatchObject({ success: true });
      expect(ann.stats.joins).toBe(1);
    });
  });

  describe('answers that end the retries', () => {
    it('shows seat gone when the host removed the player, and keeps the saved seat', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      await settle(100);
      host.getState().removePlayer('player-1' as PlayerId);

      const reborn = openTab(network, browser, { peerId: 'ann-2', session });
      await settle(3_000);

      expect(reborn.store.getState()).toMatchObject({ status: 'seatLost', reason: 'seatGone' });
      expect(reborn.seats.loadMine()).toMatchObject({ success: true });
      expect(expectOk(reborn.seats.listOffers())).toHaveLength(1);
      const joins = reborn.stats.joins;
      await settle(60_000);
      expect(reborn.stats.joins).toBe(joins);
    });

    it('shows seat gone when a new room opened under the same code', async () => {
      const network = createFakeNetwork();
      const first = await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');
      first.getState().close();
      await settle(100);
      await openHost(network);
      await settle(3_000);

      expect(ann.store.getState()).toMatchObject({ status: 'seatLost', reason: 'seatGone' });
      expect(ann.seats.loadMine()).toMatchObject({ success: true });
    });

    it('lets a claim try a kept seat again, and may get the same answer', async () => {
      const network = createFakeNetwork();
      const first = await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');
      first.getState().close();
      await settle(100);
      await openHost(network);
      await settle(3_000);
      expect(ann.store.getState().reason).toBe('seatGone');
      const joins = ann.stats.joins;

      ann.store.getState().claimSeat(CODE, 'player-1' as PlayerId);
      await settle(3_000);

      expect(ann.stats.joins).toBe(joins + 1);
      expect(ann.store.getState()).toMatchObject({ status: 'seatLost', reason: 'seatGone' });
      expect(ann.seats.loadMine()).toMatchObject({ success: true });
    });

    it('lets a manual try again after the host closed the room try the kept seat', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await seat(network, newBrowser(), 'Ann');
      host.getState().closeRoom();
      await settle(2_000);
      const joins = ann.stats.joins;

      ann.store.getState().retry();
      await settle(100);

      expect(ann.stats.joins).toBe(joins + 1);
      expect(ann.store.getState()).toMatchObject({ status: 'reconnecting', reason: 'hostAway' });
    });

    it('drops a kept seat when a new join to the same room succeeds', async () => {
      const network = createFakeNetwork();
      const first = await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');
      first.getState().close();
      await settle(100);
      await openHost(network);
      await settle(3_000);
      expect(ann.store.getState().reason).toBe('seatGone');

      await ann.store.getState().join(CODE, 'Anna');
      await settle(3_000);

      expect(ann.store.getState().status).toBe('connected');
      expect(expectOk(ann.seats.listOffers(CODE)).map((offer) => offer.name)).toEqual(['Anna']);
    });

    it('keeps the old seat through a rejected join and drops it at the next success', async () => {
      const network = createFakeNetwork();
      const first = await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');
      first.getState().close();
      await settle(100);
      const second = await openHost(network);
      await settle(3_000);
      await seat(network, newBrowser(), 'Anna');
      expect(second.getState().room.players.map((player) => player.name)).toEqual(['Anna']);

      await ann.store.getState().join(CODE, 'Anna');
      await settle(3_000);
      expect(ann.store.getState().joinError).toBe('nameTaken');
      expect(expectOk(ann.seats.listOffers(CODE))).toHaveLength(1);

      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      expect(expectOk(ann.seats.listOffers(CODE)).map((offer) => offer.name)).toEqual(['Ann']);
    });

    it('leaves a seat another tab took over in storage when this tab joins again', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const first = await seat(network, browser, 'Ann');
      const second = openTab(network, browser, { peerId: 'ann-tab-2' });
      second.store.getState().claimSeat(CODE, 'player-1' as PlayerId);
      await settle(3_000);
      expect(first.store.getState().reason).toBe('replaced');

      await first.store.getState().join(CODE, 'Bea');
      await settle(3_000);

      expect(first.store.getState().status).toBe('connected');
      expect(
        expectOk(second.seats.listOffers(CODE))
          .map((offer) => offer.name)
          .sort(),
      ).toEqual(['Ann', 'Bea']);
    });

    it('lets a saved seat expire without a trace', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      await settle(100);

      await settle(SAVE_MAX_AGE_MS + 1_000);
      const reborn = openTab(network, browser, { peerId: 'ann-2', session });
      await settle(1_000);

      expect(reborn.store.getState().status).toBe('idle');
      expect(reborn.stats.joins).toBe(0);
      expect(expectOk(reborn.seats.listOffers())).toEqual([]);
    });

    it('stops with proof failed when the saved secret is wrong, keeping the saved seat', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      await settle(100);
      const imposter = createPlayerSeats({
        local: browser.local,
        session,
        clock: () => Date.now(),
      });
      imposter.save({
        code: CODE,
        playerId: 'player-1' as PlayerId,
        name: 'Ann',
        seatSecret: OTHER_SECRET,
      });

      const reborn = openTab(network, browser, { peerId: 'ann-2', session });
      await settle(3_000);

      expect(reborn.store.getState()).toMatchObject({ status: 'seatLost', reason: 'proofFailed' });
      expect(reborn.seats.loadMine()).toMatchObject({ success: true });
      expect(presenceOf(host, 'Ann')).toBe('away');
      const joins = reborn.stats.joins;
      await settle(60_000);
      expect(reborn.stats.joins).toBe(joins);
    });

    it('replaces a seat it cannot prove once a new join succeeds', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      await settle(100);
      createPlayerSeats({ local: browser.local, session, clock: () => Date.now() }).save({
        code: CODE,
        playerId: 'player-1' as PlayerId,
        name: 'Ann',
        seatSecret: OTHER_SECRET,
      });
      const reborn = openTab(network, browser, { peerId: 'ann-2', session });
      await settle(3_000);
      expect(reborn.store.getState().reason).toBe('proofFailed');

      await reborn.store.getState().join(CODE, 'Anna');
      await settle(3_000);

      expect(reborn.store.getState().status).toBe('connected');
      expect(expectOk(reborn.seats.listOffers(CODE)).map((offer) => offer.name)).toEqual(['Anna']);
    });

    it('does not retry or touch the network for a tab without a saved seat of its own', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      await seat(network, browser, 'Ann');

      const stranger = openTab(network, browser, { peerId: 'new-tab' });
      await settle(60_000);

      expect(stranger.store.getState()).toMatchObject({ status: 'idle', reason: null });
      expect(stranger.stats.joins).toBe(0);
    });

    it('stops with a secure page notice when the proof cannot be computed', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      await settle(100);

      const broken: ProofCrypto = {
        hmac: () => Promise.resolve(err('cryptoUnavailable')),
      };
      const reborn = openTab(network, browser, { peerId: 'ann-2', session, crypto: broken });
      await settle(3_000);

      expect(reborn.store.getState()).toMatchObject({ status: 'seatLost', reason: 'insecurePage' });
      expect(reborn.seats.loadMine()).toMatchObject({ success: true });
      const joins = reborn.stats.joins;
      await settle(60_000);
      expect(reborn.stats.joins).toBe(joins);
    });
  });

  describe('a second tab', () => {
    it('lists the seats on offer and takes one only on request', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const first = await seat(network, browser, 'Ann');
      first.store.getState().close();
      await settle(100);

      const second = openTab(network, browser, { peerId: 'ann-tab-2' });
      await settle(5_000);
      expect(second.store.getState().status).toBe('idle');
      expect(second.stats.joins).toBe(0);
      expect(presenceOf(host, 'Ann')).toBe('away');

      const offers = second.store.getState().offersFor(CODE);
      expect(offers).toEqual([
        expect.objectContaining({ code: CODE, playerId: 'player-1', name: 'Ann' }),
      ]);
      expect(second.store.getState().offersFor('WXYZ' as RoomCode)).toEqual([]);

      second.store.getState().claimSeat(CODE, 'player-1' as PlayerId);
      await settle(3_000);

      expect(second.store.getState()).toMatchObject({ status: 'connected', playerId: 'player-1' });
      expect(presenceOf(host, 'Ann')).toBe('connected');
    });

    it('ends with one tab seated and the other stopped, with no loop', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const first = await seat(network, browser, 'Ann');

      const second = openTab(network, browser, { peerId: 'ann-tab-2' });
      second.store.getState().claimSeat(CODE, 'player-1' as PlayerId);
      await settle(3_000);
      await settle(120_000);

      expect(second.store.getState()).toMatchObject({ status: 'connected', playerId: 'player-1' });
      expect(first.store.getState()).toMatchObject({ status: 'seatLost', reason: 'replaced' });
      expect(first.stats.joins).toBe(1);
      expect(second.stats.joins).toBe(1);
      expect(first.stats.open).toBe(0);
      expect(presenceOf(host, 'Ann')).toBe('connected');
      expect(first.seats.loadMine()).toMatchObject({ success: true });
    });

    it('ignores a claim while it is connected or reconnecting', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await seat(network, newBrowser(), 'Ann');

      ann.store.getState().claimSeat(CODE, 'player-1' as PlayerId);
      await settle(3_000);
      expect(ann.stats.joins).toBe(1);
      expect(status(ann)).toBe('connected');

      host.getState().close();
      await settle(100);
      expect(status(ann)).toBe('reconnecting');
      const joins = ann.stats.joins;
      ann.store.getState().claimSeat(CODE, 'player-1' as PlayerId);
      expect(ann.stats.joins).toBe(joins);
    });

    it('ignores a claim for a seat it was never offered', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const stranger = openTab(network, newBrowser(), { peerId: 'new-tab' });

      stranger.store.getState().claimSeat(CODE, 'player-1' as PlayerId);
      await settle(1_000);

      expect(stranger.store.getState().status).toBe('idle');
      expect(stranger.stats.joins).toBe(0);
    });
  });

  describe('retry timing', () => {
    const baseline = { timers: 0 };
    const attemptsAfter = async (tab: Tab, ms: number): Promise<number> => {
      await settle(ms);
      return tab.stats.joins;
    };

    async function offlineTab(jitter: () => number): Promise<Tab> {
      baseline.timers = 0;
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      await settle(100);
      network.goOffline();
      baseline.timers = vi.getTimerCount();
      return openTab(network, browser, { peerId: 'ann-2', session, jitter });
    }

    it('tries at once, then after 1, 2 and 4 seconds, then every 5 seconds', async () => {
      const tab = await offlineTab(() => 0.5);
      expect(await attemptsAfter(tab, 0)).toBe(1);
      expect(await attemptsAfter(tab, 999)).toBe(1);
      expect(await attemptsAfter(tab, 1)).toBe(2);
      expect(await attemptsAfter(tab, 1_999)).toBe(2);
      expect(await attemptsAfter(tab, 1)).toBe(3);
      expect(await attemptsAfter(tab, 3_999)).toBe(3);
      expect(await attemptsAfter(tab, 1)).toBe(4);
      expect(await attemptsAfter(tab, 4_999)).toBe(4);
      expect(await attemptsAfter(tab, 1)).toBe(5);
      expect(await attemptsAfter(tab, 5_000)).toBe(6);
      expect(tab.store.getState()).toMatchObject({
        status: 'reconnecting',
        reason: 'noConnection',
      });
    });

    it('spreads the first wait between 750 and 1250 milliseconds', async () => {
      const early = await offlineTab(() => 0);
      await settle(749);
      expect(early.stats.joins).toBe(1);
      await settle(1);
      expect(early.stats.joins).toBe(2);

      const late = await offlineTab(() => 0.999999);
      await settle(1_249);
      expect(late.stats.joins).toBe(1);
      await settle(2);
      expect(late.stats.joins).toBe(2);
    });

    it('never waits longer than 5 seconds', async () => {
      const tab = await offlineTab(() => 0.999999);
      await settle(30_000);
      let seen = tab.stats.joins;
      while (tab.stats.joins === seen) await settle(100);
      seen = tab.stats.joins;

      await settle(4_899);
      expect(tab.stats.joins).toBe(seen);
      await settle(101);
      expect(tab.stats.joins).toBe(seen + 1);
    });

    it('gives up after the grace period with the last reason, and stops all timers', async () => {
      const tab = await offlineTab(() => 0.5);
      await settle(RECONNECT_GRACE_MS + 1);

      expect(tab.store.getState()).toMatchObject({
        status: 'roomClosed',
        reason: 'hostDidNotReturn',
        graceEndsAt: null,
      });
      const joins = tab.stats.joins;
      await settle(60_000);
      expect(tab.stats.joins).toBe(joins);
      expect(vi.getTimerCount()).toBe(baseline.timers);
    });
  });

  describe('overlapping attempts', () => {
    it('runs one attempt at a time however often a retry is asked for', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      await settle(100);

      const slow = openTab(network, browser, { peerId: 'ann-2', session, delayMs: 1_000 });
      slow.store.getState().retry();
      slow.store.getState().retry();
      await settle(500);
      slow.store.getState().retry();
      await settle(10_000);

      expect(status(slow)).toBe('connected');
      expect(slow.stats.joins).toBe(1);
      expect(slow.stats.maxOpen).toBe(1);
      expect(slow.stats.maxInFlight).toBe(1);
    });

    it('closes each connection that gets no answer before it tries the next', async () => {
      const network = createFakeNetwork();
      const silent = expectOk(await network.createTransport({ peerId: 'silent' }).host(CODE));
      silent.onMessage(() => undefined);
      const browser = newBrowser();
      const session = createMemoryStore();
      createPlayerSeats({ local: browser.local, session, clock: () => Date.now() }).save({
        code: CODE,
        playerId: 'player-1' as PlayerId,
        name: 'Ann',
        seatSecret: OTHER_SECRET,
      });

      const tab = openTab(network, browser, { peerId: 'ann', session });
      await settle(JOIN_REPLY_TIMEOUT_MS - 1);
      expect(tab.store.getState()).toMatchObject({ status: 'reconnecting' });
      expect(tab.stats.open).toBe(1);
      await settle(1);
      expect(tab.stats.open).toBe(0);
      expect(tab.store.getState()).toMatchObject({ reason: 'hostUnreachable' });
      await settle(RECONNECT_GRACE_MS);

      expect(tab.stats.maxOpen).toBe(1);
      expect(tab.stats.open).toBe(0);
      expect(tab.store.getState()).toMatchObject({
        status: 'roomClosed',
        reason: 'hostDidNotReturn',
      });
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('leaving', () => {
    it('forgets the seat, the tab marker and every timer', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      host.getState().close();
      await settle(100);
      expect(status(ann)).toBe('reconnecting');

      ann.store.getState().leave();
      await settle(RECONNECT_GRACE_MS);

      expect(ann.store.getState()).toMatchObject({ status: 'idle', reason: null, room: null });
      expect(ann.seats.loadMine()).toMatchObject({ success: false });
      expect(expectOk(ann.seats.listOffers())).toEqual([]);
      expect(ann.stats.open).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      const reloaded = openTab(network, browser, { peerId: 'ann-2', session });
      await settle(1_000);
      expect(reloaded.stats.joins).toBe(0);
    });

    it('forgets a seat that was lost or closed, not only a live one', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await seat(network, newBrowser(), 'Ann');
      host.getState().closeRoom();
      await settle(2_000);
      expect(ann.store.getState().reason).toBe('hostClosed');

      ann.store.getState().leave();

      expect(ann.seats.loadMine()).toMatchObject({ success: false });
      expect(expectOk(ann.seats.listOffers())).toEqual([]);
      expect(status(ann)).toBe('idle');
    });

    it('forgets only its own seat', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');
      const bob = await seat(network, browser, 'Bob');

      ann.store.getState().leave();

      expect(expectOk(bob.seats.listOffers(CODE)).map((offer) => offer.name)).toEqual(['Bob']);
    });

    it('keeps the seat when the store is only closed', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const ann = await seat(network, newBrowser(), 'Ann');

      ann.store.getState().close();

      expect(ann.seats.loadMine()).toMatchObject({ success: true });
    });
  });

  describe('a refused proof', () => {
    it('is tried once more with a fresh challenge before it is final', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      await settle(100);

      const reborn = openTab(network, browser, { peerId: 'ann-2', session, spoilProofs: 1 });
      await settle(10_000);

      expect(reborn.store.getState()).toMatchObject({ status: 'connected', reason: null });
      expect(reborn.stats.joins).toBe(2);
      expect(reborn.stats.maxOpen).toBe(1);
      expect(presenceOf(host, 'Ann')).toBe('connected');
    });

    it('is final when it is refused twice in a row', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      await settle(100);

      const reborn = openTab(network, browser, { peerId: 'ann-2', session, spoilProofs: 2 });
      await settle(10_000);

      expect(reborn.store.getState()).toMatchObject({ status: 'seatLost', reason: 'proofFailed' });
      expect(reborn.stats.joins).toBe(2);
      expect(reborn.stats.open).toBe(0);
      await settle(RECONNECT_GRACE_MS);
      expect(reborn.stats.joins).toBe(2);
    });

    it('gets a new allowance in a new recovery', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      await settle(100);
      const reborn = openTab(network, browser, { peerId: 'ann-2', session, spoilProofs: 4 });
      await settle(10_000);
      expect(reborn.store.getState().reason).toBe('proofFailed');

      reborn.store.getState().claimSeat(CODE, 'player-1' as PlayerId);
      await settle(10_000);

      expect(reborn.store.getState()).toMatchObject({ status: 'seatLost', reason: 'proofFailed' });
      expect(reborn.stats.joins).toBe(4);
    });
  });

  describe('late results', () => {
    it('does not revive a session whose grace period ended while a join was pending', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      await settle(100);
      let release: () => void = () => undefined;
      const holdJoin = new Promise<void>((resolve) => {
        release = resolve;
      });

      const reborn = openTab(network, browser, { peerId: 'ann-2', session, holdJoin });
      await settle(RECONNECT_GRACE_MS + 1_000);
      expect(reborn.store.getState().status).toBe('roomClosed');
      release();
      await settle(5_000);

      expect(reborn.store.getState().status).toBe('roomClosed');
      expect(reborn.stats.open).toBe(0);
      expect(reborn.stats.sent).toEqual([]);
    });
  });

  describe('closing', () => {
    it('clears every timer and stops retrying', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const browser = newBrowser();
      const ann = await seat(network, browser, 'Ann');
      host.getState().close();
      await settle(100);
      expect(status(ann)).toBe('reconnecting');

      ann.store.getState().close();
      const joins = ann.stats.joins;
      await settle(RECONNECT_GRACE_MS);

      expect(ann.store.getState()).toMatchObject({
        status: 'idle',
        reason: null,
        graceEndsAt: null,
        room: null,
      });
      expect(ann.stats.joins).toBe(joins);
      expect(ann.stats.open).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('closes a connection that is still waiting for an answer', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const browser = newBrowser();
      const session = createMemoryStore();
      const ann = openTab(network, browser, { peerId: 'ann', session });
      await ann.store.getState().join(CODE, 'Ann');
      await settle(3_000);
      ann.store.getState().close();
      await settle(100);

      const reborn = openTab(network, browser, { peerId: 'ann-2', session, delayMs: 500 });
      await settle(100);
      reborn.store.getState().close();
      await settle(10_000);

      expect(reborn.store.getState().status).toBe('idle');
      expect(reborn.stats.open).toBe(0);
      expect(reborn.stats.joins).toBe(1);
    });

    it('stops the heartbeat check when the room closes', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await seat(network, newBrowser(), 'Ann');
      host.getState().closeRoom();
      await settle(2_000);
      expect(status(ann)).toBe('roomClosed');

      host.getState().close();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('with a scripted host', () => {
    type Line = {
      readonly sent: PlayerMessage[];
      readonly receive: (message: HostMessage) => void;
      readonly drop: () => void;
    };

    const TOKEN = 'T'.repeat(43);
    const armedRoom: RoomState = {
      code: CODE,
      settings: DEFAULT_ROOM_SETTINGS,
      players: [{ id: 'p1' as PlayerId, name: 'Ann', score: 0, presence: 'connected' }],
      started: true,
      opening: 1,
      barred: [],
      lastJudgment: null,
      phase: 'armed',
      armedAt: 0,
      candidates: [],
    };

    function scripted(proofCrypto: ProofCrypto = crypto) {
      const lines: Line[] = [];
      const transport: Transport = {
        host: () => Promise.reject(new Error('not a host')),
        join: async () => {
          const messageHandlers: ((message: HostMessage) => void)[] = [];
          const dropHandlers: (() => void)[] = [];
          const line: Line = {
            sent: [],
            receive: (message) => {
              for (const handler of messageHandlers) handler(message);
            },
            drop: () => {
              for (const handler of dropHandlers) handler();
            },
          };
          lines.push(line);
          return ok({
            send: (message) => {
              line.sent.push(message);
            },
            onMessage: (handler) => {
              messageHandlers.push(handler);
              return () => undefined;
            },
            onDisconnected: (handler) => {
              dropHandlers.push(handler);
              return () => undefined;
            },
            close: () => undefined,
          });
        },
      };
      const seats = createPlayerSeats({
        local: createMemoryStore(),
        session: createMemoryStore(),
        clock: () => Date.now(),
      });
      const store = createPlayerStore({
        transport,
        clock: () => Date.now(),
        seats,
        crypto: proofCrypto,
        jitter: () => 0.5,
      });
      return { store, lines };
    }

    async function seatedAndDropped(proofCrypto?: ProofCrypto) {
      const session = scripted(proofCrypto);
      await session.store.getState().join(CODE, 'Ann');
      const first = session.lines[0];
      first?.receive({ type: 'joinAccepted', playerId: 'p1' as PlayerId });
      first?.receive({ type: 'seatGranted', seatSecret: TOKEN });
      first?.receive({ type: 'snapshot', state: armedRoom });
      first?.drop();
      await settle(0);
      return { ...session, second: session.lines[1] };
    }

    it('sends no press while the handshake is under way', async () => {
      const { store, second } = await seatedAndDropped();
      expect(store.getState()).toMatchObject({ status: 'reconnecting', room: armedRoom });
      expect(second?.sent.map((message) => message.type)).toEqual(['rejoin']);

      store.getState().buzz();

      expect(second?.sent.filter((message) => message.type === 'buzz')).toEqual([]);
      expect(store.getState().pressedOpening).toBeNull();
    });

    it('tries again at once when the link ends during the handshake', async () => {
      const { store, lines, second } = await seatedAndDropped();

      second?.drop();
      await settle(1_000);

      expect(store.getState()).toMatchObject({ status: 'reconnecting', reason: 'hostUnreachable' });
      expect(lines).toHaveLength(3);
    });

    it('ignores a proof that finishes after the seat was lost', async () => {
      let finish: () => void = () => undefined;
      const slow: ProofCrypto = {
        hmac: () =>
          new Promise((resolve) => {
            finish = () => {
              resolve(err('cryptoUnavailable'));
            };
          }),
      };
      const { store, second } = await seatedAndDropped(slow);
      second?.receive({ type: 'rejoinChallenge', challenge: TOKEN });
      second?.receive({ type: 'playerRemoved' });
      expect(store.getState()).toMatchObject({ status: 'seatLost', reason: 'seatGone' });

      finish();
      await settle(0);

      expect(store.getState()).toMatchObject({ status: 'seatLost', reason: 'seatGone' });
      expect(second?.sent.map((message) => message.type)).toEqual(['rejoin']);
    });
  });
});
