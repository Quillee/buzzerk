import { describe, expect, it } from 'vitest';
import { err, ok } from '../domain/result';
import type { PlayerId, RoomCode, RoomState } from '../domain/types';
import { createBrowserStore } from './browserPorts';
import { createMemoryStore } from './fakePorts';
import {
  HOST_ROOM_KEY,
  PLAYER_SEAT_KEY,
  SAVE_VERSION,
  SAVE_MAX_AGE_MS,
  createHostRoomSave,
  createPlayerSeatSave,
  createTabMarker,
} from './savedSessions';

const NOW = 1_000_000_000_000;
const adaId = 'p1' as PlayerId;
const boId = 'p2' as PlayerId;
const code = 'ABCD' as RoomCode;
const secret = (fill: string): string => fill.repeat(43);

const room: RoomState = {
  code,
  phase: 'locked',
  winnerId: adaId,
  started: true,
  opening: 4,
  barred: [],
  lastJudgment: null,
  players: [
    { id: adaId, name: 'Ada', score: 3, presence: 'connected' },
    { id: boId, name: 'Bo', score: 1, presence: 'away' },
  ],
};
const seatSecrets = new Map<PlayerId, string>([
  [adaId, secret('a')],
  [boId, secret('b')],
]);
const hostInput = { state: room, seatSecrets, brokerToken: secret('t') };

function setup(now = NOW) {
  const store = createMemoryStore();
  const clock = { now };
  const read = () => clock.now;
  return {
    store,
    clock,
    host: createHostRoomSave({ store, clock: read }),
    seat: createPlayerSeatSave({ store, clock: read }),
  };
}

const rawHost = (overrides: Readonly<Record<string, unknown>> = {}): string =>
  JSON.stringify({
    version: SAVE_VERSION,
    savedAt: NOW,
    state: room,
    seatSecrets: { p1: secret('a'), p2: secret('b') },
    brokerToken: secret('t'),
    ...overrides,
  });

const rawSeat = (overrides: Readonly<Record<string, unknown>> = {}): string =>
  JSON.stringify({
    version: SAVE_VERSION,
    savedAt: NOW,
    code: 'ABCD',
    playerId: 'p1',
    name: 'Ada',
    seatSecret: secret('a'),
    ...overrides,
  });

describe('host room save', () => {
  it('loads what it saved, state and secrets intact', () => {
    const { host } = setup();
    expect(host.save(hostInput)).toEqual(ok(undefined));
    expect(host.load()).toEqual(ok({ ...hostInput, savedAt: NOW }));
  });

  it('keeps secrets beside the room state, never inside it', () => {
    const { host, store } = setup();
    host.save(hostInput);
    const saved: unknown = JSON.parse(String(store.raw.get(HOST_ROOM_KEY)));
    expect(JSON.stringify((saved as { state: unknown }).state)).not.toContain(secret('a'));
    expect(JSON.stringify((saved as { state: unknown }).state)).not.toContain(secret('t'));
  });

  it('reports nothing saved', () => {
    expect(setup().host.load()).toEqual(err('none'));
  });

  it('survives a refresh through the real browser storage wrapper', () => {
    const storage = window.localStorage;
    storage.clear();
    const store = createBrowserStore(() => storage);
    const host = createHostRoomSave({ store, clock: () => NOW });
    host.save(hostInput);
    expect(createHostRoomSave({ store, clock: () => NOW }).load()).toEqual(
      ok({ ...hostInput, savedAt: NOW }),
    );
    storage.clear();
  });

  it('clear removes the save', () => {
    const { host } = setup();
    host.save(hostInput);
    expect(host.clear()).toEqual(ok(undefined));
    expect(host.load()).toEqual(err('none'));
  });

  it('refuses to save a secret for a player not in the room', () => {
    const { host, store } = setup();
    const extra = new Map(seatSecrets).set('ghost' as PlayerId, secret('g'));
    expect(host.save({ ...hostInput, seatSecrets: extra })).toEqual(err('invalidData'));
    expect(store.raw.has(HOST_ROOM_KEY)).toBe(false);
  });

  it('refuses to save a player without a secret', () => {
    const { host } = setup();
    const missing = new Map([[adaId, secret('a')]]);
    expect(host.save({ ...hostInput, seatSecrets: missing })).toEqual(err('invalidData'));
  });

  it('refuses to save a malformed secret or broker token', () => {
    const { host } = setup();
    const bad = new Map(seatSecrets).set(boId, 'short');
    expect(host.save({ ...hostInput, seatSecrets: bad })).toEqual(err('invalidData'));
    expect(host.save({ ...hostInput, brokerToken: 'short' })).toEqual(err('invalidData'));
  });

  it('reports a write that fails, and keeps the earlier save', () => {
    const { host, store } = setup();
    host.save(hostInput);
    store.setBroken(true);
    expect(host.save({ ...hostInput, brokerToken: secret('u') })).toEqual(
      err('storageUnavailable'),
    );
    store.setBroken(false);
    expect(host.load()).toEqual(ok({ ...hostInput, savedAt: NOW }));
  });

  it('reports storage that cannot be read', () => {
    const { host, store } = setup();
    host.save(hostInput);
    store.setBroken(true);
    expect(host.load()).toEqual(err('storageUnavailable'));
    expect(host.clear()).toEqual(err('storageUnavailable'));
  });

  it('reports storage that throws from the real wrapper', () => {
    const store = createBrowserStore(() => {
      throw new Error('blocked');
    });
    const host = createHostRoomSave({ store, clock: () => NOW });
    expect(host.save(hostInput)).toEqual(err('storageUnavailable'));
    expect(host.load()).toEqual(err('storageUnavailable'));
  });

  it('reports a full storage as unavailable', () => {
    const quota = {
      getItem: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    };
    const host = createHostRoomSave({
      store: createBrowserStore(() => quota),
      clock: () => NOW,
    });
    expect(host.save(hostInput)).toEqual(err('storageUnavailable'));
  });

  describe('discards what it cannot trust', () => {
    it.each([
      ['not JSON', '{nope'],
      ['an array', '[]'],
      ['null', 'null'],
      ['a string', '"x"'],
      ['no version', rawHost({ version: undefined })],
      ['a text version', rawHost({ version: '1' })],
      ['no timestamp', rawHost({ savedAt: undefined })],
      ['a non-numeric timestamp', rawHost({ savedAt: 'now' })],
      ['a room that fails the room parser', rawHost({ state: { ...room, phase: 'bogus' } })],
      ['a room with no state', rawHost({ state: undefined })],
      [
        'a secret for a player not in the room',
        rawHost({ seatSecrets: { p1: secret('a'), p2: secret('b'), p9: secret('c') } }),
      ],
      ['a player with no secret', rawHost({ seatSecrets: { p1: secret('a') } })],
      ['a short secret', rawHost({ seatSecrets: { p1: secret('a'), p2: 'short' } })],
      ['a numeric secret', rawHost({ seatSecrets: { p1: secret('a'), p2: 5 } })],
      ['secrets that are not an object', rawHost({ seatSecrets: [] })],
      ['no broker token', rawHost({ brokerToken: undefined })],
      ['a short broker token', rawHost({ brokerToken: 'short' })],
      ['a timestamp from the future', rawHost({ savedAt: NOW + 10 * 60_000 })],
    ])('%s', (_name, raw) => {
      const { host, store } = setup();
      store.raw.set(HOST_ROOM_KEY, raw);
      expect(host.load()).toEqual(err('corrupt'));
      expect(store.raw.has(HOST_ROOM_KEY)).toBe(false);
    });

    it('a save from another version', () => {
      const { host, store } = setup();
      store.raw.set(HOST_ROOM_KEY, rawHost({ version: SAVE_VERSION + 1 }));
      expect(host.load()).toEqual(err('wrongVersion'));
      expect(store.raw.has(HOST_ROOM_KEY)).toBe(false);
    });

    it('a save older than 12 hours', () => {
      const { host, store, clock } = setup();
      host.save(hostInput);
      clock.now = NOW + SAVE_MAX_AGE_MS + 1;
      expect(host.load()).toEqual(err('expired'));
      expect(store.raw.has(HOST_ROOM_KEY)).toBe(false);
    });

    it('still accepts a save exactly 12 hours old', () => {
      const { host, clock } = setup();
      host.save(hostInput);
      clock.now = NOW + SAVE_MAX_AGE_MS;
      expect(host.load().success).toBe(true);
    });
  });

  it('is 12 hours and version 1', () => {
    expect(SAVE_MAX_AGE_MS).toBe(12 * 60 * 60 * 1000);
    expect(SAVE_VERSION).toBe(1);
  });
});

describe('player seat save', () => {
  const seatInput = { code, playerId: adaId, name: 'Ada', seatSecret: secret('a') };

  it('loads what it saved', () => {
    const { seat } = setup();
    expect(seat.save(seatInput)).toEqual(ok(undefined));
    expect(seat.load()).toEqual(ok({ ...seatInput, savedAt: NOW }));
  });

  it('is kept apart from the host save', () => {
    const { seat, host, store } = setup();
    seat.save(seatInput);
    expect(host.load()).toEqual(err('none'));
    expect(store.raw.has(PLAYER_SEAT_KEY)).toBe(true);
    expect(HOST_ROOM_KEY).not.toEqual(PLAYER_SEAT_KEY);
  });

  it('replaces an earlier seat when saved again', () => {
    const { seat } = setup();
    seat.save(seatInput);
    seat.save({ ...seatInput, playerId: boId, name: 'Bo', seatSecret: secret('b') });
    const loaded = seat.load();
    expect(loaded.success && loaded.data.name).toBe('Bo');
  });

  it('clear removes the seat', () => {
    const { seat } = setup();
    seat.save(seatInput);
    expect(seat.clear()).toEqual(ok(undefined));
    expect(seat.load()).toEqual(err('none'));
  });

  it('refuses to save invalid data', () => {
    const { seat, store } = setup();
    expect(seat.save({ ...seatInput, seatSecret: 'short' })).toEqual(err('invalidData'));
    expect(seat.save({ ...seatInput, name: '' })).toEqual(err('invalidData'));
    expect(seat.save({ ...seatInput, name: 'x'.repeat(21) })).toEqual(err('invalidData'));
    expect(seat.save({ ...seatInput, playerId: '' as PlayerId })).toEqual(err('invalidData'));
    expect(seat.save({ ...seatInput, code: 'abcd' as RoomCode })).toEqual(err('invalidData'));
    expect(store.raw.has(PLAYER_SEAT_KEY)).toBe(false);
  });

  it('reports storage that fails', () => {
    const { seat, store } = setup();
    store.setBroken(true);
    expect(seat.save(seatInput)).toEqual(err('storageUnavailable'));
    expect(seat.load()).toEqual(err('storageUnavailable'));
  });

  it.each([
    ['not JSON', 'nope'],
    ['an array', '[]'],
    ['a bad room code', rawSeat({ code: 'ab' })],
    ['a lower-case room code', rawSeat({ code: 'abcd' })],
    ['a missing player id', rawSeat({ playerId: undefined })],
    ['an empty player id', rawSeat({ playerId: '' })],
    ['an over-long player id', rawSeat({ playerId: 'x'.repeat(129) })],
    ['an empty name', rawSeat({ name: '' })],
    ['an over-long name', rawSeat({ name: 'x'.repeat(21) })],
    ['a numeric name', rawSeat({ name: 7 })],
    ['a short secret', rawSeat({ seatSecret: 'short' })],
    ['a missing secret', rawSeat({ seatSecret: undefined })],
    ['no timestamp', rawSeat({ savedAt: undefined })],
    ['no version', rawSeat({ version: undefined })],
  ])('discards a seat with %s', (_name, raw) => {
    const { seat, store } = setup();
    store.raw.set(PLAYER_SEAT_KEY, raw);
    expect(seat.load()).toEqual(err('corrupt'));
    expect(store.raw.has(PLAYER_SEAT_KEY)).toBe(false);
  });

  it('discards a seat from another version', () => {
    const { seat, store } = setup();
    store.raw.set(PLAYER_SEAT_KEY, rawSeat({ version: 2 }));
    expect(seat.load()).toEqual(err('wrongVersion'));
    expect(store.raw.has(PLAYER_SEAT_KEY)).toBe(false);
  });

  it('discards a seat older than 12 hours', () => {
    const { seat, store, clock } = setup();
    seat.save(seatInput);
    clock.now = NOW + SAVE_MAX_AGE_MS + 1;
    expect(seat.load()).toEqual(err('expired'));
    expect(store.raw.has(PLAYER_SEAT_KEY)).toBe(false);
  });
});

describe('tab marker', () => {
  it('tells a refreshed tab from a new one', () => {
    const session = createMemoryStore();
    expect(createTabMarker(session, 'host').isSet()).toBe(false);
    createTabMarker(session, 'host').set();
    expect(createTabMarker(session, 'host').isSet()).toBe(true);
    expect(createTabMarker(session, 'player').isSet()).toBe(false);
  });

  it('can be cleared', () => {
    const session = createMemoryStore();
    const marker = createTabMarker(session, 'player');
    marker.set();
    marker.clear();
    expect(marker.isSet()).toBe(false);
  });

  it('reads as not set when storage throws, so a new tab asks first', () => {
    const session = createMemoryStore();
    const marker = createTabMarker(session, 'host');
    marker.set();
    session.setBroken(true);
    expect(marker.isSet()).toBe(false);
    expect(() => marker.set()).not.toThrow();
  });
});
