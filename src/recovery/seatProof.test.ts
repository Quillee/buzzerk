import { afterEach, describe, expect, it, vi } from 'vitest';
import { isToken } from '../domain/tokens';
import { err, ok } from '../domain/result';
import { createBrowserCrypto, createBrowserRandom } from './browserPorts';
import { createFakeCrypto, createFakeRandom } from './fakePorts';
import type { ProofCrypto } from './ports';
import { computeProof, generateToken, verifyProof } from './seatProof';

const secret = 'S'.repeat(43);
const challenge = 'C'.repeat(43);
// HMAC-SHA-256 keyed with the secret's UTF-8 bytes over the challenge's, base64url without padding.
const KNOWN_PROOF = 'Kgjm72e6z1mgVwnnHkNjjYt18w9yLtihfpX37miIjWA';

const throwingCrypto: ProofCrypto = {
  hmac: () => Promise.reject(new Error('boom')),
};
const unavailableCrypto: ProofCrypto = {
  hmac: () => Promise.resolve(err('cryptoUnavailable')),
};
const shortCrypto: ProofCrypto = { hmac: () => Promise.resolve(ok('short')) };

describe('generateToken', () => {
  it('makes a 43 character URL-safe token', () => {
    const result = generateToken(createFakeRandom());
    expect(result.success && isToken(result.data)).toBe(true);
  });

  it('makes a different token each time', () => {
    const random = createFakeRandom();
    const first = generateToken(random);
    const second = generateToken(random);
    expect(first).not.toEqual(second);
  });

  it('works with the browser random source', () => {
    const result = generateToken(createBrowserRandom());
    expect(result.success && isToken(result.data)).toBe(true);
  });

  it('fails when the random source is unavailable', () => {
    expect(generateToken(() => err('randomUnavailable'))).toEqual(err('randomUnavailable'));
  });

  it('fails when the random source throws', () => {
    const result = generateToken(() => {
      throw new Error('no entropy');
    });
    expect(result).toEqual(err('randomUnavailable'));
  });

  it('fails when the random source returns the wrong number of bytes', () => {
    expect(generateToken(() => ok(new Uint8Array(5)))).toEqual(err('randomUnavailable'));
  });

  it('fails when the random source returns all zero bytes', () => {
    expect(generateToken(() => ok(new Uint8Array(32)))).toEqual(err('randomUnavailable'));
  });
});

describe('browser crypto', () => {
  it('computes HMAC-SHA-256 over the challenge keyed by the secret', async () => {
    expect(await computeProof(createBrowserCrypto(), secret, challenge)).toEqual(ok(KNOWN_PROOF));
  });

  it('verifies a correct proof', async () => {
    expect(await verifyProof(createBrowserCrypto(), secret, challenge, KNOWN_PROOF)).toBe(true);
  });

  it('rejects a proof from a different secret', async () => {
    const other = await computeProof(createBrowserCrypto(), 'T'.repeat(43), challenge);
    expect(
      other.success && (await verifyProof(createBrowserCrypto(), secret, challenge, other.data)),
    ).toBe(false);
  });
});

describe('computeProof and verifyProof with the fake', () => {
  const crypto = createFakeCrypto();

  it('accepts the proof computed from the same secret and challenge', async () => {
    const proof = await computeProof(crypto, secret, challenge);
    expect(proof.success && isToken(proof.data)).toBe(true);
    expect(proof.success && (await verifyProof(crypto, secret, challenge, proof.data))).toBe(true);
  });

  it('rejects a proof for a different challenge (a replayed answer)', async () => {
    const proof = await computeProof(crypto, secret, challenge);
    const fresh = 'D'.repeat(43);
    expect(proof.success && (await verifyProof(crypto, secret, fresh, proof.data))).toBe(false);
  });

  it('rejects a proof made with a wrong secret', async () => {
    const proof = await computeProof(crypto, 'T'.repeat(43), challenge);
    expect(proof.success && (await verifyProof(crypto, secret, challenge, proof.data))).toBe(false);
  });

  it('rejects a proof that differs in only the last character', async () => {
    const proof = await computeProof(crypto, secret, challenge);
    if (!proof.success) throw new Error('proof failed');
    const last = proof.data.endsWith('A') ? 'B' : 'A';
    expect(await verifyProof(crypto, secret, challenge, `${proof.data.slice(0, -1)}${last}`)).toBe(
      false,
    );
  });

  it.each([undefined, null, '', 'short', 'x'.repeat(44), `${'x'.repeat(42)}+`, 42])(
    'rejects the malformed proof %j',
    async (proof) => {
      expect(await verifyProof(crypto, secret, challenge, proof)).toBe(false);
    },
  );

  it.each([undefined, null, '', 'short'])('rejects the malformed secret %j', async (bad) => {
    const proof = await computeProof(crypto, secret, challenge);
    expect(proof.success && (await verifyProof(crypto, bad, challenge, proof.data))).toBe(false);
  });

  it.each([undefined, null, '', 'short'])('rejects the malformed challenge %j', async (bad) => {
    const proof = await computeProof(crypto, secret, challenge);
    expect(proof.success && (await verifyProof(crypto, secret, bad, proof.data))).toBe(false);
  });

  it('refuses to compute a proof from a malformed secret or challenge', async () => {
    expect(await computeProof(crypto, 'short', challenge)).toEqual(err('invalidInput'));
    expect(await computeProof(crypto, secret, 'short')).toEqual(err('invalidInput'));
  });
});

describe('failing crypto fails closed', () => {
  it('treats a throwing hmac as not proven', async () => {
    expect(await verifyProof(throwingCrypto, secret, challenge, KNOWN_PROOF)).toBe(false);
    expect(await computeProof(throwingCrypto, secret, challenge)).toEqual(err('cryptoUnavailable'));
  });

  it('treats unavailable crypto as not proven', async () => {
    expect(await verifyProof(unavailableCrypto, secret, challenge, KNOWN_PROOF)).toBe(false);
  });

  it('treats a malformed hmac output as not proven even if it equals the proof', async () => {
    expect(await verifyProof(shortCrypto, secret, challenge, 'short')).toBe(false);
  });
});

describe('generateToken output', () => {
  const counting = (length: number) =>
    ok(Uint8Array.from({ length }, (_unused, index) => index + 1));

  it('encodes known bytes as exactly 43 base64url characters', () => {
    expect(generateToken(counting)).toEqual(ok('AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA'));
  });

  it('asks for 32 bytes and rejects a source that returns fewer or more', () => {
    const asked: number[] = [];
    generateToken((length) => {
      asked.push(length);
      return counting(length);
    });
    expect(asked).toEqual([32]);
    expect(generateToken(() => counting(31))).toEqual(err('randomUnavailable'));
    expect(generateToken(() => counting(33))).toEqual(err('randomUnavailable'));
    expect(generateToken(() => counting(0))).toEqual(err('randomUnavailable'));
  });
});

describe('computeProof output shape', () => {
  const returning = (value: string): ProofCrypto => ({ hmac: () => Promise.resolve(ok(value)) });

  it('accepts a well-formed 43 character output', async () => {
    expect(await computeProof(returning('x'.repeat(43)), secret, challenge)).toEqual(
      ok('x'.repeat(43)),
    );
  });

  it.each(['', 'x'.repeat(42), 'x'.repeat(44), `${'x'.repeat(42)}+`, `${'x'.repeat(42)}=`])(
    'rejects the output %j',
    async (value) => {
      expect(await computeProof(returning(value), secret, challenge)).toEqual(
        err('cryptoUnavailable'),
      );
    },
  );
});

describe('browser sources that are missing or failing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns an error, not a token, when getRandomValues throws', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: () => {
        throw new Error('no entropy');
      },
    });
    expect(generateToken(createBrowserRandom())).toEqual(err('randomUnavailable'));
  });

  it('returns an error when crypto is missing', () => {
    vi.stubGlobal('crypto', undefined);
    expect(generateToken(createBrowserRandom())).toEqual(err('randomUnavailable'));
  });

  it('is not proven when crypto is missing', async () => {
    vi.stubGlobal('crypto', undefined);
    expect(await computeProof(createBrowserCrypto(), secret, challenge)).toEqual(
      err('cryptoUnavailable'),
    );
    expect(await verifyProof(createBrowserCrypto(), secret, challenge, KNOWN_PROOF)).toBe(false);
  });

  it('is not proven when subtle is missing or signing fails', async () => {
    vi.stubGlobal('crypto', {});
    expect(await verifyProof(createBrowserCrypto(), secret, challenge, KNOWN_PROOF)).toBe(false);
    vi.stubGlobal('crypto', {
      subtle: {
        importKey: () => Promise.resolve({}),
        sign: () => Promise.reject(new Error('fail')),
      },
    });
    expect(await computeProof(createBrowserCrypto(), secret, challenge)).toEqual(
      err('cryptoUnavailable'),
    );
    expect(await verifyProof(createBrowserCrypto(), secret, challenge, KNOWN_PROOF)).toBe(false);
  });
});
