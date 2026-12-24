import { err, ok } from '../domain/result';
import { TOKEN_LENGTH } from '../domain/tokens';
import type { RoomCode } from '../domain/types';
import type { KeyValueStore, ProofCrypto, RoomLock, SecureRandom } from './ports';

export type MemoryStore = KeyValueStore & {
  readonly raw: Map<string, string>;
  readonly setBroken: (broken: boolean) => void;
};

export function createMemoryStore(): MemoryStore {
  const raw = new Map<string, string>();
  let broken = false;
  const unavailable = err('storageUnavailable' as const);
  return {
    raw,
    setBroken: (value) => {
      broken = value;
    },
    get: (key) => (broken ? unavailable : ok(raw.get(key) ?? null)),
    set: (key, value) => {
      if (broken) return unavailable;
      raw.set(key, value);
      return ok(undefined);
    },
    remove: (key) => {
      if (broken) return unavailable;
      raw.delete(key);
      return ok(undefined);
    },
  };
}

export function createFakeRandom(): SecureRandom {
  let counter = 0;
  return (length) => {
    counter += 1;
    const bytes = new Uint8Array(length);
    for (let index = 0; index < length; index += 1)
      bytes[index] = (counter * 31 + index * 7 + 1) % 256;
    return ok(bytes);
  };
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

// Deterministic and not secure: for tests only.
export function createFakeCrypto(): ProofCrypto {
  return {
    hmac: (key, message) => {
      let state = 2166136261;
      let output = '';
      const input = `${key}\u0000${message}`;
      for (let index = 0; index < TOKEN_LENGTH; index += 1) {
        for (let offset = 0; offset < input.length; offset += 1) {
          state = Math.imul(state ^ input.charCodeAt(offset), 16777619) >>> 0;
        }
        state = Math.imul(state ^ (index + 1), 16777619) >>> 0;
        output += ALPHABET.charAt(state % ALPHABET.length);
      }
      return Promise.resolve(ok(output));
    },
  };
}

type MemoryLockOptions = {
  readonly available?: boolean;
  // Frees a released lock later, as a browser does; by default the lock is free at once.
  readonly deferRelease?: (done: () => void) => void;
};

export function createMemoryRoomLock(options: MemoryLockOptions = {}): RoomLock {
  const held = new Map<RoomCode, symbol>();
  const available = options.available ?? true;
  return {
    acquire: (code) => {
      if (!available) return Promise.resolve(err('unavailable'));
      if (held.has(code)) return Promise.resolve(err('held'));
      const owner = Symbol(code);
      held.set(code, owner);
      return Promise.resolve(
        ok({
          release: () =>
            new Promise<void>((settle) => {
              const free = () => {
                if (held.get(code) === owner) held.delete(code);
                settle();
              };
              if (options.deferRelease === undefined) free();
              else options.deferRelease(free);
            }),
        }),
      );
    },
    isHeld: (code) => Promise.resolve(available ? ok(held.has(code)) : err('unavailable')),
  };
}
