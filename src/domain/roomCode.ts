import { err, ok, type Result } from './result';
import type { RoomCode } from './types';

export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 4;

export function generateRoomCode(): RoomCode {
  const bytes = crypto.getRandomValues(new Uint8Array(ROOM_CODE_LENGTH));
  return Array.from(bytes, (byte) =>
    ROOM_CODE_ALPHABET.charAt(byte % ROOM_CODE_ALPHABET.length),
  ).join('') as RoomCode;
}

export function parseRoomCode(raw: string): Result<RoomCode, 'invalidRoomCode'> {
  const code = raw.trim().toUpperCase();
  if (code.length !== ROOM_CODE_LENGTH) return err('invalidRoomCode');
  if (![...code].every((char) => ROOM_CODE_ALPHABET.includes(char))) return err('invalidRoomCode');
  return ok(code as RoomCode);
}
