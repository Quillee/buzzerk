import { describe, expect, it } from 'vitest';
import { generateRoomCode, parseRoomCode, ROOM_CODE_ALPHABET } from './roomCode';

describe('generateRoomCode', () => {
  it('generates 4 character codes from the alphabet', () => {
    for (let i = 0; i < 200; i++) {
      const code: string = generateRoomCode();
      expect(code).toHaveLength(4);
      for (const char of code) {
        expect(ROOM_CODE_ALPHABET).toContain(char);
      }
    }
  });
});

describe('parseRoomCode', () => {
  it('trims and uppercases a valid code', () => {
    expect(parseRoomCode(' abcd ')).toEqual({ success: true, data: 'ABCD' });
  });

  it.each(['', 'ABC', 'ABCDE', 'AB0D', 'ABID', 'AB-D'])('rejects %j', (raw) => {
    expect(parseRoomCode(raw)).toEqual({ success: false, error: 'invalidRoomCode' });
  });
});
