import type { PeerOptions } from 'peerjs';

export type PeerTransportConfig = {
  readonly host?: string;
  readonly port?: number;
  readonly path?: string;
  readonly secure?: boolean;
  readonly timeoutMs?: number;
};

export type PeerEnv = {
  readonly VITE_PEER_HOST?: string;
  readonly VITE_PEER_PORT?: string;
  readonly VITE_PEER_PATH?: string;
  readonly VITE_PEER_SECURE?: string;
};

const MAX_PORT = 65535;

const nonEmpty = (value: string | undefined): string | undefined =>
  value === undefined || value === '' ? undefined : value;

function parsePort(raw: string | undefined): number | undefined {
  const value = nonEmpty(raw);
  if (value === undefined) return undefined;
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= MAX_PORT ? port : undefined;
}

function parseSecure(raw: string | undefined): boolean | undefined {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return undefined;
}

export function readPeerConfig(env: PeerEnv): PeerTransportConfig {
  const host = nonEmpty(env.VITE_PEER_HOST);
  const port = parsePort(env.VITE_PEER_PORT);
  const path = nonEmpty(env.VITE_PEER_PATH);
  const secure = parseSecure(env.VITE_PEER_SECURE);
  return {
    ...(host === undefined ? {} : { host }),
    ...(port === undefined ? {} : { port }),
    ...(path === undefined ? {} : { path }),
    ...(secure === undefined ? {} : { secure }),
  };
}

export function toPeerOptions(config: PeerTransportConfig): PeerOptions {
  return {
    ...(config.host === undefined ? {} : { host: config.host }),
    ...(config.port === undefined ? {} : { port: config.port }),
    ...(config.path === undefined ? {} : { path: config.path }),
    ...(config.secure === undefined ? {} : { secure: config.secure }),
  };
}
