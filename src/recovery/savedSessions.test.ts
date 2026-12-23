import { describe, expect, it } from 'vitest';
import { err, ok } from '../domain/result';
import type { PlayerId, RoomCode, RoomState } from '../domain/types';
import { createBrowserStore } from './browserPorts';
import { createMemoryStore, type MemoryStore } from './fakePorts';
import {
  HOST_ROOM_KEY,
  PLAYER_SEAT_KEY,
  SAVE_VERSION,
  SAVE_MAX_AGE_MS,
  createHostRoomSave,
  createPlayerSeats,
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
    ])('%s', (_name, raw) => {
      const { host, store } = setup();
      store.raw.set(HOST_ROOM_KEY, raw);
      expect(host.load()).toEqual(err('corrupt'));
      expect(store.raw.has(HOST_ROOM_KEY)).toBe(false);
    });

    it('keeps a save stamped in the future and reports clock skew', () => {
      const { host, store } = setup();
      store.raw.set(HOST_ROOM_KEY, rawHost({ savedAt: NOW + 10 * 60_000 }));
      expect(host.load()).toEqual(err('clockSkew'));
      expect(store.raw.has(HOST_ROOM_KEY)).toBe(true);
    });

    it('loads that save again once the clock catches up', () => {
      const { host, clock } = setup();
      host.save(hostInput);
      clock.now = NOW - 10 * 60_000;
      expect(host.load()).toEqual(err('clockSkew'));
      clock.now = NOW;
      expect(host.load().success).toBe(true);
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

describe('player seats', () => {
  const ada = { code, playerId: adaId, name: 'Ada', seatSecret: secret('a') };
  const bo = { code, playerId: boId, name: 'Bo', seatSecret: secret('b') };
  const cy = {
    code: 'WXYZ' as RoomCode,
    playerId: 'p3' as PlayerId,
    name: 'Cy',
    seatSecret: secret('c'),
  };

  function browser(now = NOW) {
    const local = createMemoryStore();
    const clock = { now };
    const tab = () => {
      const session = createMemoryStore();
      return { session, seats: createPlayerSeats({ local, session, clock: () => clock.now }) };
    };
    const reopen = (session: MemoryStore) =>
      createPlayerSeats({ local, session, clock: () => clock.now });
    return { local, clock, tab, reopen };
  }

  it('lets two tabs each keep their own seat', () => {
    const { tab } = browser();
    const first = tab();
    const second = tab();
    first.seats.save(ada);
    second.seats.save(bo);
    expect(first.seats.loadMine()).toEqual(ok({ ...ada, savedAt: NOW }));
    expect(second.seats.loadMine()).toEqual(ok({ ...bo, savedAt: NOW }));
  });

  it('saving B does not change A', () => {
    const { tab, local } = browser();
    const first = tab();
    first.seats.save(ada);
    const before = first.seats.loadMine();
    tab().seats.save(bo);
    expect(first.seats.loadMine()).toEqual(before);
    expect(String(local.raw.get(PLAYER_SEAT_KEY))).toContain(secret('a'));
  });

  it('a refresh of tab A, with the same session storage, gets A', () => {
    const { tab, reopen } = browser();
    const first = tab();
    first.seats.save(ada);
    tab().seats.save(bo);
    expect(reopen(first.session).loadMine()).toEqual(ok({ ...ada, savedAt: NOW }));
  });

  it('a new tab gets no seat of its own but is offered both', () => {
    const { tab } = browser();
    tab().seats.save(ada);
    tab().seats.save(bo);
    const fresh = tab();
    expect(fresh.seats.loadMine()).toEqual(err('none'));
    expect(fresh.seats.listOffers()).toEqual(
      ok([
        { code, playerId: boId, name: 'Bo', savedAt: NOW },
        { code, playerId: adaId, name: 'Ada', savedAt: NOW },
      ]),
    );
  });

  it('offers never carry a seat secret', () => {
    const { tab } = browser();
    tab().seats.save(ada);
    expect(JSON.stringify(tab().seats.listOffers())).not.toContain(secret('a'));
  });

  it('offers only the seats for the given room code', () => {
    const { tab } = browser();
    tab().seats.save(ada);
    tab().seats.save(cy);
    expect(tab().seats.listOffers(cy.code)).toEqual(
      ok([{ code: cy.code, playerId: cy.playerId, name: 'Cy', savedAt: NOW }]),
    );
    expect(tab().seats.listOffers('NONE' as RoomCode)).toEqual(ok([]));
  });

  it("claiming an offer returns its secret and makes it this tab's seat", () => {
    const { tab } = browser();
    tab().seats.save(ada);
    const fresh = tab();
    expect(fresh.seats.claim(code, adaId)).toEqual(ok({ ...ada, savedAt: NOW }));
    expect(fresh.seats.loadMine()).toEqual(ok({ ...ada, savedAt: NOW }));
  });

  it('claiming a seat that is not saved fails and sets nothing', () => {
    const { tab } = browser();
    tab().seats.save(ada);
    const fresh = tab();
    expect(fresh.seats.claim(code, boId)).toEqual(err('none'));
    expect(fresh.seats.loadMine()).toEqual(err('none'));
  });

  it('saving the same room and player again replaces the entry and moves it first', () => {
    const { tab } = browser();
    const first = tab();
    first.seats.save(ada);
    tab().seats.save(bo);
    first.seats.save({ ...ada, name: 'Ada2' });
    const offers = first.seats.listOffers();
    expect(offers.success && offers.data.map((offer) => offer.name)).toEqual(['Ada2', 'Bo']);
  });

  it('keeps the same player id in two rooms as two seats', () => {
    const { tab } = browser();
    tab().seats.save(ada);
    tab().seats.save({ ...ada, code: cy.code });
    const offers = tab().seats.listOffers();
    expect(offers.success && offers.data).toHaveLength(2);
  });

  it('the fifth seat evicts the oldest', () => {
    const { tab } = browser();
    const tabs = ['p1', 'p2', 'p3', 'p4', 'p5'].map((id) => {
      const opened = tab();
      opened.seats.save({ ...ada, playerId: id as PlayerId, name: id });
      return opened;
    });
    const offers = tab().seats.listOffers();
    expect(offers.success && offers.data.map((offer) => offer.name)).toEqual([
      'p5',
      'p4',
      'p3',
      'p2',
    ]);
    expect(tabs[0]?.seats.loadMine()).toEqual(err('none'));
    expect(tabs[4]?.seats.loadMine().success).toBe(true);
  });

  it('one corrupt entry does not lose the others', () => {
    const { tab, local } = browser();
    tab().seats.save(ada);
    tab().seats.save(bo);
    const stored = JSON.parse(String(local.raw.get(PLAYER_SEAT_KEY)));
    stored.entries[0].seatSecret = 'short';
    local.raw.set(PLAYER_SEAT_KEY, JSON.stringify(stored));
    const offers = tab().seats.listOffers();
    expect(offers.success && offers.data.map((offer) => offer.name)).toEqual(['Ada']);
    expect(JSON.parse(String(local.raw.get(PLAYER_SEAT_KEY))).entries).toHaveLength(1);
  });

  it('an expired entry is dropped and a fresh one kept', () => {
    const { tab, clock } = browser();
    tab().seats.save(ada);
    clock.now = NOW + SAVE_MAX_AGE_MS;
    tab().seats.save(bo);
    clock.now = NOW + SAVE_MAX_AGE_MS + 1;
    const offers = tab().seats.listOffers();
    expect(offers.success && offers.data.map((offer) => offer.name)).toEqual(['Bo']);
  });

  it('a seat saved ahead of the clock is kept, reported as clock skew and not offered', () => {
    const { tab, clock, local } = browser();
    const first = tab();
    first.seats.save(ada);
    clock.now = NOW - 10 * 60_000;
    expect(first.seats.loadMine()).toEqual(err('clockSkew'));
    expect(tab().seats.listOffers()).toEqual(ok([]));
    expect(String(local.raw.get(PLAYER_SEAT_KEY))).toContain(secret('a'));
    clock.now = NOW;
    expect(first.seats.loadMine().success).toBe(true);
  });

  it.each([
    ['the old single-seat shape', rawSeat()],
    ['not JSON', 'nope'],
    ['an array', '[]'],
    ['entries that are not a list', JSON.stringify({ version: 1, entries: {} })],
    ['no version', JSON.stringify({ entries: [] })],
  ])('discards a stored value that is %s', (_name, raw) => {
    const { tab, local } = browser();
    local.raw.set(PLAYER_SEAT_KEY, raw);
    expect(tab().seats.listOffers()).toEqual(err('corrupt'));
    expect(local.raw.has(PLAYER_SEAT_KEY)).toBe(false);
  });

  it('discards a stored list from another version', () => {
    const { tab, local } = browser();
    local.raw.set(PLAYER_SEAT_KEY, JSON.stringify({ version: 2, entries: [] }));
    expect(tab().seats.listOffers()).toEqual(err('wrongVersion'));
    expect(local.raw.has(PLAYER_SEAT_KEY)).toBe(false);
  });

  it('nothing saved means no offers and no seat', () => {
    const { tab } = browser();
    expect(tab().seats.listOffers()).toEqual(ok([]));
    expect(tab().seats.loadMine()).toEqual(err('none'));
  });

  it('removing one seat keeps the other', () => {
    const { tab } = browser();
    const first = tab();
    const second = tab();
    first.seats.save(ada);
    second.seats.save(bo);
    expect(first.seats.remove(code, adaId)).toEqual(ok(undefined));
    expect(first.seats.loadMine()).toEqual(err('none'));
    expect(second.seats.loadMine()).toEqual(ok({ ...bo, savedAt: NOW }));
  });

  it('removing a seat the tab does not hold leaves its marker alone', () => {
    const { tab } = browser();
    const first = tab();
    first.seats.save(ada);
    tab().seats.save(bo);
    first.seats.remove(code, boId);
    expect(first.seats.loadMine()).toEqual(ok({ ...ada, savedAt: NOW }));
  });

  it('removing a seat that is not saved is harmless', () => {
    const { tab } = browser();
    expect(tab().seats.remove(code, adaId)).toEqual(ok(undefined));
  });

  it('refuses to save invalid data', () => {
    const { tab, local } = browser();
    const { seats } = tab();
    expect(seats.save({ ...ada, seatSecret: 'short' })).toEqual(err('invalidData'));
    expect(seats.save({ ...ada, name: '' })).toEqual(err('invalidData'));
    expect(seats.save({ ...ada, name: 'x'.repeat(21) })).toEqual(err('invalidData'));
    expect(seats.save({ ...ada, playerId: '' as PlayerId })).toEqual(err('invalidData'));
    expect(seats.save({ ...ada, code: 'abcd' as RoomCode })).toEqual(err('invalidData'));
    expect(local.raw.has(PLAYER_SEAT_KEY)).toBe(false);
  });

  it('reports storage that fails', () => {
    const { tab, local } = browser();
    const { seats } = tab();
    local.setBroken(true);
    expect(seats.save(ada)).toEqual(err('storageUnavailable'));
    expect(seats.listOffers()).toEqual(err('storageUnavailable'));
    expect(seats.claim(code, adaId)).toEqual(err('storageUnavailable'));
    expect(seats.remove(code, adaId)).toEqual(err('storageUnavailable'));
  });

  it('reads as no seat when the tab marker cannot be read', () => {
    const { tab } = browser();
    const { seats, session } = tab();
    seats.save(ada);
    session.setBroken(true);
    expect(seats.loadMine()).toEqual(err('none'));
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
