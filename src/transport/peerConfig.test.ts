import { describe, expect, it } from 'vitest';
import { readPeerConfig } from './peerConfig';

describe('readPeerConfig port', () => {
  it.each([
    ['1', 1],
    ['9000', 9000],
    ['65535', 65535],
  ])('accepts port %s', (raw, port) => {
    expect(readPeerConfig({ VITE_PEER_PORT: raw })).toEqual({ port });
  });

  it.each(['0', '-1', '65536', '70000', '1.5', 'abc', ''])('ignores port %j', (raw) => {
    expect(readPeerConfig({ VITE_PEER_PORT: raw })).toEqual({});
  });

  it('ignores an unset port', () => {
    expect(readPeerConfig({})).toEqual({});
  });
});

describe('readPeerConfig other keys', () => {
  it('ignores empty host, path and secure values', () => {
    expect(
      readPeerConfig({ VITE_PEER_HOST: '', VITE_PEER_PATH: '', VITE_PEER_SECURE: '' }),
    ).toEqual({});
  });

  it('reads host, path and secure values', () => {
    expect(
      readPeerConfig({
        VITE_PEER_HOST: 'localhost',
        VITE_PEER_PATH: '/buzzerk',
        VITE_PEER_SECURE: 'false',
      }),
    ).toEqual({ host: 'localhost', path: '/buzzerk', secure: false });
  });
});
