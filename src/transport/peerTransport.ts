import { Peer, type DataConnection, type PeerOptions } from 'peerjs';
import {
  parseHostMessage,
  parsePlayerMessage,
  type HostMessage,
  type PlayerMessage,
} from '../domain/protocol';
import { err, ok, type Result } from '../domain/result';
import {
  LAST_MESSAGE_TIMEOUT_MS,
  type HostTransport,
  type PlayerTransport,
  type Transport,
  type TransportError,
  type Unsubscribe,
} from '../domain/transport';
import type { PeerId, RoomCode } from '../domain/types';
import { toPeerOptions, type PeerTransportConfig } from './peerConfig';
import { toTransportError } from './peerErrors';

const DEFAULT_TIMEOUT_MS = 10_000;
const RECONNECT_DELAY_MS = 2_000;
const MAX_CONNECTIONS = 24;
const SILENT_PEER_SETTLE_MS = 50;
const PLAYER_ID_PREFIX = 'buzzerk-player-';

type Emitter<Args extends readonly unknown[]> = {
  readonly subscribe: (handler: (...args: Args) => void) => Unsubscribe;
  readonly emit: (...args: Args) => void;
  readonly clear: () => void;
};

function createEmitter<Args extends readonly unknown[]>(): Emitter<Args> {
  const handlers = new Set<(...args: Args) => void>();
  return {
    subscribe: (handler) => {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    emit: (...args) => {
      for (const handler of [...handlers]) {
        if (handlers.has(handler)) handler(...args);
      }
    },
    clear: () => {
      handlers.clear();
    },
  };
}

type Untrusted = {
  readonly on?: unknown;
  readonly close?: unknown;
  readonly serialization?: unknown;
};
type Tracked = { peerId: PeerId | undefined; timer: ReturnType<typeof setTimeout> };

export const hostPeerId = (code: RoomCode): string => `buzzerk-${code}`;

const toPeerId = (id: string): PeerId => id as PeerId;

function randomPlayerId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return (
    PLAYER_ID_PREFIX + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  );
}

function tryCreate<T>(create: () => T): T | undefined {
  try {
    return create();
  } catch {
    return undefined;
  }
}

function destroyQuietly(peer: Peer): void {
  try {
    peer.destroy();
  } catch {
    // the peer is already unusable; nothing else to release
  }
}

function closeSafely(candidate: Untrusted): void {
  if (typeof candidate.close !== 'function') return;
  try {
    candidate.close();
  } catch {
    // a rejected or half-built connection may not close cleanly; it is dropped either way
  }
}

function isDataConnection(candidate: Untrusted): candidate is DataConnection {
  return (
    typeof candidate.on === 'function' &&
    typeof candidate.close === 'function' &&
    candidate.serialization === 'json'
  );
}

function asUntrusted(value: unknown): Untrusted | undefined {
  return typeof value === 'object' && value !== null ? value : undefined;
}

// PeerJS only raises a lost link as a close or error once ICE fails, and Chromium
// leaves ICE at "disconnected" after a link was up. connectionState does reach "failed".
function closeOnFailedLink(connection: DataConnection, onFailed: () => void): void {
  const link = connection.peerConnection;
  if (link === undefined || link === null) return;
  link.addEventListener('connectionstatechange', () => {
    if (link.connectionState === 'failed') onFailed();
  });
}

// Closing the peer connection drops data in flight, but closing only the channel does not: the
// browser sends what the channel holds first, and reports the close once the other side has it all.
function closeWhenDelivered(connection: DataConnection): void {
  // Above 8 MB PeerJS holds messages back itself; closing the channel now would lose them.
  if ('bufferSize' in connection && connection.bufferSize !== 0) return;
  connection.dataChannel?.close();
}

function createHostRoom(peer: Peer, timeoutMs: number): HostTransport {
  const tracked = new Map<DataConnection, Tracked>();
  const connections = new Map<PeerId, DataConnection>();
  const messages = createEmitter<[PeerId, PlayerMessage]>();
  const connected = createEmitter<[PeerId]>();
  const disconnected = createEmitter<[PeerId]>();
  let closed = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  const release = (connection: DataConnection): void => {
    const entry = tracked.get(connection);
    if (entry === undefined) return;
    clearTimeout(entry.timer);
    tracked.delete(connection);
    const { peerId } = entry;
    if (peerId === undefined || connections.get(peerId) !== connection) return;
    connections.delete(peerId);
    if (!closed) disconnected.emit(peerId);
  };

  const closeAndRelease = (connection: DataConnection): void => {
    closeSafely(connection);
    release(connection);
  };

  const stopEvents = (): void => {
    closed = true;
    clearTimeout(reconnectTimer);
    messages.clear();
    connected.clear();
    disconnected.clear();
  };

  const destroyRoom = (): void => {
    for (const connection of [...tracked.keys()]) closeAndRelease(connection);
    destroyQuietly(peer);
  };

  const announce = (connection: DataConnection): void => {
    const entry = tracked.get(connection);
    // PeerJS can emit 'open' twice for one connection; the repeat must not look like a duplicate peer.
    if (entry === undefined || entry.peerId !== undefined) return;
    const peerId = toPeerId(connection.peer);
    if (closed || connections.has(peerId)) {
      closeAndRelease(connection);
      return;
    }
    clearTimeout(entry.timer);
    entry.peerId = peerId;
    connections.set(peerId, connection);
    connected.emit(peerId);
  };

  // Chromium reports an incoming channel as open before WebRTC can send on it, and silently
  // loses what is sent in between. A received message proves that the channel is ready.
  const onOpen = (connection: DataConnection): void => {
    const entry = tracked.get(connection);
    if (entry === undefined || entry.peerId !== undefined) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      announce(connection);
    }, SILENT_PEER_SETTLE_MS);
  };

  const onData = (connection: DataConnection, data: unknown): void => {
    if (connection.open) announce(connection);
    const peerId = tracked.get(connection)?.peerId;
    if (closed || peerId === undefined) return;
    const parsed = parsePlayerMessage(data);
    if (parsed.success) messages.emit(peerId, parsed.data);
  };

  const admit = (connection: DataConnection): void => {
    if (closed || tracked.size >= MAX_CONNECTIONS) {
      closeSafely(connection);
      return;
    }
    tracked.set(connection, {
      peerId: undefined,
      timer: setTimeout(() => {
        closeAndRelease(connection);
      }, timeoutMs),
    });
    closeOnFailedLink(connection, () => {
      closeAndRelease(connection);
    });
    connection.on('data', (data) => {
      onData(connection, data);
    });
    connection.on('open', () => {
      onOpen(connection);
    });
    connection.on('close', () => {
      release(connection);
    });
    connection.on('error', () => {
      closeAndRelease(connection);
    });
  };

  const onIncoming = (value: unknown): void => {
    const candidate = asUntrusted(value);
    if (candidate === undefined) return;
    if (isDataConnection(candidate)) {
      admit(candidate);
      return;
    }
    closeSafely(candidate);
  };

  peer.on('connection', (connection) => {
    onIncoming(connection);
  });

  peer.on('disconnected', () => {
    if (closed || peer.destroyed) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      if (closed || peer.destroyed || !peer.disconnected) return;
      peer.reconnect();
    }, RECONNECT_DELAY_MS);
  });

  return {
    send: (peerId, message) => {
      const connection = connections.get(peerId);
      if (closed || connection === undefined || !connection.open) return;
      connection.send(message);
    },
    disconnect: (peerId) => {
      const connection = connections.get(peerId);
      if (connection !== undefined) closeAndRelease(connection);
    },
    broadcast: (message) => {
      if (closed) return;
      for (const connection of connections.values()) {
        if (connection.open) connection.send(message);
      }
    },
    onMessage: messages.subscribe,
    onPeerConnected: connected.subscribe,
    onPeerDisconnected: disconnected.subscribe,
    close: () => {
      if (closed) return;
      stopEvents();
      destroyRoom();
    },
    closeAfter: (lastMessage) => {
      if (closed) return;
      stopEvents();
      // Leaving the broker frees the room code now; open connections do not need it.
      peer.disconnect();
      setTimeout(destroyRoom, LAST_MESSAGE_TIMEOUT_MS);
      for (const [connection, { peerId }] of [...tracked]) {
        if (peerId === undefined || !connection.open) {
          closeAndRelease(connection);
          continue;
        }
        connection.send(lastMessage);
        closeWhenDelivered(connection);
      }
    },
  };
}

function openHost(
  code: RoomCode,
  options: PeerOptions,
  timeoutMs: number,
): Promise<Result<HostTransport, TransportError>> {
  return new Promise((resolve) => {
    const peer = tryCreate(() => new Peer(hostPeerId(code), options));
    if (peer === undefined) {
      resolve(err('brokerUnreachable'));
      return;
    }
    const room = createHostRoom(peer, timeoutMs);
    let settled = false;
    const fail = (error: TransportError): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      room.close();
      resolve(err(error));
    };
    const timer = setTimeout(() => {
      fail('brokerUnreachable');
    }, timeoutMs);
    peer.on('error', (error) => {
      fail(toTransportError(error.type));
    });
    peer.on('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok(room));
    });
  });
}

function openPlayer(
  code: RoomCode,
  options: PeerOptions,
  timeoutMs: number,
): Promise<Result<PlayerTransport, TransportError>> {
  return new Promise((resolve) => {
    const peer = tryCreate(() => new Peer(randomPlayerId(), options));
    if (peer === undefined) {
      resolve(err('brokerUnreachable'));
      return;
    }
    const hostMessages = createEmitter<[HostMessage]>();
    const disconnects = createEmitter<[]>();
    let peerOpened = false;
    let settled = false;
    let closed = false;
    let lost = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fail = (error: TransportError): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      destroyQuietly(peer);
      resolve(err(error));
    };
    const startTimer = (error: TransportError): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        fail(error);
      }, timeoutMs);
    };
    const endConnection = (): void => {
      if (!settled) {
        fail('connectionFailed');
        return;
      }
      if (closed || lost) return;
      lost = true;
      disconnects.emit();
    };
    const attachConnection = (connection: DataConnection): void => {
      closeOnFailedLink(connection, () => {
        closeSafely(connection);
        endConnection();
      });
      connection.on('data', (data) => {
        if (closed) return;
        const parsed = parseHostMessage(data);
        if (parsed.success) hostMessages.emit(parsed.data);
      });
      connection.on('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok(playerTransport(connection)));
      });
      connection.on('close', endConnection);
      connection.on('error', () => {
        closeSafely(connection);
        endConnection();
      });
    };
    const playerTransport = (connection: DataConnection): PlayerTransport => ({
      send: (message) => {
        if (closed || !connection.open) return;
        connection.send(message);
      },
      onMessage: hostMessages.subscribe,
      onDisconnected: disconnects.subscribe,
      close: () => {
        if (closed) return;
        closed = true;
        hostMessages.clear();
        disconnects.clear();
        destroyQuietly(peer);
      },
    });
    startTimer('brokerUnreachable');
    peer.on('error', (error) => {
      if (peerOpened && error.type === 'webrtc') return;
      fail(toTransportError(error.type));
    });
    peer.on('open', () => {
      if (settled) return;
      peerOpened = true;
      startTimer('connectionFailed');
      const connection = tryCreate(() =>
        peer.connect(hostPeerId(code), { reliable: true, serialization: 'json' }),
      );
      if (connection === undefined) {
        fail('connectionFailed');
        return;
      }
      attachConnection(connection);
    });
  });
}

export function createPeerTransport(config: PeerTransportConfig): Transport {
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    host: (code) => openHost(code, toPeerOptions(config), timeoutMs),
    join: (code) => openPlayer(code, toPeerOptions(config), timeoutMs),
  };
}
