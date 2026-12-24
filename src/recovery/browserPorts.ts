import { err, ok, type Result } from '../domain/result';
import type { RoomCode } from '../domain/types';
import { toBase64Url } from './base64url';
import type {
  CryptoError,
  KeyValueStore,
  LockHandle,
  ProofCrypto,
  RoomLock,
  SecureRandom,
  StorageError,
} from './ports';

const unavailable = err<StorageError>('storageUnavailable');

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function createBrowserStore(getStorage: () => StorageLike): KeyValueStore {
  const guard = <T>(action: (storage: StorageLike) => T): Result<T, StorageError> => {
    try {
      return ok(action(getStorage()));
    } catch {
      return unavailable;
    }
  };
  return {
    get: (key) => guard((storage) => storage.getItem(key)),
    set: (key, value) => guard((storage) => storage.setItem(key, value)),
    remove: (key) => guard((storage) => storage.removeItem(key)),
  };
}

export const createLocalStore = (): KeyValueStore => createBrowserStore(() => window.localStorage);
export const createSessionStore = (): KeyValueStore =>
  createBrowserStore(() => window.sessionStorage);

export function createBrowserRandom(): SecureRandom {
  return (length) => {
    try {
      return ok(globalThis.crypto.getRandomValues(new Uint8Array(length)));
    } catch {
      return err('randomUnavailable');
    }
  };
}

const textBytes = (text: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(new TextEncoder().encode(text));

export function createBrowserCrypto(): ProofCrypto {
  return {
    hmac: async (key, message): Promise<Result<string, CryptoError>> => {
      try {
        const subtle = globalThis.crypto.subtle;
        const imported = await subtle.importKey(
          'raw',
          textBytes(key),
          { name: 'HMAC', hash: 'SHA-256' },
          false,
          ['sign'],
        );
        const signature = await subtle.sign('HMAC', imported, textBytes(message));
        return ok(toBase64Url(new Uint8Array(signature)));
      } catch {
        return err('cryptoUnavailable');
      }
    },
  };
}

type LockManagerLike = {
  readonly request: (
    name: string,
    options: { readonly ifAvailable: boolean },
    callback: (lock: object | null) => Promise<void> | undefined,
  ) => Promise<unknown>;
  readonly query: () => Promise<{ readonly held?: readonly { readonly name?: string }[] }>;
};

export const roomLockName = (code: RoomCode): string => `buzzerk:room:${code}`;

export function createBrowserRoomLock(
  getLocks: () => LockManagerLike | undefined = () => globalThis.navigator?.locks,
): RoomLock {
  const locksOrNull = (): LockManagerLike | null => {
    try {
      return getLocks() ?? null;
    } catch {
      return null;
    }
  };

  return {
    acquire: (code) =>
      new Promise((resolve) => {
        const locks = locksOrNull();
        if (locks === null) {
          resolve(err('unavailable'));
          return;
        }
        const requested = locks.request(roomLockName(code), { ifAvailable: true }, (lock) => {
          if (lock === null) {
            resolve(err('held'));
            return undefined;
          }
          return new Promise<void>((release) => {
            const handle: LockHandle = {
              release: () => {
                release();
                return requested.then(
                  () => undefined,
                  () => undefined,
                );
              },
            };
            resolve(ok(handle));
          });
        });
        requested.catch(() => resolve(err('unavailable')));
      }),
    isHeld: async (code) => {
      const locks = locksOrNull();
      if (locks === null) return err('unavailable');
      try {
        const snapshot = await locks.query();
        const name = roomLockName(code);
        return ok((snapshot.held ?? []).some((held) => held.name === name));
      } catch {
        return err('unavailable');
      }
    },
  };
}
