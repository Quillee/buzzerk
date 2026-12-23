import { Peer, type DataConnection } from 'peerjs';
import { parseHostMessage, type HostMessage, type PlayerMessage } from '../src/domain/protocol';
import type { HostTransport, PlayerTransport, TransportError } from '../src/domain/transport';
import type { PeerId, RoomCode } from '../src/domain/types';
import {
  readPeerConfig,
  toPeerOptions,
  type PeerTransportConfig,
} from '../src/transport/peerConfig';
import { createPeerTransport, hostPeerId } from '../src/transport/peerTransport';

type Outcome =
  { readonly success: true } | { readonly success: false; readonly error: TransportError };
type Received = { readonly peer: string; readonly message: PlayerMessage };
type Arrival = {
  readonly link: string;
  readonly event: HostMessage['type'] | 'disconnected' | 'invalid';
  readonly at: number;
};
type RawState = 'connecting' | 'open' | 'closed';
type RawSerialization = 'json' | 'binary' | 'constructor';
type RawSlot = {
  readonly connection: DataConnection;
  state: RawState;
  readonly ready: Promise<void>;
};

export type HarnessApi = {
  readonly host: (code: string, greet?: boolean, brokerToken?: string) => Promise<Outcome>;
  readonly reregister: () => Promise<Outcome>;
  readonly join: (code: string) => Promise<Outcome>;
  readonly sendToPeer: (peer: string, message: HostMessage) => void;
  readonly disconnectPeer: (peer: string) => void;
  readonly sendRawToPeer: (peer: string, payload: unknown) => void;
  readonly sendToHost: (message: PlayerMessage) => void;
  readonly broadcast: (message: HostMessage) => void;
  readonly sendRaw: (code: string, payload: unknown) => Promise<void>;
  readonly sendOnRaw: (slot: string, payload: unknown) => Promise<void>;
  readonly openRaw: (
    code: string,
    slot: string,
    serialization?: RawSerialization,
    peerName?: string,
  ) => Promise<void>;
  readonly rawState: (slot: string) => RawState | undefined;
  readonly subscribeThenDrop: (role: 'host' | 'player') => void;
  readonly close: () => void;
  readonly closeAfter: (lastMessage: HostMessage) => void;
  readonly arrivals: readonly Arrival[];
  readonly receivedFromPlayers: readonly Received[];
  readonly receivedFromHost: readonly HostMessage[];
  readonly connectedPeers: readonly string[];
  readonly disconnectedPeers: readonly string[];
  readonly ownDisconnects: number;
  readonly staleCalls: number;
};

declare global {
  interface Window {
    harness: HarnessApi;
  }
}

const LOCAL_BROKER_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1']);
const GREETING: HostMessage = { type: 'syncPing', pingId: 0 };

const config = (): PeerTransportConfig => {
  const env = readPeerConfig(import.meta.env);
  if (env.host === undefined || !LOCAL_BROKER_HOSTS.has(env.host)) {
    throw new Error(`harness refuses broker host ${env.host ?? 'unset'}; use localhost`);
  }
  const params = new URLSearchParams(window.location.search);
  const port = params.get('port');
  const timeoutMs = params.get('timeoutMs');
  return {
    ...env,
    ...(port === null ? {} : { port: Number(port) }),
    ...(timeoutMs === null ? {} : { timeoutMs: Number(timeoutMs) }),
  };
};

const receivedFromPlayers: Received[] = [];
const receivedFromHost: HostMessage[] = [];
const arrivals: Arrival[] = [];
const connectedPeers: string[] = [];
const disconnectedPeers: string[] = [];
const rawPeers = new Map<string, Promise<Peer>>();
const rawSlots = new Map<string, RawSlot>();
let ownDisconnects = 0;
let staleCalls = 0;
let hostTransport: HostTransport | undefined;
let playerTransport: PlayerTransport | undefined;

const recordArrival = (link: string, event: Arrival['event']): void => {
  arrivals.push({ link, event, at: Date.now() });
};

const countStale = (): void => {
  staleCalls += 1;
};

async function host(code: string, greet = false, brokerToken?: string): Promise<Outcome> {
  const result = await createPeerTransport(config()).host(
    code as RoomCode,
    brokerToken === undefined ? undefined : { brokerToken },
  );
  if (!result.success) return result;
  const transport = result.data;
  hostTransport = transport;
  transport.onMessage((peer, message) => {
    receivedFromPlayers.push({ peer, message });
  });
  transport.onPeerConnected((peer) => {
    connectedPeers.push(peer);
    if (greet) transport.send(peer, GREETING);
  });
  transport.onPeerDisconnected((peer) => {
    disconnectedPeers.push(peer);
  });
  return { success: true };
}

async function reregister(): Promise<Outcome> {
  if (hostTransport === undefined) throw new Error('harness has no host to register again');
  const result = await hostTransport.reregister();
  return result.success ? { success: true } : result;
}

async function join(code: string): Promise<Outcome> {
  const result = await createPeerTransport(config()).join(code as RoomCode);
  if (!result.success) return result;
  playerTransport = result.data;
  result.data.onMessage((message) => {
    receivedFromHost.push(message);
    recordArrival('player', message.type);
  });
  result.data.onDisconnected(() => {
    ownDisconnects += 1;
    recordArrival('player', 'disconnected');
  });
  return { success: true };
}

function rawPeer(peerName: string): Promise<Peer> {
  const existing = rawPeers.get(peerName);
  if (existing !== undefined) return existing;
  const peer = new Promise<Peer>((resolve, reject) => {
    const created = new Peer(toPeerOptions(config()));
    created.on('error', reject);
    created.on('open', () => {
      resolve(created);
    });
  });
  rawPeers.set(peerName, peer);
  return peer;
}

function trackRawSlot(slot: string, connection: DataConnection): RawSlot {
  let markOpen: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    markOpen = resolve;
  });
  const entry: RawSlot = { connection, state: 'connecting', ready };
  connection.on('open', () => {
    entry.state = 'open';
    markOpen();
  });
  connection.on('data', (data) => {
    const parsed = parseHostMessage(data);
    recordArrival(slot, parsed.success ? parsed.data.type : 'invalid');
  });
  connection.on('close', () => {
    entry.state = 'closed';
    recordArrival(slot, 'disconnected');
  });
  connection.on('error', () => {
    entry.state = 'closed';
  });
  rawSlots.set(slot, entry);
  return entry;
}

async function openRaw(
  code: string,
  slot: string,
  serialization: RawSerialization = 'json',
  peerName = slot,
): Promise<void> {
  const peer = await rawPeer(peerName);
  const wire = serialization === 'constructor' ? 'json' : serialization;
  const connection = peer.connect(hostPeerId(code as RoomCode), {
    reliable: true,
    serialization: wire,
  });
  if (serialization === 'constructor') Object.assign(connection, { serialization: 'constructor' });
  trackRawSlot(slot, connection);
}

async function sendOnRaw(slotName: string, payload: unknown): Promise<void> {
  const slot = rawSlots.get(slotName);
  if (slot === undefined) throw new Error(`no raw slot ${slotName}`);
  await slot.ready;
  slot.connection.send(payload);
}

async function sendRaw(code: string, payload: unknown): Promise<void> {
  if (!rawSlots.has(code)) await openRaw(code, code);
  await sendOnRaw(code, payload);
}

function subscribeThenDrop(role: 'host' | 'player'): void {
  const unsubscribe =
    role === 'host' ? hostTransport?.onMessage(countStale) : playerTransport?.onMessage(countStale);
  unsubscribe?.();
}

window.harness = {
  host,
  reregister,
  join,
  sendToPeer: (peer, message) => {
    hostTransport?.send(peer as PeerId, message);
  },
  disconnectPeer: (peer) => {
    hostTransport?.disconnect(peer as PeerId);
  },
  sendRawToPeer: (peer, payload) => {
    hostTransport?.send(peer as PeerId, payload as HostMessage);
  },
  sendToHost: (message) => {
    playerTransport?.send(message);
  },
  broadcast: (message) => {
    hostTransport?.broadcast(message);
  },
  sendRaw,
  sendOnRaw,
  openRaw,
  rawState: (slot) => rawSlots.get(slot)?.state,
  subscribeThenDrop,
  close: () => {
    hostTransport?.close();
    playerTransport?.close();
  },
  closeAfter: (lastMessage) => {
    hostTransport?.closeAfter(lastMessage);
  },
  arrivals,
  receivedFromPlayers,
  receivedFromHost,
  connectedPeers,
  disconnectedPeers,
  get ownDisconnects() {
    return ownDisconnects;
  },
  get staleCalls() {
    return staleCalls;
  },
};
