import { describe, expect, it } from 'vitest';
import { err, ok } from '../domain/result';
import type { Judgment, PlayerId, RoomCode, RoomState } from '../domain/types';
import { createBrowserStore } from './browserPorts';
import { createMemoryStore, type MemoryStore } from './fakePorts';
import {
  HOST_ROOM_KEY,
  MAX_SAVED_ROOMS,
  type HostRoomData,
  PLAYER_SEAT_KEY,
  SAVE_VERSION,
  SAVE_MAX_AGE_MS,
  createHostRoomSave,
  createPlayerSeats,
  createHostTabMarker,
  createTabMarker,
} from './savedSessions';

const NOW = 1_000_000_000_000;
const adaId = 'p1' as PlayerId;
const boId = 'p2' as PlayerId;
const code = 'ABCD' as RoomCode;
const secret = (fill: string): string => fill.repeat(43);

const room: RoomState = {
  code,
  settings: { rebuzzRule: 'lockOutAndReopen' },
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

const rawEntry = (overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> => ({
  savedAt: NOW,
  state: room,
  seatSecrets: { p1: secret('a'), p2: secret('b') },
  brokerToken: secret('t'),
  ...overrides,
});

const rawHost = (
  overrides: Readonly<Record<string, unknown>> = {},
  version: unknown = SAVE_VERSION,
): string => JSON.stringify({ version, entries: [rawEntry(overrides)] });

const roomWith = (roomCode: string): HostRoomData => ({
  state: { ...room, code: roomCode as RoomCode },
  seatSecrets,
  brokerToken: secret('t'),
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
    expect(host.load(code)).toEqual(ok({ ...hostInput, savedAt: NOW }));
  });

  it('keeps secrets beside the room state, never inside it', () => {
    const { host, store } = setup();
    host.save(hostInput);
    const saved = JSON.parse(String(store.raw.get(HOST_ROOM_KEY))) as {
      entries: readonly { state: unknown }[];
    };
    expect(JSON.stringify(saved.entries[0]?.state)).not.toContain(secret('a'));
    expect(JSON.stringify(saved.entries[0]?.state)).not.toContain(secret('t'));
  });

  it('reports nothing saved', () => {
    expect(setup().host.load(code)).toEqual(err('none'));
    expect(setup().host.list()).toEqual(ok({ rooms: [], problems: [] }));
  });

  it('survives a refresh through the real browser storage wrapper', () => {
    const storage = window.localStorage;
    storage.clear();
    const store = createBrowserStore(() => storage);
    const host = createHostRoomSave({ store, clock: () => NOW });
    host.save(hostInput);
    expect(createHostRoomSave({ store, clock: () => NOW }).load(code)).toEqual(
      ok({ ...hostInput, savedAt: NOW }),
    );
    storage.clear();
  });

  it('remove deletes that room', () => {
    const { host } = setup();
    host.save(hostInput);
    expect(host.remove(code)).toEqual(ok(undefined));
    expect(host.load(code)).toEqual(err('none'));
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
    expect(host.load(code)).toEqual(ok({ ...hostInput, savedAt: NOW }));
  });

  it('reports storage that cannot be read', () => {
    const { host, store } = setup();
    host.save(hostInput);
    store.setBroken(true);
    expect(host.load(code)).toEqual(err('storageUnavailable'));
    expect(host.list()).toEqual(err('storageUnavailable'));
    expect(host.remove(code)).toEqual(err('storageUnavailable'));
  });

  it('reports storage that throws from the real wrapper', () => {
    const store = createBrowserStore(() => {
      throw new Error('blocked');
    });
    const host = createHostRoomSave({ store, clock: () => NOW });
    expect(host.save(hostInput)).toEqual(err('storageUnavailable'));
    expect(host.load(code)).toEqual(err('storageUnavailable'));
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

  describe('several rooms', () => {
    it('keeps each room under its own code, newest first', () => {
      const { host } = setup();
      host.save(roomWith('AAAA'));
      host.save(roomWith('BBBB'));
      host.save(roomWith('CCCC'));
      const listed = host.list();
      expect(listed.success && listed.data.rooms.map((saved) => saved.state.code)).toEqual([
        'CCCC',
        'BBBB',
        'AAAA',
      ]);
    });

    it('saving a room again replaces it and moves it first', () => {
      const { host } = setup();
      host.save(roomWith('AAAA'));
      host.save(roomWith('BBBB'));
      host.save({ ...roomWith('AAAA'), brokerToken: secret('u') });
      const listed = host.list();
      expect(listed.success && listed.data.rooms.map((saved) => saved.state.code)).toEqual([
        'AAAA',
        'BBBB',
      ]);
      expect(host.load('AAAA' as RoomCode)).toMatchObject({
        data: { brokerToken: secret('u') },
      });
    });

    it('the fourth room evicts the oldest', () => {
      const { host } = setup();
      for (const roomCode of ['AAAA', 'BBBB', 'CCCC', 'DDDD']) host.save(roomWith(roomCode));
      expect(host.load('AAAA' as RoomCode)).toEqual(err('none'));
      expect(host.load('DDDD' as RoomCode).success).toBe(true);
      expect(MAX_SAVED_ROOMS).toBe(3);
    });

    it('removing one room keeps the others', () => {
      const { host } = setup();
      host.save(roomWith('AAAA'));
      host.save(roomWith('BBBB'));
      host.remove('AAAA' as RoomCode);
      expect(host.load('AAAA' as RoomCode)).toEqual(err('none'));
      expect(host.load('BBBB' as RoomCode).success).toBe(true);
    });

    it('removing a room that is not saved is harmless', () => {
      const { host } = setup();
      host.save(roomWith('AAAA'));
      expect(host.remove('ZZZZ' as RoomCode)).toEqual(ok(undefined));
      expect(host.load('AAAA' as RoomCode).success).toBe(true);
    });

    it('one corrupt entry does not lose the others', () => {
      const { host, store } = setup();
      store.raw.set(
        HOST_ROOM_KEY,
        JSON.stringify({
          version: SAVE_VERSION,
          entries: [
            rawEntry({ state: { ...roomWith('AAAA').state } }),
            rawEntry({ state: { ...roomWith('BBBB').state, phase: 'bogus' } }),
            'junk',
            rawEntry({ state: { ...roomWith('CCCC').state } }),
          ],
        }),
      );
      const listed = host.list();
      expect(listed.success && listed.data.rooms.map((saved) => saved.state.code)).toEqual([
        'AAAA',
        'CCCC',
      ]);
      expect(listed.success && listed.data.problems).toEqual(['corrupt', 'corrupt']);
      const stored = JSON.parse(String(store.raw.get(HOST_ROOM_KEY))) as { entries: unknown[] };
      expect(stored.entries).toHaveLength(2);
    });

    it('an expired entry is dropped and a fresh one kept', () => {
      const { host, store } = setup();
      store.raw.set(
        HOST_ROOM_KEY,
        JSON.stringify({
          version: SAVE_VERSION,
          entries: [
            rawEntry({ state: roomWith('BBBB').state }),
            rawEntry({ savedAt: NOW - SAVE_MAX_AGE_MS - 1, state: roomWith('AAAA').state }),
          ],
        }),
      );
      expect(host.load('AAAA' as RoomCode)).toEqual(err('expired'));
      expect(host.load('AAAA' as RoomCode)).toEqual(err('none'));
      expect(host.load('BBBB' as RoomCode).success).toBe(true);
    });

    const idleAfter = (lastJudgment: Judgment): RoomState => ({
      code,
      settings: room.settings,
      started: true,
      opening: 4,
      barred: [],
      players: room.players,
      lastJudgment,
      phase: 'idle',
      interrupted: false,
    });

    it('keeps the second rule through a save and a load', () => {
      const { host } = setup();
      const data = {
        ...hostInput,
        state: { ...room, settings: { rebuzzRule: 'wrongEndsQuestion' as const } },
      };
      host.save(data);
      expect(host.load(code)).toEqual(ok({ ...data, savedAt: NOW }));
    });

    it('keeps a correct judgment worth three points', () => {
      const { host } = setup();
      const state = idleAfter({ playerId: adaId, verdict: 'correct', points: 3 });
      host.save({ ...hostInput, state });
      expect(host.load(code)).toEqual(ok({ ...hostInput, state, savedAt: NOW }));
    });

    it('drops a room whose correct judgment is worth four points', () => {
      const { host } = setup();
      const state = idleAfter({ playerId: adaId, verdict: 'correct', points: 4 });
      host.save({ ...hostInput, state });
      expect(host.load(code)).toEqual(err('invalidRoom'));
    });

    describe('a room saved before settings existed', () => {
      const legacyState: Record<string, unknown> = { ...room };
      delete legacyState.settings;

      it('loads with the default rule filled in', () => {
        const { host, store } = setup();
        store.raw.set(HOST_ROOM_KEY, rawHost({ state: legacyState }));
        expect(host.load(code)).toEqual(ok({ ...hostInput, savedAt: NOW }));
      });

      it('is listed rather than dropped', () => {
        const { host, store } = setup();
        store.raw.set(HOST_ROOM_KEY, rawHost({ state: legacyState }));
        expect(host.list()).toEqual(ok({ rooms: [{ ...hostInput, savedAt: NOW }], problems: [] }));
      });

      it('still applies every other check', () => {
        const { host, store } = setup();
        store.raw.set(HOST_ROOM_KEY, rawHost({ state: { ...legacyState, phase: 'bogus' } }));
        expect(host.load(code)).toEqual(err('corrupt'));
      });
    });

    it.each([
      ['null settings', null],
      ['an unknown rule', { rebuzzRule: 'nobodyLocked' }],
      ['an empty object', {}],
      ['a string', 'lockOutAndReopen'],
      ['an undefined-like rule', { rebuzzRule: null }],
    ])('drops a room with present but invalid settings: %s', (_name, settings) => {
      const { host, store } = setup();
      store.raw.set(HOST_ROOM_KEY, rawHost({ state: { ...room, settings } }));
      expect(host.list()).toEqual(ok({ rooms: [], problems: ['corrupt'] }));
    });

    it('a room the rules cannot produce is dropped and the others kept', () => {
      const { host } = setup();
      host.save(roomWith('AAAA'));
      const impossible = roomWith('BBBB');
      host.save({
        ...impossible,
        state: { ...impossible.state, barred: [{ playerId: adaId, reason: 'incorrect' }] },
      });
      expect(host.load('BBBB' as RoomCode)).toEqual(err('invalidRoom'));
      expect(host.load('BBBB' as RoomCode)).toEqual(err('none'));
      expect(host.load('AAAA' as RoomCode).success).toBe(true);
    });

    it('a room saved ahead of the clock is kept, not listed, and reported', () => {
      const { host, store } = setup();
      host.save(roomWith('AAAA'));
      store.raw.set(
        HOST_ROOM_KEY,
        JSON.stringify({
          version: SAVE_VERSION,
          entries: [
            rawEntry({ savedAt: NOW + 10 * 60_000, state: roomWith('BBBB').state }),
            rawEntry({ state: roomWith('AAAA').state }),
          ],
        }),
      );
      const listed = host.list();
      expect(listed.success && listed.data.rooms.map((saved) => saved.state.code)).toEqual([
        'AAAA',
      ]);
      expect(listed.success && listed.data.problems).toEqual(['clockSkew']);
      expect(host.load('BBBB' as RoomCode)).toEqual(err('clockSkew'));
      const stored = JSON.parse(String(store.raw.get(HOST_ROOM_KEY))) as { entries: unknown[] };
      expect(stored.entries).toHaveLength(2);
    });

    it('treats the old single-room shape as corrupt and discards it', () => {
      const { host, store } = setup();
      store.raw.set(HOST_ROOM_KEY, JSON.stringify({ version: SAVE_VERSION, ...rawEntry() }));
      expect(host.list()).toEqual(err('corrupt'));
      expect(store.raw.has(HOST_ROOM_KEY)).toBe(false);
    });
  });

  describe('discards what it cannot trust', () => {
    it.each([
      ['not JSON', '{nope'],
      ['an array', '[]'],
      ['null', 'null'],
      ['a string', '"x"'],
      ['no version', JSON.stringify({ entries: [] })],
      ['a text version', JSON.stringify({ version: '1', entries: [] })],
      ['no entries', JSON.stringify({ version: SAVE_VERSION })],
      ['entries that are not a list', JSON.stringify({ version: SAVE_VERSION, entries: {} })],
    ])('%s', (_name, raw) => {
      const { host, store } = setup();
      store.raw.set(HOST_ROOM_KEY, raw);
      expect(host.load(code)).toEqual(err('corrupt'));
      expect(store.raw.has(HOST_ROOM_KEY)).toBe(false);
    });

    it.each([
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
    ])('an entry with %s is dropped', (_name, raw) => {
      const { host, store } = setup();
      store.raw.set(HOST_ROOM_KEY, raw);
      expect(host.list()).toEqual(ok({ rooms: [], problems: ['corrupt'] }));
      expect(host.load(code)).toEqual(err('none'));
      expect(JSON.parse(String(store.raw.get(HOST_ROOM_KEY)))).toEqual({
        version: SAVE_VERSION,
        entries: [],
      });
    });

    it('keeps a save stamped in the future and reports clock skew', () => {
      const { host, store } = setup();
      store.raw.set(HOST_ROOM_KEY, rawHost({ savedAt: NOW + 10 * 60_000 }));
      expect(host.load(code)).toEqual(err('clockSkew'));
      expect(store.raw.has(HOST_ROOM_KEY)).toBe(true);
    });

    it('loads that save again once the clock catches up', () => {
      const { host, clock } = setup();
      host.save(hostInput);
      clock.now = NOW - 10 * 60_000;
      expect(host.load(code)).toEqual(err('clockSkew'));
      clock.now = NOW;
      expect(host.load(code).success).toBe(true);
    });

    it('a save from another version', () => {
      const { host, store } = setup();
      store.raw.set(HOST_ROOM_KEY, rawHost({}, SAVE_VERSION + 1));
      expect(host.load(code)).toEqual(err('wrongVersion'));
      expect(store.raw.has(HOST_ROOM_KEY)).toBe(false);
    });

    it('a save older than 12 hours', () => {
      const { host, store, clock } = setup();
      host.save(hostInput);
      clock.now = NOW + SAVE_MAX_AGE_MS + 1;
      expect(host.load(code)).toEqual(err('expired'));
      expect(host.load(code)).toEqual(err('none'));
      expect(store.raw.has(HOST_ROOM_KEY)).toBe(true);
    });

    it('still accepts a save exactly 12 hours old', () => {
      const { host, clock } = setup();
      host.save(hostInput);
      clock.now = NOW + SAVE_MAX_AGE_MS;
      expect(host.load(code).success).toBe(true);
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

describe('host tab marker', () => {
  const abcd = 'ABCD' as RoomCode;

  it('names the room this tab hosts and survives a refresh', () => {
    const session = createMemoryStore();
    expect(createHostTabMarker(session).get()).toBeNull();
    createHostTabMarker(session).set(abcd);
    expect(createHostTabMarker(session).get()).toBe(abcd);
  });

  it('can be cleared', () => {
    const session = createMemoryStore();
    const marker = createHostTabMarker(session);
    marker.set(abcd);
    marker.clear();
    expect(marker.get()).toBeNull();
  });

  it('ignores a value that is not a room code', () => {
    const session = createMemoryStore();
    session.set('buzzerk:tab:host', '1');
    expect(createHostTabMarker(session).get()).toBeNull();
    session.set('buzzerk:tab:host', 'abcd');
    expect(createHostTabMarker(session).get()).toBeNull();
  });

  it('reads as no room when storage throws, so a new tab asks first', () => {
    const session = createMemoryStore();
    const marker = createHostTabMarker(session);
    marker.set(abcd);
    session.setBroken(true);
    expect(marker.get()).toBeNull();
    expect(() => marker.set(abcd)).not.toThrow();
  });
});
