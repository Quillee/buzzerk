import { toBase64Url } from './base64url';
import { err, ok, type Result } from '../domain/result';
import { isToken } from '../domain/tokens';
import type { CryptoError, ProofCrypto, RandomError, SecureRandom } from './ports';

const TOKEN_BYTES = 32;

export function generateToken(random: SecureRandom): Result<string, RandomError> {
  try {
    const bytes = random(TOKEN_BYTES);
    if (!bytes.success) return bytes;
    if (bytes.data.length !== TOKEN_BYTES || bytes.data.every((byte) => byte === 0)) {
      return err('randomUnavailable');
    }
    return ok(toBase64Url(bytes.data));
  } catch {
    return err('randomUnavailable');
  }
}

export async function computeProof(
  crypto: ProofCrypto,
  secret: unknown,
  challenge: unknown,
): Promise<Result<string, CryptoError | 'invalidInput'>> {
  if (!isToken(secret) || !isToken(challenge)) return err('invalidInput');
  try {
    const proof = await crypto.hmac(secret, challenge);
    if (!proof.success) return proof;
    return isToken(proof.data) ? proof : err('cryptoUnavailable');
  } catch {
    return err('cryptoUnavailable');
  }
}

function sameText(left: string, right: string): boolean {
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return difference === 0;
}

export async function verifyProof(
  crypto: ProofCrypto,
  secret: unknown,
  challenge: unknown,
  proof: unknown,
): Promise<boolean> {
  if (!isToken(proof)) return false;
  const expected = await computeProof(crypto, secret, challenge);
  return expected.success && sameText(expected.data, proof);
}
