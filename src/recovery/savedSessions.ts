import { parseRoomState } from '../domain/protocol';
import { err, ok, type Result } from '../domain/result';
import { parseRoomCode } from '../domain/roomCode';
import { isToken } from '../domain/tokens';
import {
  DEFAULT_ROOM_SETTINGS,
  MAX_NAME_LENGTH,
  type PlayerId,
  type RoomCode,
  type RoomState,
} from '../domain/types';
import type { Clock } from '../session/clock';
import type { KeyValueStore, StorageError } from './ports';
import { checkRestorableRoom } from './restorableRoom';

export const SAVE_VERSION = 1;
export const SAVE_MAX_AGE_MS = 12 * 60 * 60 * 1000;
export const HOST_ROOM_KEY = 'buzzerk:host-room';
export const PLAYER_SEAT_KEY = 'buzzerk:player-seat';
const MAX_CLOCK_SKEW_MS = 60_000;
const MAX_PLAYER_ID_LENGTH = 128;

export type LoadError =
  'none' | 'corrupt' | 'wrongVersion' | 'expired' | 'clockSkew' | StorageError;
export type SaveError = 'invalidData' | StorageError;

export type HostRoomData = {
  readonly state: RoomState;
  readonly seatSecrets: ReadonlyMap<PlayerId, string>;
  readonly brokerToken: string;
};
export type SavedHostRoom = HostRoomData & { readonly savedAt: number };

export type SeatData = {
  readonly code: RoomCode;
  readonly playerId: PlayerId;
  readonly name: string;
  readonly seatSecret: string;
};
export type SavedSeat = SeatData & { readonly savedAt: number };

type Dependencies = { readonly store: KeyValueStore; readonly clock: Clock };

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function checkAge(savedAt: number, now: number): 'fresh' | 'expired' | 'clockSkew' {
  if (savedAt > now + MAX_CLOCK_SKEW_MS) return 'clockSkew';
  return now - savedAt > SAVE_MAX_AGE_MS ? 'expired' : 'fresh';
}

function matchesPlayers(state: RoomState, secrets: ReadonlyMap<PlayerId, string>): boolean {
  const ids = state.players.map((player) => player.id);
  return (
    secrets.size === ids.length &&
    ids.every((id) => isToken(secrets.get(id))) &&
    [...secrets.keys()].every((id) => ids.includes(id))
  );
}

export const MAX_SAVED_ROOMS = 3;

export type RoomProblem = 'corrupt' | 'expired' | 'clockSkew' | 'invalidRoom';
export type HostRoomLoadError = LoadError | 'invalidRoom';
export type HostRoomList = {
  readonly rooms: readonly SavedHostRoom[];
  // What was dropped or set aside in this read, so that an empty list can still say why.
  readonly problems: readonly RoomProblem[];
};

export type HostRoomSave = {
  readonly save: (data: HostRoomData) => Result<void, SaveError>;
  readonly list: () => Result<HostRoomList, LoadError>;
  readonly load: (code: RoomCode) => Result<SavedHostRoom, HostRoomLoadError>;
  readonly remove: (code: RoomCode) => Result<void, StorageError>;
};

type RoomEntry =
  | { readonly kind: 'usable'; readonly room: SavedHostRoom; readonly raw: unknown }
  | { readonly kind: 'skewed'; readonly code: string; readonly raw: unknown }
  | { readonly kind: 'dropped'; readonly code: string | null; readonly reason: RoomProblem };

function entryCode(raw: unknown): string | null {
  if (!isRecord(raw) || !isRecord(raw.state)) return null;
  const code = raw.state.code;
  return typeof code === 'string' ? code : null;
}

// A room saved before settings existed loads with the default rule; invalid settings stay invalid.
function withDefaultSettings(rawState: unknown): unknown {
  if (!isRecord(rawState) || Object.hasOwn(rawState, 'settings')) return rawState;
  return { ...rawState, settings: DEFAULT_ROOM_SETTINGS };
}

function parseHostEntry(raw: unknown, now: number): RoomEntry {
  const code = entryCode(raw);
  if (!isRecord(raw)) return { kind: 'dropped', code, reason: 'corrupt' };
  const dropped = (reason: RoomProblem): RoomEntry => ({ kind: 'dropped', code, reason });
  const { savedAt } = raw;
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return dropped('corrupt');
  const age = checkAge(savedAt, now);
  if (age === 'expired') return dropped('expired');
  if (age === 'clockSkew') {
    return code === null ? dropped('corrupt') : { kind: 'skewed', code, raw };
  }

  const state = parseRoomState(withDefaultSettings(raw.state));
  if (!state.success || !isRecord(raw.seatSecrets) || !isToken(raw.brokerToken)) {
    return dropped('corrupt');
  }
  const seatSecrets = new Map<PlayerId, string>();
  for (const [id, secret] of Object.entries(raw.seatSecrets)) {
    if (!isToken(secret)) return dropped('corrupt');
    seatSecrets.set(id as PlayerId, secret);
  }
  if (!matchesPlayers(state.data, seatSecrets)) return dropped('corrupt');
  if (!checkRestorableRoom(state.data).success) return dropped('invalidRoom');
  return {
    kind: 'usable',
    raw,
    room: { state: state.data, seatSecrets, brokerToken: raw.brokerToken, savedAt },
  };
}

export function createHostRoomSave({ store, clock }: Dependencies): HostRoomSave {
  const writeRaw = (entries: readonly unknown[]): Result<void, StorageError> =>
    store.set(HOST_ROOM_KEY, JSON.stringify({ version: SAVE_VERSION, entries }));

  const discard = (error: LoadError): Result<never, LoadError> => {
    store.remove(HOST_ROOM_KEY);
    return err(error);
  };

  // A damaged whole value is discarded; a damaged entry is dropped alone.
  const readEntries = (): Result<readonly RoomEntry[], LoadError> => {
    const stored = store.get(HOST_ROOM_KEY);
    if (!stored.success) return stored;
    if (stored.data === null) return ok([]);
    let parsed: unknown;
    try {
      parsed = JSON.parse(stored.data);
    } catch {
      return discard('corrupt');
    }
    if (!isRecord(parsed) || typeof parsed.version !== 'number') return discard('corrupt');
    if (parsed.version !== SAVE_VERSION) return discard('wrongVersion');
    if (!Array.isArray(parsed.entries)) return discard('corrupt');

    const now = clock();
    const entries = (parsed.entries as readonly unknown[]).map((raw) => parseHostEntry(raw, now));
    const kept = entries.filter((entry) => entry.kind !== 'dropped');
    if (kept.length !== entries.length) {
      writeRaw(kept.map((entry) => entry.raw));
    }
    return ok(entries);
  };

  return {
    save: ({ state, seatSecrets, brokerToken }) => {
      if (!isToken(brokerToken) || !matchesPlayers(state, seatSecrets)) return err('invalidData');
      const existing = readEntries();
      if (!existing.success && existing.error === 'storageUnavailable') {
        return err('storageUnavailable');
      }
      const others = existing.success
        ? existing.data
            .filter((entry) => entry.kind !== 'dropped')
            .filter(
              (entry) =>
                (entry.kind === 'usable' ? entry.room.state.code : entry.code) !== state.code,
            )
            .map((entry) => entry.raw)
        : [];
      const entry = {
        savedAt: clock(),
        state,
        seatSecrets: Object.fromEntries(seatSecrets),
        brokerToken,
      };
      return writeRaw([entry, ...others].slice(0, MAX_SAVED_ROOMS));
    },
    list: () => {
      const entries = readEntries();
      if (!entries.success) return entries;
      const rooms = entries.data.flatMap((entry) => (entry.kind === 'usable' ? [entry.room] : []));
      const problems = entries.data.flatMap((entry): readonly RoomProblem[] => {
        if (entry.kind === 'dropped') return [entry.reason];
        return entry.kind === 'skewed' ? ['clockSkew'] : [];
      });
      return ok({ rooms, problems });
    },
    load: (code) => {
      const entries = readEntries();
      if (!entries.success) return entries;
      for (const entry of entries.data) {
        if (entry.kind === 'usable' && entry.room.state.code === code) return ok(entry.room);
        if (entry.kind === 'skewed' && entry.code === code) return err('clockSkew');
        if (entry.kind === 'dropped' && entry.code === code) return err(entry.reason);
      }
      return err('none');
    },
    remove: (code) => {
      const entries = readEntries();
      if (!entries.success) {
        return entries.error === 'storageUnavailable' ? err('storageUnavailable') : ok(undefined);
      }
      const kept = entries.data.filter(
        (entry): entry is Exclude<RoomEntry, { kind: 'dropped' }> =>
          entry.kind !== 'dropped' &&
          (entry.kind === 'usable' ? entry.room.state.code : entry.code) !== code,
      );
      const stillThere = entries.data.filter((entry) => entry.kind !== 'dropped').length;
      return kept.length === stillThere ? ok(undefined) : writeRaw(kept.map((entry) => entry.raw));
    },
  };
}

const isSeatData = (code: unknown, playerId: unknown, name: unknown, secret: unknown): boolean => {
  if (typeof code !== 'string' || typeof playerId !== 'string' || typeof name !== 'string') {
    return false;
  }
  const parsedCode = parseRoomCode(code);
  return (
    parsedCode.success &&
    parsedCode.data === code &&
    playerId.length > 0 &&
    playerId.length <= MAX_PLAYER_ID_LENGTH &&
    name.length > 0 &&
    name.length <= MAX_NAME_LENGTH &&
    isToken(secret)
  );
};

export type SeatOffer = {
  readonly code: RoomCode;
  readonly playerId: PlayerId;
  readonly name: string;
  readonly savedAt: number;
};

export type PlayerSeats = {
  readonly save: (seat: SeatData) => Result<void, SaveError>;
  readonly loadMine: () => Result<SavedSeat, LoadError>;
  readonly listOffers: (code?: RoomCode) => Result<readonly SeatOffer[], LoadError>;
  readonly claim: (code: RoomCode, playerId: PlayerId) => Result<SavedSeat, LoadError>;
  readonly remove: (code: RoomCode, playerId: PlayerId) => Result<void, StorageError>;
};

export const MAX_SAVED_SEATS = 4;
const SEAT_MARKER_KEY = 'buzzerk:tab:seat';

type SeatKey = { readonly code: RoomCode; readonly playerId: PlayerId };
type SeatEntries = readonly SavedSeat[];

const sameSeat = (left: SeatKey, right: SeatKey): boolean =>
  left.code === right.code && left.playerId === right.playerId;

function parseSeatEntry(raw: unknown, now: number): 'drop' | 'skewed' | SavedSeat {
  if (!isRecord(raw)) return 'drop';
  const { code, playerId, name, seatSecret, savedAt } = raw;
  if (!isSeatData(code, playerId, name, seatSecret)) return 'drop';
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return 'drop';
  const age = checkAge(savedAt, now);
  if (age === 'expired') return 'drop';
  const seat: SavedSeat = {
    code: code as RoomCode,
    playerId: playerId as PlayerId,
    name: name as string,
    seatSecret: seatSecret as string,
    savedAt,
  };
  return age === 'clockSkew' ? 'skewed' : seat;
}

export function createPlayerSeats({
  local,
  session,
  clock,
}: {
  readonly local: KeyValueStore;
  readonly session: KeyValueStore;
  readonly clock: Clock;
}): PlayerSeats {
  // Usable entries are what a caller may act on; skewed ones are kept on disk but unusable.
  const readEntries = (): Result<
    { readonly usable: SeatEntries; readonly stored: readonly unknown[] },
    LoadError
  > => {
    const stored = local.get(PLAYER_SEAT_KEY);
    if (!stored.success) return stored;
    if (stored.data === null) return ok({ usable: [], stored: [] });

    const discard = (error: LoadError): Result<never, LoadError> => {
      local.remove(PLAYER_SEAT_KEY);
      return err(error);
    };
    let parsed: unknown;
    try {
      parsed = JSON.parse(stored.data);
    } catch {
      return discard('corrupt');
    }
    if (!isRecord(parsed) || typeof parsed.version !== 'number') return discard('corrupt');
    if (parsed.version !== SAVE_VERSION) return discard('wrongVersion');
    if (!Array.isArray(parsed.entries)) return discard('corrupt');

    const now = clock();
    const usable: SavedSeat[] = [];
    const kept: unknown[] = [];
    for (const entry of parsed.entries as readonly unknown[]) {
      const result = parseSeatEntry(entry, now);
      if (result === 'drop') continue;
      kept.push(entry);
      if (result !== 'skewed') usable.push(result);
    }
    if (kept.length !== parsed.entries.length) writeRaw(kept);
    return ok({ usable, stored: kept });
  };

  const writeRaw = (entries: readonly unknown[]): Result<void, StorageError> =>
    local.set(PLAYER_SEAT_KEY, JSON.stringify({ version: SAVE_VERSION, entries }));

  const readMarker = (): SeatKey | null => {
    const stored = session.get(SEAT_MARKER_KEY);
    if (!stored.success || stored.data === null) return null;
    try {
      const parsed: unknown = JSON.parse(stored.data);
      if (!isRecord(parsed) || typeof parsed.code !== 'string') return null;
      if (typeof parsed.playerId !== 'string') return null;
      return { code: parsed.code as RoomCode, playerId: parsed.playerId as PlayerId };
    } catch {
      return null;
    }
  };

  const writeMarker = (seat: SeatKey): void => {
    session.set(SEAT_MARKER_KEY, JSON.stringify({ code: seat.code, playerId: seat.playerId }));
  };

  return {
    save: (seat) => {
      if (!isSeatData(seat.code, seat.playerId, seat.name, seat.seatSecret)) {
        return err('invalidData');
      }
      const existing = readEntries();
      if (!existing.success && existing.error === 'storageUnavailable') {
        return err('storageUnavailable');
      }
      const others = existing.success
        ? existing.data.stored.filter(
            (entry) => !(isRecord(entry) && sameSeat(entry as unknown as SeatKey, seat)),
          )
        : [];
      const entry = {
        code: seat.code,
        playerId: seat.playerId,
        name: seat.name,
        seatSecret: seat.seatSecret,
        savedAt: clock(),
      };
      const written = writeRaw([entry, ...others].slice(0, MAX_SAVED_SEATS));
      if (written.success) writeMarker(seat);
      return written;
    },
    loadMine: () => {
      const marker = readMarker();
      if (marker === null) return err('none');
      const entries = readEntries();
      if (!entries.success) return entries;
      const mine = entries.data.usable.find((seat) => sameSeat(seat, marker));
      if (mine !== undefined) return ok(mine);
      const skewed = entries.data.stored.some(
        (entry) => isRecord(entry) && sameSeat(entry as unknown as SeatKey, marker),
      );
      return err(skewed ? 'clockSkew' : 'none');
    },
    listOffers: (code) => {
      const entries = readEntries();
      if (!entries.success) return entries;
      return ok(
        entries.data.usable
          .filter((seat) => code === undefined || seat.code === code)
          .map(({ code: seatCode, playerId, name, savedAt }) => ({
            code: seatCode,
            playerId,
            name,
            savedAt,
          })),
      );
    },
    claim: (code, playerId) => {
      const entries = readEntries();
      if (!entries.success) return entries;
      const seat = entries.data.usable.find((entry) => sameSeat(entry, { code, playerId }));
      if (seat === undefined) return err('none');
      writeMarker(seat);
      return ok(seat);
    },
    remove: (code, playerId) => {
      const entries = readEntries();
      if (!entries.success) {
        return entries.error === 'storageUnavailable' ? err('storageUnavailable') : ok(undefined);
      }
      const target = { code, playerId };
      const remaining = entries.data.stored.filter(
        (entry) => !(isRecord(entry) && sameSeat(entry as unknown as SeatKey, target)),
      );
      const written =
        remaining.length === entries.data.stored.length ? ok(undefined) : writeRaw(remaining);
      const marker = readMarker();
      if (marker !== null && sameSeat(marker, target)) session.remove(SEAT_MARKER_KEY);
      return written;
    },
  };
}

export type TabMarker = {
  readonly isSet: () => boolean;
  readonly set: () => void;
  readonly clear: () => void;
};

export function createTabMarker(session: KeyValueStore, role: 'host' | 'player'): TabMarker {
  const key = `buzzerk:tab:${role}`;
  return {
    isSet: () => {
      const stored = session.get(key);
      return stored.success && stored.data === '1';
    },
    set: () => {
      session.set(key, '1');
    },
    clear: () => {
      session.remove(key);
    },
  };
}

export type HostTabMarker = {
  readonly get: () => RoomCode | null;
  readonly set: (code: RoomCode) => void;
  readonly clear: () => void;
};

const HOST_MARKER_KEY = 'buzzerk:tab:host';

// Names the room this tab hosts, so that a refresh resumes its own room and no other.
export function createHostTabMarker(session: KeyValueStore): HostTabMarker {
  return {
    get: () => {
      const stored = session.get(HOST_MARKER_KEY);
      if (!stored.success || stored.data === null) return null;
      const parsed = parseRoomCode(stored.data);
      return parsed.success && parsed.data === stored.data ? parsed.data : null;
    },
    set: (code) => {
      session.set(HOST_MARKER_KEY, code);
    },
    clear: () => {
      session.remove(HOST_MARKER_KEY);
    },
  };
}
