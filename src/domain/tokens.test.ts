import { describe, expect, it } from 'vitest';
import { TOKEN_LENGTH, isToken } from './tokens';

describe('isToken', () => {
  it('accepts exactly 43 URL-safe base64 characters', () => {
    expect(TOKEN_LENGTH).toBe(43);
    expect(isToken('a'.repeat(43))).toBe(true);
    expect(isToken(`${'Z'.repeat(41)}-_`)).toBe(true);
  });

  it.each([undefined, null, 5, {}, '', 'a'.repeat(42), 'a'.repeat(44), `${'a'.repeat(42)}/`])(
    'rejects %j',
    (value) => {
      expect(isToken(value)).toBe(false);
    },
  );
});
