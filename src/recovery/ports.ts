import type { Result } from '../domain/result';
import type { RoomCode } from '../domain/types';

export type StorageError = 'storageUnavailable';

export type KeyValueStore = {
  readonly get: (key: string) => Result<string | null, StorageError>;
  readonly set: (key: string, value: string) => Result<void, StorageError>;
  readonly remove: (key: string) => Result<void, StorageError>;
};

export type RandomError = 'randomUnavailable';
export type SecureRandom = (length: number) => Result<Uint8Array, RandomError>;

export type CryptoError = 'cryptoUnavailable';
// HMAC-SHA-256 keyed with the UTF-8 bytes of `key`, returned as unpadded base64url.
export type ProofCrypto = {
  readonly hmac: (key: string, message: string) => Promise<Result<string, CryptoError>>;
};

export type LockError = 'held' | 'unavailable';
// release() settles once the lock is really free, which the browser does a little after the call.
export type LockHandle = { readonly release: () => Promise<void> };
export type RoomLock = {
  readonly acquire: (code: RoomCode) => Promise<Result<LockHandle, LockError>>;
  readonly isHeld: (code: RoomCode) => Promise<Result<boolean, 'unavailable'>>;
};
