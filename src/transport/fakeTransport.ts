import {
  parseHostMessage,
  parsePlayerMessage,
  type HostMessage,
  type PlayerMessage,
} from '../domain/protocol';
import { err, ok } from '../domain/result';
import { isToken } from '../domain/tokens';
import {
  LAST_MESSAGE_TIMEOUT_MS,
  type HostOptions,
  type HostTransport,
  type PlayerTransport,
  type Transport,
  type Unsubscribe,
} from '../domain/transport';
import type { PeerId, RoomCode } from '../domain/types';

export type LinkDelay = number | { readonly up: number; readonly down: number };

export type FakeNetwork = {
  readonly createTransport: (options?: {
    readonly peerId?: string;
    readonly delayMs?: LinkDelay;
  }) => Transport;
  readonly setDelay: (peerId: string, delay: LinkDelay) => void;
  readonly goOffline: () => void;
  readonly goOnline: () => void;
  // Cuts a device's connections without telling either side; what is sent meanwhile is lost.
  readonly dropLink: (peerId: string) => void;
  readonly restoreLink: (peerId: string) => void;
  // The device stops without a clean close and never speaks again. A crashed host keeps its code.
  readonly crash: (peerId: string) => void;
};

type Direction = 'toHost' | 'toPlayer';
type Link = { up: number; down: number; readonly lastAt: Record<Direction, number> };

type Emitter<Args extends readonly unknown[]> = {
  readonly subscribe: (handler: (...args: Args) => void) => Unsubscribe;
  readonly emit: (...args: Args) => void;
  readonly close: () => void;
};

type Hosting = {
  readonly code: RoomCode;
  readonly hostId: string;
  readonly brokerToken: string | undefined;
  closed: boolean;
  displaced: boolean;
  severed: boolean;
  crashed: boolean;
  readonly messages: Emitter<[PeerId, PlayerMessage]>;
  readonly connected: Emitter<[PeerId]>;
  readonly disconnected: Emitter<[PeerId]>;
  readonly connections: Map<PeerId, Connection>;
};

type Connection = {
  readonly peerId: PeerId;
  readonly link: Link;
  readonly hosting: Hosting;
  readonly messages: Emitter<[HostMessage]>;
  readonly ended: Emitter<[]>;
  alive: boolean;
  droppedByHost: boolean;
  cutOff: boolean;
  severed: boolean;
  crashed: boolean;
};

function createEmitter<Args extends readonly unknown[]>(): Emitter<Args> {
  const handlers = new Set<{ readonly handler: (...args: Args) => void }>();
  let closed = false;
  return {
    subscribe(handler) {
      if (closed) return () => undefined;
      const entry = { handler };
      handlers.add(entry);
      return () => {
        handlers.delete(entry);
      };
    },
    emit(...args) {
      for (const entry of [...handlers]) {
        if (handlers.has(entry)) entry.handler(...args);
      }
    },
    close() {
      closed = true;
      handlers.clear();
    },
  };
}

function applyDelay(link: Link, delay: LinkDelay): void {
  if (typeof delay === 'number') {
    link.up = delay;
    link.down = delay;
    return;
  }
  link.up = delay.up;
  link.down = delay.down;
}

function delayOf(link: Link, direction: Direction): number {
  return direction === 'toHost' ? link.up : link.down;
}

function arrivalTime(link: Link, direction: Direction): number {
  return Math.max(Date.now() + delayOf(link, direction), link.lastAt[direction]);
}

function schedule(link: Link, direction: Direction, deliver: () => void): void {
  const at = arrivalTime(link, direction);
  link.lastAt[direction] = at;
  setTimeout(deliver, at - Date.now());
}

const isCut = (connection: Connection): boolean => connection.severed || connection.hosting.severed;

function sendToPlayer(connection: Connection, message: HostMessage): void {
  if (isCut(connection)) return;
  const wire = JSON.stringify(message);
  schedule(connection.link, 'toPlayer', () => {
    if (connection.cutOff || isCut(connection)) return;
    const parsed = parseHostMessage(JSON.parse(wire));
    if (parsed.success) connection.messages.emit(parsed.data);
  });
}

function sendToHost(connection: Connection, message: PlayerMessage): void {
  if (isCut(connection)) return;
  const wire = JSON.stringify(message);
  schedule(connection.link, 'toHost', () => {
    if (connection.droppedByHost || isCut(connection)) return;
    const parsed = parsePlayerMessage(JSON.parse(wire));
    if (parsed.success) connection.hosting.messages.emit(connection.peerId, parsed.data);
  });
}

function endByPlayer(connection: Connection): void {
  connection.messages.close();
  connection.ended.close();
  if (!connection.alive) return;
  connection.alive = false;
  if (isCut(connection)) return;
  if (connection.hosting.connections.get(connection.peerId) === connection) {
    connection.hosting.connections.delete(connection.peerId);
  }
  schedule(connection.link, 'toHost', () => {
    if (isCut(connection)) return;
    connection.hosting.disconnected.emit(connection.peerId);
  });
}

function endByHost(connection: Connection): void {
  connection.alive = false;
  schedule(connection.link, 'toPlayer', () => {
    if (isCut(connection)) return;
    connection.messages.close();
    connection.ended.emit();
    connection.ended.close();
  });
}

// A bare close loses what is still on its way, as a real connection may.
function cutOffByHost(connection: Connection): void {
  connection.cutOff = true;
  endByHost(connection);
}

function endAfterMessage(connection: Connection, message: HostMessage): void {
  const waitMs = arrivalTime(connection.link, 'toPlayer') - Date.now();
  if (waitMs > LAST_MESSAGE_TIMEOUT_MS) {
    cutOffByHost(connection);
    return;
  }
  sendToPlayer(connection, message);
  endByHost(connection);
}

const isDead = (hosting: Hosting): boolean => hosting.crashed || hosting.severed;

// The broker hands the code to the new socket; the old host keeps its connections but is no
// longer registered, so it hears nothing of players who join the new room.
function displace(hosting: Hosting): void {
  hosting.displaced = true;
}

function createHostTransport(
  hosting: Hosting,
  rooms: Map<RoomCode, Hosting>,
  isOffline: () => boolean,
): HostTransport {
  const takeCodeBack = (): void => {
    const holder = rooms.get(hosting.code);
    if (holder !== undefined && holder !== hosting) displace(holder);
    hosting.displaced = false;
    rooms.set(hosting.code, hosting);
  };
  const shutDown = (endConnection: (connection: Connection) => void) => {
    if (hosting.closed || hosting.crashed) return;
    hosting.closed = true;
    if (rooms.get(hosting.code) === hosting) rooms.delete(hosting.code);
    for (const connection of hosting.connections.values()) endConnection(connection);
    hosting.connections.clear();
    hosting.messages.close();
    hosting.connected.close();
    hosting.disconnected.close();
  };
  return {
    send(peer, message) {
      if (hosting.crashed) return;
      const connection = hosting.connections.get(peer);
      if (connection) sendToPlayer(connection, message);
    },
    disconnect(peer) {
      if (hosting.crashed) return;
      const connection = hosting.connections.get(peer);
      if (!connection) return;
      hosting.connections.delete(peer);
      connection.droppedByHost = true;
      endByHost(connection);
      setTimeout(() => {
        hosting.disconnected.emit(peer);
      });
    },
    broadcast(message) {
      if (hosting.crashed) return;
      for (const connection of hosting.connections.values()) sendToPlayer(connection, message);
    },
    onMessage: (handler) => hosting.messages.subscribe(handler),
    onPeerConnected: (handler) => hosting.connected.subscribe(handler),
    onPeerDisconnected: (handler) => hosting.disconnected.subscribe(handler),
    close: () => {
      shutDown(cutOffByHost);
    },
    closeAfter: (lastMessage) => {
      shutDown((connection) => {
        endAfterMessage(connection, lastMessage);
      });
    },
    reregister: async () => {
      if (hosting.crashed) return err('connectionFailed');
      if (hosting.closed) return err('connectionFailed');
      if (isOffline() || hosting.severed) return err('brokerUnreachable');
      if (hosting.displaced) takeCodeBack();
      return ok(undefined);
    },
  };
}

function createPlayerTransport(connection: Connection): PlayerTransport {
  return {
    send(message) {
      if (connection.alive) sendToHost(connection, message);
    },
    onMessage: (handler) => connection.messages.subscribe(handler),
    onDisconnected: (handler) => connection.ended.subscribe(handler),
    close: () => {
      endByPlayer(connection);
    },
  };
}

export function createFakeNetwork(): FakeNetwork {
  const rooms = new Map<RoomCode, Hosting>();
  const links = new Map<string, Link>();
  const hostings = new Set<Hosting>();
  const playerConnections = new Map<string, Set<Connection>>();
  let offline = false;
  let deviceCount = 0;

  const eachConnectionOf = (peerId: string, visit: (connection: Connection) => void): void => {
    for (const connection of playerConnections.get(peerId) ?? []) visit(connection);
  };
  const eachHostingOf = (peerId: string, visit: (hosting: Hosting) => void): void => {
    for (const hosting of hostings)
      if (hosting.hostId === peerId && !hosting.closed) visit(hosting);
  };

  const linkFor = (peerId: string): Link => {
    const existing = links.get(peerId);
    if (existing) return existing;
    const link: Link = { up: 0, down: 0, lastAt: { toHost: 0, toPlayer: 0 } };
    links.set(peerId, link);
    return link;
  };

  return {
    createTransport(options) {
      deviceCount += 1;
      const peerId = (options?.peerId ?? `peer-${deviceCount}`) as PeerId;
      const link = linkFor(peerId);
      if (options?.delayMs !== undefined) applyDelay(link, options.delayMs);
      let current: Connection | undefined;

      return {
        host: async (code, hostOptions?: HostOptions) => {
          if (offline) return err('brokerUnreachable');
          const brokerToken = hostOptions?.brokerToken;
          if (brokerToken !== undefined && !isToken(brokerToken)) return err('connectionFailed');
          const existing = rooms.get(code);
          if (existing) {
            if (brokerToken === undefined || existing.brokerToken !== brokerToken) {
              return err('codeTaken');
            }
            displace(existing);
          }
          const hosting: Hosting = {
            code,
            hostId: peerId,
            brokerToken,
            closed: false,
            displaced: false,
            severed: false,
            crashed: false,
            messages: createEmitter(),
            connected: createEmitter(),
            disconnected: createEmitter(),
            connections: new Map(),
          };
          rooms.set(code, hosting);
          hostings.add(hosting);
          return ok(createHostTransport(hosting, rooms, () => offline));
        },
        join: async (code) => {
          if (offline) return err('brokerUnreachable');
          const hosting = rooms.get(code);
          if (!hosting) return err('roomNotFound');
          if (isDead(hosting)) return err('connectionFailed');
          if (current) endByPlayer(current);
          const connection: Connection = {
            peerId,
            link,
            hosting,
            messages: createEmitter(),
            ended: createEmitter(),
            alive: true,
            droppedByHost: false,
            cutOff: false,
            severed: false,
            crashed: false,
          };
          current = connection;
          const own = playerConnections.get(peerId) ?? new Set<Connection>();
          own.add(connection);
          playerConnections.set(peerId, own);
          hosting.connections.set(peerId, connection);
          schedule(link, 'toHost', () => {
            hosting.connected.emit(peerId);
          });
          return ok(createPlayerTransport(connection));
        },
      };
    },
    setDelay(peerId, delay) {
      applyDelay(linkFor(peerId), delay);
    },
    goOffline() {
      offline = true;
    },
    goOnline() {
      offline = false;
    },
    dropLink(peerId) {
      eachConnectionOf(peerId, (connection) => {
        connection.severed = true;
      });
      eachHostingOf(peerId, (hosting) => {
        hosting.severed = true;
      });
    },
    restoreLink(peerId) {
      eachConnectionOf(peerId, (connection) => {
        if (!connection.crashed) connection.severed = false;
      });
      eachHostingOf(peerId, (hosting) => {
        if (!hosting.crashed) hosting.severed = false;
      });
    },
    crash(peerId) {
      eachConnectionOf(peerId, (connection) => {
        connection.crashed = true;
        connection.severed = true;
      });
      eachHostingOf(peerId, (hosting) => {
        hosting.crashed = true;
        hosting.severed = true;
      });
    },
  };
}
