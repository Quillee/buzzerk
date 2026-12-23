import { describe, expect, it } from 'vitest';
import { toTransportError } from './peerErrors';

describe('toTransportError', () => {
  it.each([
    ['unavailable-id', 'codeTaken'],
    ['peer-unavailable', 'roomNotFound'],
    ['network', 'brokerUnreachable'],
    ['server-error', 'brokerUnreachable'],
    ['socket-error', 'brokerUnreachable'],
    ['socket-closed', 'brokerUnreachable'],
    ['ssl-unavailable', 'brokerUnreachable'],
    ['invalid-key', 'brokerUnreachable'],
    ['webrtc', 'connectionFailed'],
    ['some-future-type', 'connectionFailed'],
  ])('maps %s to %s', (type, expected) => {
    expect(toTransportError(type)).toBe(expected);
  });
});
