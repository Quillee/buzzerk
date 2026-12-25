import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostMessage, PlayerMessage } from '../domain/protocol';
import { err, ok, type Result } from '../domain/result';
import {
  LAST_MESSAGE_TIMEOUT_MS,
  type HostTransport,
  type PlayerTransport,
  type Transport,
} from '../domain/transport';
import { createRoom, reduceRoom } from '../domain/reducer';
import {
  BUZZ_WINDOW_MS,
  DEFAULT_ROOM_SETTINGS,
  type Multiplier,
  type PeerId,
  type PlayerId,
  type RoomBase,
  type RoomCode,
  type RoomSettings,
  type RoomState,
} from '../domain/types';
import { createFakeNetwork, type FakeNetwork, type LinkDelay } from '../transport/fakeTransport';
import type { Clock } from './clock';
import {
  BUZZ_LATENCY_MARGIN_MS,
  createHostStore,
  HEARTBEAT_LIMIT_MS,
  PING_RETRY_MS,
  SYNC_INTERVAL_MS,
  UNJOINED_PEER_TIMEOUT_MS,
  viewFor,
  type HostState,
  type HostStore,
} from './hostStore';
import { createPlayerStore, JOIN_REPLY_TIMEOUT_MS, type PlayerStore } from './playerStore';

const CODE = 'ABCD' as RoomCode;
const WRONG_CODE = 'WXYZ' as RoomCode;

type RawPlayer = { readonly transport: PlayerTransport; readonly received: HostMessage[] };

function expectOk<T, E>(result: Result<T, E>): T {
  if (!result.success) throw new Error(`expected ok, got ${String(result.error)}`);
  return result.data;
}

const settle = (ms: number) => vi.advanceTimersByTimeAsync(ms);

const deviceClock =
  (skew: number): Clock =>
  () =>
    Date.now() + skew;

function counterIds(): () => PlayerId {
  let count = 0;
  return () => {
    count += 1;
    return `player-${count}` as PlayerId;
  };
}

function idsInOrder(...ids: readonly string[]): () => PlayerId {
  const queue = [...ids];
  return () => {
    const next = queue.shift();
    if (next === undefined) throw new Error('no player id left');
    return next as PlayerId;
  };
}

function openHost(network: FakeNetwork, createPlayerId = counterIds()): HostStore {
  return createHostStore({
    transport: network.createTransport(),
    clock: deviceClock(0),
    code: CODE,
    createPlayerId,
  });
}

function playerStore(network: FakeNetwork, delayMs = 0, skew = 0): PlayerStore {
  return createPlayerStore({
    transport: network.createTransport({ delayMs }),
    clock: deviceClock(skew),
  });
}

async function enter(
  network: FakeNetwork,
  name: string,
  delayMs = 0,
  skew = 0,
): Promise<PlayerStore> {
  const store = playerStore(network, delayMs, skew);
  await store.getState().join(CODE, name);
  await settle(3_000);
  return store;
}

async function rawPlayer(network: FakeNetwork, name?: string): Promise<RawPlayer> {
  const transport = expectOk(await network.createTransport().join(CODE));
  const received: HostMessage[] = [];
  transport.onMessage((message) => {
    received.push(message);
  });
  if (name !== undefined) transport.send({ type: 'join', name });
  return { transport, received };
}

const countOf = (received: readonly HostMessage[], type: HostMessage['type']): number =>
  received.filter((message) => message.type === type).length;

async function pongingPlayer(network: FakeNetwork, name: string): Promise<RawPlayer> {
  const transport = expectOk(await network.createTransport().join(CODE));
  const received: HostMessage[] = [];
  transport.onMessage((message) => {
    received.push(message);
    if (message.type !== 'syncPing') return;
    transport.send({ type: 'syncPong', pingId: message.pingId, clientAt: Date.now() });
  });
  transport.send({ type: 'join', name });
  return { transport, received };
}

type ClientOptions = {
  readonly peerId?: string;
  readonly delayMs?: LinkDelay;
  readonly answer: (message: HostMessage, transport: PlayerTransport) => void;
};

async function scriptedClient(
  network: FakeNetwork,
  name: string,
  { answer, ...link }: ClientOptions,
): Promise<RawPlayer> {
  const transport = expectOk(await network.createTransport(link).join(CODE));
  const received: HostMessage[] = [];
  transport.onMessage((message) => {
    received.push(message);
    answer(message, transport);
  });
  transport.send({ type: 'join', name });
  return { transport, received };
}

const answerPing = (message: HostMessage, transport: PlayerTransport, skew = 0): void => {
  if (message.type !== 'syncPing') return;
  transport.send({ type: 'syncPong', pingId: message.pingId, clientAt: Date.now() + skew });
};

type PingDelay = { readonly up: number; readonly down: number };

async function jitteryClient(
  network: FakeNetwork,
  name: string,
  skew: number,
  [first, ...rest]: readonly [PingDelay, ...PingDelay[]],
): Promise<RawPlayer> {
  const queue = [...rest];
  let current = first;
  return scriptedClient(network, name, {
    peerId: name,
    delayMs: first,
    answer: (message, transport) => {
      if (message.type !== 'syncPing') return;
      const next = queue.shift() ?? current;
      // The host sends its next ping on this pong, so the next downward delay is set now.
      network.setDelay(name, { up: current.up, down: next.down });
      answerPing(message, transport, skew);
      current = next;
    },
  });
}

const openingOf = (host: HostStore): number => host.getState().room.opening;

const candidatesOf = (host: HostStore) => {
  const { room } = host.getState();
  return room.phase === 'armed' ? room.candidates : [];
};

const scoresOf = (room: RoomState | null) =>
  Object.fromEntries((room?.players ?? []).map((player) => [player.name, player.score]));

const idOf = (host: HostStore, name: string): PlayerId => {
  const found = host.getState().room.players.find((player) => player.name === name);
  if (found === undefined) throw new Error(`${name} is not in the room`);
  return found.id;
};

async function winBuzz(host: HostStore, player: PlayerStore): Promise<void> {
  player.getState().buzz();
  await settle(BUZZ_WINDOW_MS + 50);
  expect(host.getState().room).toMatchObject({
    phase: 'locked',
    winnerId: player.getState().playerId,
  });
}

async function answerWrongly(host: HostStore, player: PlayerStore): Promise<void> {
  await winBuzz(host, player);
  host.getState().judge(openingOf(host), 'incorrect');
  await settle(10);
}

type Trace = { readonly events: string[] };

function traceEnd(transport: PlayerTransport): Trace {
  const events: string[] = [];
  transport.onMessage((message) => events.push(message.type));
  transport.onDisconnected(() => events.push('disconnected'));
  return { events };
}

type SentToPeer = { readonly peer: string; readonly message: HostMessage };

type ScriptedHost = {
  readonly transport: Transport;
  readonly sent: SentToPeer[];
  readonly droppedByHost: string[];
  readonly ended: string[];
  readonly connect: (peer: string) => void;
  readonly disconnect: (peer: string) => void;
  readonly receive: (peer: string, message: PlayerMessage) => void;
};

const isLockedSnapshotToA = (peer: string, message: HostMessage): boolean =>
  peer === 'a' && message.type === 'snapshot' && message.state.phase === 'locked';

function scriptedHost(dropsPeerOn = isLockedSnapshotToA): ScriptedHost {
  const sent: SentToPeer[] = [];
  const droppedByHost: string[] = [];
  const ended: string[] = [];
  const connected = new Set<PeerId>();
  const messageHandlers = new Set<(peer: PeerId, message: PlayerMessage) => void>();
  const connectedHandlers = new Set<(peer: PeerId) => void>();
  const disconnectedHandlers = new Set<(peer: PeerId) => void>();

  const disconnect = (peer: PeerId): void => {
    connected.delete(peer);
    for (const handler of disconnectedHandlers) handler(peer);
  };

  const hostTransport: HostTransport = {
    send(peer, message) {
      sent.push({ peer, message });
      if (dropsPeerOn(peer, message)) disconnect(peer);
    },
    disconnect(peer) {
      droppedByHost.push(peer);
      disconnect(peer);
    },
    broadcast(message) {
      for (const peer of [...connected]) hostTransport.send(peer, message);
    },
    onMessage: (handler) => {
      messageHandlers.add(handler);
      return () => {
        messageHandlers.delete(handler);
      };
    },
    onPeerConnected: (handler) => {
      connectedHandlers.add(handler);
      return () => {
        connectedHandlers.delete(handler);
      };
    },
    onPeerDisconnected: (handler) => {
      disconnectedHandlers.add(handler);
      return () => {
        disconnectedHandlers.delete(handler);
      };
    },
    close: () => {
      ended.push('close');
    },
    reregister: () => Promise.resolve(ok(undefined)),
    closeAfter: (lastMessage) => {
      ended.push(lastMessage.type);
    },
  };

  return {
    transport: {
      host: async () => ok(hostTransport),
      join: async () => err('roomNotFound'),
    },
    sent,
    droppedByHost,
    ended,
    disconnect(peer) {
      disconnect(peer as PeerId);
    },
    connect(peer) {
      const id = peer as PeerId;
      connected.add(id);
      for (const handler of connectedHandlers) handler(id);
    },
    receive(peer, message) {
      for (const handler of messageHandlers) handler(peer as PeerId, message);
    },
  };
}

function answerPings(stub: ScriptedHost, peer: string): void {
  let cursor = 0;
  while (cursor < stub.sent.length) {
    const entry = stub.sent[cursor];
    cursor += 1;
    if (entry?.peer !== peer || entry.message.type !== 'syncPing') continue;
    stub.receive(peer, { type: 'syncPong', pingId: entry.message.pingId, clientAt: Date.now() });
  }
}

describe('session stores', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('hosting', () => {
    it('opens the room', async () => {
      const host = openHost(createFakeNetwork());
      expect(host.getState().status).toBe('opening');
      await settle(0);
      expect(host.getState()).toMatchObject({ status: 'open', error: null });
    });

    it('fails with codeTaken when the code is already hosted', async () => {
      const network = createFakeNetwork();
      openHost(network);
      const second = openHost(network);
      await settle(0);
      expect(second.getState()).toMatchObject({ status: 'failed', error: 'codeTaken' });
    });

    it('fails with brokerUnreachable when offline for host and join', async () => {
      const network = createFakeNetwork();
      network.goOffline();
      const host = openHost(network);
      await settle(0);
      expect(host.getState()).toMatchObject({ status: 'failed', error: 'brokerUnreachable' });

      const player = playerStore(network);
      await player.getState().join(CODE, 'Ann');
      expect(player.getState()).toMatchObject({ status: 'failed', error: 'brokerUnreachable' });
    });

    it('closes the transport that resolves after close was called', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      host.getState().close();
      await settle(0);
      expect(host.getState().status).toBe('closed');

      const player = playerStore(network);
      await player.getState().join(CODE, 'Ann');
      expect(player.getState()).toMatchObject({ status: 'failed', error: 'roomNotFound' });
    });

    it('fails with connectionFailed when the broker call rejects', async () => {
      const broken: Transport = {
        host: () => Promise.reject(new Error('broker down')),
        join: () => Promise.reject(new Error('broker down')),
      };
      const host = createHostStore({ transport: broken, clock: deviceClock(0), code: CODE });
      const player = createPlayerStore({ transport: broken, clock: deviceClock(0) });
      await settle(0);
      await player.getState().join(CODE, 'Ann');
      expect(host.getState()).toMatchObject({ status: 'failed', error: 'connectionFailed' });
      expect(player.getState()).toMatchObject({ status: 'failed', error: 'connectionFailed' });
    });

    // hostStore's status guard cannot be observed: before opening, the room is empty and the
    // reducer ignores every action; after closing, applyEvent drops every event.
    it('does nothing on host actions before the room is open or after it closes', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      const expectIgnored = (actions: readonly (keyof HostState)[]) => {
        const before = host.getState();
        before.arm();
        before.judge(before.room.opening, 'correct');
        before.endQuestion();
        before.endGame();
        before.startNewGame();
        for (const action of actions) (before[action] as () => void)();
        expect(host.getState()).toBe(before);
      };
      expectIgnored([]);
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.getState().arm();
      await settle(0);
      await winBuzz(host, ann);
      host.getState().closeRoom();
      expectIgnored(['closeRoom', 'close']);
    });
  });

  describe('lobby', () => {
    it('shows every joined player to every player', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');

      expect(ann.getState()).toMatchObject({ status: 'connected' });
      expect(ann.getState().playerId).not.toBeNull();
      expect(host.getState().room.players.map((player) => player.name)).toEqual(['Ann', 'Bob']);
      expect(ann.getState().room?.players.map((player) => player.name)).toEqual(['Ann', 'Bob']);
      expect(bob.getState().room?.players.map((player) => player.name)).toEqual(['Ann', 'Bob']);
    });

    it('rejects a duplicate name and lets the player retry with another name', async () => {
      const network = createFakeNetwork();
      openHost(network);
      await settle(0);
      await enter(network, 'Ann');
      const bob = playerStore(network);

      await bob.getState().join(CODE, 'ann');
      await settle(10);
      expect(bob.getState()).toMatchObject({
        status: 'idle',
        joinError: 'nameTaken',
        playerId: null,
        room: null,
      });

      await bob.getState().join(CODE, 'Bobby');
      await settle(10);
      expect(bob.getState()).toMatchObject({ status: 'connected', joinError: null });
      expect(bob.getState().room?.players.map((player) => player.name)).toEqual(['Ann', 'Bobby']);
    });

    it('fails with roomNotFound for a code nobody hosts', async () => {
      const network = createFakeNetwork();
      openHost(network);
      await settle(0);
      const player = playerStore(network);
      await player.getState().join(WRONG_CODE, 'Ann');
      expect(player.getState()).toMatchObject({ status: 'failed', error: 'roomNotFound' });
    });

    it('ignores join while connected', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const idBefore = ann.getState().playerId;

      await ann.getState().join(CODE, 'Other');
      await settle(10);
      expect(ann.getState()).toMatchObject({ status: 'connected', playerId: idBefore });
      expect(host.getState().room.players.map((player) => player.name)).toEqual(['Ann']);
    });

    it('marks a player who leaves as away and keeps the seat', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');

      ann.getState().close();
      await settle(10);
      const seats = (room: RoomState | null | undefined) =>
        room?.players.map((player) => [player.name, player.presence]);
      const expected = [
        ['Ann', 'away'],
        ['Bob', 'connected'],
      ];
      expect(seats(host.getState().room)).toEqual(expected);
      expect(seats(bob.getState().room)).toEqual(expected);
    });

    it('goes hostGone when the host closes and keeps the last room', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.getState().close();
      await settle(10);
      expect(ann.getState().status).toBe('hostGone');
      expect(ann.getState().room?.players.map((player) => player.name)).toEqual(['Ann']);
    });

    it('keeps the room-closed status when the connection then ends', async () => {
      const network = createFakeNetwork();
      const hostTransport = expectOk(await network.createTransport().host(CODE));
      hostTransport.onMessage((peer, message) => {
        if (message.type !== 'join') return;
        hostTransport.send(peer, { type: 'joinAccepted', playerId: 'p1' as PlayerId });
        hostTransport.send(peer, { type: 'roomClosed' });
      });
      const ann = playerStore(network);
      await ann.getState().join(CODE, 'Ann');
      await settle(10);
      expect(ann.getState().status).toBe('roomClosed');
      hostTransport.close();
      await settle(10);
      expect(ann.getState().status).toBe('roomClosed');
    });

    it('fails with connectionFailed when no join reply arrives in time', async () => {
      const network = createFakeNetwork();
      expectOk(await network.createTransport().host(CODE));
      const player = playerStore(network);

      await player.getState().join(CODE, 'Ann');
      expect(player.getState().status).toBe('connecting');
      await settle(JOIN_REPLY_TIMEOUT_MS - 1);
      expect(player.getState().status).toBe('connecting');
      await settle(1);
      expect(player.getState()).toMatchObject({ status: 'failed', error: 'connectionFailed' });
    });

    it('ignores a pending join after close and closes its transport', async () => {
      const network = createFakeNetwork();
      const events: string[] = [];
      const hostTransport = expectOk(await network.createTransport().host(CODE));
      hostTransport.onPeerConnected(() => events.push('connected'));
      hostTransport.onPeerDisconnected(() => events.push('disconnected'));
      hostTransport.onMessage((_peer, message) => events.push(message.type));

      const player = playerStore(network);
      const joining = player.getState().join(CODE, 'Ann');
      player.getState().close();
      await joining;
      await settle(100);

      expect(player.getState()).toMatchObject({ status: 'idle', playerId: null, room: null });
      expect(events).toEqual(['connected', 'disconnected']);
    });

    it('keeps a joined player connected past the join reply timeout', async () => {
      const network = createFakeNetwork();
      openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      await settle(30_000);
      expect(ann.getState()).toMatchObject({ status: 'connected' });
    });

    it('closes the connection after a rejected join so the host sees the peer leave', async () => {
      const network = createFakeNetwork();
      const hostTransport = expectOk(await network.createTransport().host(CODE));
      const events: string[] = [];
      hostTransport.onPeerDisconnected(() => {
        events.push('disconnected');
      });
      hostTransport.onMessage((peer) => {
        hostTransport.send(peer, { type: 'joinRejected', reason: 'nameTaken' });
      });

      const player = playerStore(network);
      await player.getState().join(CODE, 'Ann');
      await settle(10);
      expect(player.getState()).toMatchObject({ status: 'idle', joinError: 'nameTaken' });
      expect(events).toEqual(['disconnected']);
    });

    it('closes the connection after a join timeout so the host sees the peer leave', async () => {
      const network = createFakeNetwork();
      const hostTransport = expectOk(await network.createTransport().host(CODE));
      const events: string[] = [];
      hostTransport.onPeerDisconnected(() => {
        events.push('disconnected');
      });

      const player = playerStore(network);
      await player.getState().join(CODE, 'Ann');
      await settle(JOIN_REPLY_TIMEOUT_MS + 10);
      expect(player.getState()).toMatchObject({ status: 'failed', error: 'connectionFailed' });
      expect(events).toEqual(['disconnected']);
    });

    it('fails with connectionFailed when the connection drops while connecting', async () => {
      const network = createFakeNetwork();
      const hostTransport = expectOk(await network.createTransport().host(CODE));
      const player = playerStore(network);
      await player.getState().join(CODE, 'Ann');
      expect(player.getState().status).toBe('connecting');

      hostTransport.close();
      await settle(10);
      expect(player.getState()).toMatchObject({ status: 'failed', error: 'connectionFailed' });
    });

    it('gives each player a different id from the default generator', async () => {
      const network = createFakeNetwork();
      createHostStore({ transport: network.createTransport(), clock: deviceClock(0), code: CODE });
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      expect(ann.getState().playerId).not.toBeNull();
      expect(bob.getState().playerId).not.toBeNull();
      expect(bob.getState().playerId).not.toBe(ann.getState().playerId);
    });

    it('closes the player transport when the host goes away', async () => {
      const handlers: { message?: (message: HostMessage) => void; disconnected?: () => void } = {};
      const close = vi.fn();
      const connection: PlayerTransport = {
        send(message) {
          if (message.type !== 'join') return;
          handlers.message?.({ type: 'joinAccepted', playerId: 'p1' as PlayerId });
        },
        onMessage: (handler) => {
          handlers.message = handler;
          return () => undefined;
        },
        onDisconnected: (handler) => {
          handlers.disconnected = handler;
          return () => undefined;
        },
        close,
      };
      const player = createPlayerStore({
        transport: { host: async () => err('roomNotFound'), join: async () => ok(connection) },
        clock: deviceClock(0),
      });
      await player.getState().join(CODE, 'Ann');
      expect(player.getState().status).toBe('connected');

      handlers.disconnected?.();
      expect(player.getState().status).toBe('hostGone');
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('clears the last join error when closed', async () => {
      const network = createFakeNetwork();
      openHost(network);
      await settle(0);
      await enter(network, 'Ann');
      const player = playerStore(network);

      await player.getState().join(CODE, 'ann');
      await settle(10);
      expect(player.getState().joinError).toBe('nameTaken');
      player.getState().close();
      expect(player.getState()).toMatchObject({ status: 'idle', joinError: null, error: null });

      await player.getState().join(WRONG_CODE, 'Bo');
      expect(player.getState().error).toBe('roomNotFound');
      player.getState().close();
      expect(player.getState()).toMatchObject({ error: null, joinError: null });
    });
  });

  describe('buzzing', () => {
    it('shows an arm to players', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.getState().arm();
      await settle(10);
      expect(ann.getState().room?.phase).toBe('armed');
    });

    it('drops a buzz while the room is idle', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      ann.getState().buzz();
      await settle(500);
      expect(host.getState().room).toMatchObject({ phase: 'idle' });
    });

    it('locks after 150 ms and not before', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.getState().arm();
      await settle(0);
      ann.getState().buzz();

      await settle(149);
      expect(host.getState().room).toMatchObject({ phase: 'armed' });
      await settle(1);
      expect(host.getState().room).toMatchObject({ phase: 'locked', winnerId: 'player-1' });
    });

    it('does not extend the window for a second buzz inside it', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      host.getState().arm();
      await settle(0);
      ann.getState().buzz();
      await settle(100);
      bob.getState().buzz();

      await settle(49);
      expect(host.getState().room).toMatchObject({ phase: 'armed' });
      await settle(1);
      expect(host.getState().room).toMatchObject({ phase: 'locked', winnerId: 'player-1' });
    });

    it('leaves no stale timer when reset during the window', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.getState().arm();
      await settle(0);
      ann.getState().buzz();
      await settle(10);
      host.getState().endQuestion();
      host.getState().arm();
      await settle(100);
      ann.getState().buzz();

      await settle(149);
      expect(host.getState().room).toMatchObject({ phase: 'armed' });
      await settle(1);
      expect(host.getState().room).toMatchObject({ phase: 'locked', winnerId: 'player-1' });
    });

    it('gives a full window to the next buzz when the only candidate leaves', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      host.getState().arm();
      await settle(0);
      ann.getState().buzz();
      await settle(50);
      ann.getState().close();
      await settle(10);
      host.getState().removePlayer(idOf(host, 'Ann'));
      bob.getState().buzz();

      await settle(149);
      expect(host.getState().room).toMatchObject({ phase: 'armed' });
      await settle(1);
      expect(host.getState().room).toMatchObject({ phase: 'locked', winnerId: 'player-2' });
    });

    it('breaks an exact tie by the lowest player id', async () => {
      const network = createFakeNetwork();
      const host = openHost(network, idsInOrder('zed', 'alpha'));
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      host.getState().arm();
      await settle(0);
      ann.getState().buzz();
      bob.getState().buzz();
      await settle(150);
      expect(host.getState().room).toMatchObject({ phase: 'locked', winnerId: 'alpha' });
      expect(bob.getState().playerId).toBe('alpha');
    });

    it('awards the earlier press even when it arrives later', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const slow = await enter(network, 'Slow', 120, 5_000);
      const fast = await enter(network, 'Fast', 5, -3_000);
      host.getState().arm();
      await settle(200);
      expect(slow.getState().room?.phase).toBe('armed');

      slow.getState().buzz();
      await settle(20);
      fast.getState().buzz();
      await settle(500);

      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: slow.getState().playerId,
      });
    });

    it('awards the earlier press from the fast device when it arrives first', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const slow = await enter(network, 'Slow', 120, 5_000);
      const fast = await enter(network, 'Fast', 5, -3_000);
      host.getState().arm();
      await settle(200);

      fast.getState().buzz();
      await settle(20);
      slow.getState().buzz();
      await settle(500);

      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: fast.getState().playerId,
      });
    });

    it('drops a buzz from a connected peer that never joined', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      await enter(network, 'Ann');
      const raw = await rawPlayer(network);
      await settle(10);
      host.getState().arm();
      raw.transport.send({ type: 'buzz', clientAt: Date.now(), opening: openingOf(host) });
      await settle(500);
      expect(host.getState().room).toMatchObject({ phase: 'armed', candidates: [] });
    });

    it('does not let a backdated buzz beat an honest earlier press', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const raw = await pongingPlayer(network, 'Raw');
      await settle(10);
      const armedAt = Date.now();
      host.getState().arm();
      await settle(4_900);
      ann.getState().buzz();
      await settle(120);
      raw.transport.send({ type: 'buzz', clientAt: Date.now() - 5_000, opening: openingOf(host) });
      await settle(50);
      expect(armedAt).toBeLessThan(Date.now() - 5_000);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: ann.getState().playerId,
      });
    });

    it('stores a buzz stamped in the future no later than its receive time', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const raw = await pongingPlayer(network, 'Raw');
      await settle(10);
      host.getState().arm();
      const sentAt = Date.now();
      raw.transport.send({
        type: 'buzz',
        clientAt: sentAt + 1_000_000_000,
        opening: openingOf(host),
      });
      await settle(10);
      expect(host.getState().room).toMatchObject({
        phase: 'armed',
        candidates: [{ correctedAt: sentAt }],
      });
    });

    it('sends rivals nothing when a player presses, and hides the time from the presser', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const raw = await pongingPlayer(network, 'Raw');
      await settle(10);
      const armedAt = Date.now();
      host.getState().arm();
      await settle(20);
      const messagesBefore = raw.received.length;
      ann.getState().buzz();
      await settle(10);

      expect(raw.received.length).toBe(messagesBefore);
      expect(raw.received.filter((message) => message.type === 'snapshot').at(-1)).toMatchObject({
        type: 'snapshot',
        state: { phase: 'armed', armedAt, candidates: [] },
      });
      expect(ann.getState().room).toMatchObject({
        phase: 'armed',
        armedAt,
        candidates: [{ playerId: ann.getState().playerId, correctedAt: armedAt }],
      });
      expect(host.getState().room).toMatchObject({
        candidates: [{ correctedAt: armedAt + 20 }],
      });
    });

    it('sends the presser exactly one snapshot for their press', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      await enter(network, 'Ann');
      const raw = await pongingPlayer(network, 'Raw');
      await settle(10);
      host.getState().arm();
      await settle(10);
      const before = countOf(raw.received, 'snapshot');
      raw.transport.send({ type: 'buzz', clientAt: Date.now(), opening: openingOf(host) });
      await settle(10);
      expect(countOf(raw.received, 'snapshot')).toBe(before + 1);
    });

    it('sends a player who joins during a round one snapshot without the rival press', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.getState().arm();
      await settle(0);
      ann.getState().buzz();
      await settle(10);
      const late = await rawPlayer(network, 'Late');
      await settle(10);
      const snapshots = late.received.filter((message) => message.type === 'snapshot');
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0]).toMatchObject({ state: { phase: 'armed', candidates: [] } });
    });

    it('beats a client that answers every new armed snapshot with a buzz stamped at arming', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann', 10);
      let reacting = false;
      let reactions = 0;
      await scriptedClient(network, 'Cheat', {
        delayMs: 10,
        answer: (message, transport) => {
          answerPing(message, transport);
          if (!reacting || message.type !== 'snapshot' || message.state.phase !== 'armed') return;
          reactions += 1;
          transport.send({
            type: 'buzz',
            clientAt: message.state.armedAt,
            opening: message.state.opening,
          });
        },
      });
      await settle(3_000);
      host.getState().arm();
      await settle(1_000);
      reacting = true;
      ann.getState().buzz();
      await settle(500);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: ann.getState().playerId,
      });
      expect(reactions).toBe(0);
    });

    it('beats a client that holds every pong to earn a larger backdating allowance', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann', 300);
      const holdMs = 4_000;
      const cheat = await scriptedClient(network, 'Cheat', {
        answer: (message, transport) => {
          setTimeout(() => {
            answerPing(message, transport, -holdMs / 2);
          }, holdMs);
        },
      });
      await settle(30_000);
      host.getState().arm();
      await settle(3_000);

      ann.getState().buzz();
      await settle(420);
      cheat.transport.send({
        type: 'buzz',
        clientAt: Date.now() - 1_500,
        opening: openingOf(host),
      });
      await settle(10);
      expect(candidatesOf(host)).toHaveLength(2);
      await settle(200);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: ann.getState().playerId,
      });
    });

    it('beats a client that holds only some pongs and backdates its buzz', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann', 300);
      const holdMs = 1_900;
      let pings = 0;
      const cheat = await scriptedClient(network, 'Cheat', {
        answer: (message, transport) => {
          if (message.type !== 'syncPing') return;
          pings += 1;
          if (pings % 2 === 0) {
            answerPing(message, transport);
            return;
          }
          setTimeout(() => {
            answerPing(message, transport, -holdMs / 2);
          }, holdMs);
        },
      });
      await settle(30_000);
      host.getState().arm();
      await settle(3_000);

      ann.getState().buzz();
      await settle(420);
      cheat.transport.send({
        type: 'buzz',
        clientAt: Date.now() - 1_500,
        opening: openingOf(host),
      });
      await settle(10);
      expect(candidatesOf(host)).toHaveLength(2);
      await settle(200);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: ann.getState().playerId,
      });
    });

    it('orders two presses by their quickest samples when most samples are lopsided', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const quick = { up: 10, down: 10 };
      const slowUp = { up: 110, down: 10 };
      const slowDown = { up: 10, down: 110 };
      const annSkew = 5_000;
      const bobSkew = -3_000;
      const ann = await jitteryClient(network, 'Ann', annSkew, [
        slowUp,
        quick,
        slowUp,
        quick,
        slowUp,
        quick,
        slowUp,
      ]);
      const bob = await jitteryClient(network, 'Bob', bobSkew, [
        slowDown,
        slowDown,
        quick,
        quick,
        slowDown,
        quick,
        slowDown,
      ]);
      await settle(3_000);
      const { players } = host.getState().room;
      const annId = players.find((player) => player.name === 'Ann')?.id;
      const bobId = players.find((player) => player.name === 'Bob')?.id;
      expect(countOf(ann.received, 'syncPing')).toBe(7);
      expect(countOf(bob.received, 'syncPing')).toBe(7);
      host.getState().arm();
      await settle(500);

      const annPressedAt = Date.now();
      ann.transport.send({
        type: 'buzz',
        clientAt: annPressedAt + annSkew,
        opening: openingOf(host),
      });
      await settle(40);
      bob.transport.send({
        type: 'buzz',
        clientAt: Date.now() + bobSkew,
        opening: openingOf(host),
      });
      await settle(120);
      expect(candidatesOf(host)).toEqual([
        { playerId: bobId, correctedAt: annPressedAt + 40 },
        { playerId: annId, correctedAt: annPressedAt },
      ]);
      await settle(100);
      expect(host.getState().room).toMatchObject({ phase: 'locked', winnerId: annId });
    });

    it('ignores sync samples slower than 2 s when better ones exist', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      let pings = 0;
      const raw = await scriptedClient(network, 'Raw', {
        answer: (message, transport) => {
          if (message.type !== 'syncPing') return;
          pings += 1;
          const holdMs = pings <= 3 ? 0 : 3_000;
          setTimeout(() => {
            answerPing(message, transport);
          }, holdMs);
        },
      });
      await settle(12_500);
      host.getState().arm();
      await settle(200);
      const pressedAt = Date.now();
      raw.transport.send({ type: 'buzz', clientAt: pressedAt, opening: openingOf(host) });
      await settle(10);
      expect(pings).toBeGreaterThanOrEqual(7);
      const [candidate] = candidatesOf(host);
      expect(Math.abs((candidate?.correctedAt ?? 0) - pressedAt)).toBeLessThanOrEqual(2);
    });

    it('credits the round trip: a press on a 140 ms link beats one made 30 ms later', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const slow = await enter(network, 'Slow', 140);
      const fast = await enter(network, 'Fast');
      host.getState().arm();
      await settle(500);
      slow.getState().buzz();
      await settle(30);
      fast.getState().buzz();
      await settle(300);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: slow.getState().playerId,
      });
    });

    it('credits the margin: a press delayed by a sudden spike beats one made 30 ms later', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const spiky = createPlayerStore({
        transport: network.createTransport({ peerId: 'spiky', delayMs: 5 }),
        clock: deviceClock(0),
      });
      await spiky.getState().join(CODE, 'Spiky');
      const fast = await enter(network, 'Fast');
      host.getState().arm();
      await settle(500);
      network.setDelay('spiky', 100);
      spiky.getState().buzz();
      await settle(30);
      fast.getState().buzz();
      await settle(300);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: spiky.getState().playerId,
      });
    });

    it('limits a backdated buzz to about the margin on an instant link', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const raw = await pongingPlayer(network, 'Raw');
      await settle(10);
      host.getState().arm();
      await settle(1_000);
      const sentAt = Date.now();
      raw.transport.send({ type: 'buzz', clientAt: sentAt - 900, opening: openingOf(host) });
      await settle(10);
      const [candidate] = candidatesOf(host);
      expect(Math.abs((candidate?.correctedAt ?? 0) - (sentAt - 100))).toBeLessThanOrEqual(5);
    });

    it('still counts a buzz when the host clock steps back while armed', async () => {
      const network = createFakeNetwork();
      let hostSkew = 0;
      const host = createHostStore({
        transport: network.createTransport(),
        clock: () => Date.now() + hostSkew,
        code: CODE,
      });
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.getState().arm();
      await settle(100);
      hostSkew = -2_000;
      ann.getState().buzz();
      await settle(200);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: ann.getState().playerId,
      });
    });

    it.each([
      { delayMs: 50, armAfterMs: 20 },
      { delayMs: 600, armAfterMs: 100 },
    ])(
      'drops a buzz pressed $armAfterMs ms before arming on a $delayMs ms link',
      async ({ delayMs, armAfterMs }) => {
        const network = createFakeNetwork();
        const host = openHost(network);
        await settle(0);
        const ann = await enter(network, 'Ann', delayMs);
        await settle(10_000);
        ann.getState().buzz();
        await settle(armAfterMs);
        host.getState().arm();
        await settle(1_000);
        expect(host.getState().room).toMatchObject({ phase: 'armed', candidates: [] });
      },
    );

    it.each([
      { delayMs: 50, armAfterMs: 20 },
      { delayMs: 600, armAfterMs: 100 },
    ])(
      'drops a press from $armAfterMs ms before arming that guesses the opening on a $delayMs ms link',
      async ({ delayMs, armAfterMs }) => {
        const network = createFakeNetwork();
        const host = openHost(network);
        await settle(0);
        const raw = await scriptedClient(network, 'Raw', { delayMs, answer: answerPing });
        await settle(10_000);
        raw.transport.send({ type: 'buzz', clientAt: Date.now(), opening: openingOf(host) + 1 });
        await settle(armAfterMs);
        host.getState().arm();
        await settle(1_000);
        expect(host.getState().room).toMatchObject({ phase: 'armed', candidates: [] });
      },
    );

    it('drops a press from opening 1 that stalls until opening 2, though its time fits', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = createPlayerStore({
        transport: network.createTransport({ peerId: 'ann', delayMs: 5 }),
        clock: deviceClock(0),
      });
      await ann.getState().join(CODE, 'Ann');
      const bob = await enter(network, 'Bob');
      host.getState().arm();
      await settle(100);

      network.setDelay('ann', { up: 5_000, down: 5 });
      ann.getState().buzz();
      await settle(100);
      host.getState().endQuestion();
      host.getState().arm();
      const rearmedAt = Date.now();
      network.setDelay('ann', 5);
      await settle(4_890);
      expect(candidatesOf(host)).toEqual([]);
      await settle(20);
      // Clamping moves the press to within a round trip and margin of now, inside opening 2.
      expect(Date.now() - rearmedAt).toBeGreaterThan(1_000);
      expect(host.getState().room).toMatchObject({ phase: 'armed', opening: 2, candidates: [] });

      bob.getState().buzz();
      await settle(200);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        opening: 2,
        winnerId: bob.getState().playerId,
      });
    });

    it('counts a new press in opening 2 from a player who pressed in opening 1', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann', 5);
      host.getState().arm();
      await settle(20);
      ann.getState().buzz();
      await settle(20);
      host.getState().endQuestion();
      host.getState().arm();
      await settle(20);
      expect(candidatesOf(host)).toEqual([]);
      ann.getState().buzz();
      await settle(200);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        opening: 2,
        winnerId: ann.getState().playerId,
      });
    });

    it('sends rivals nothing when a player presses in the second opening', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const raw = await pongingPlayer(network, 'Raw');
      await settle(10);
      host.getState().arm();
      await settle(0);
      ann.getState().buzz();
      await settle(200);
      host.getState().endQuestion();
      host.getState().arm();
      await settle(20);
      const messagesBefore = raw.received.length;
      ann.getState().buzz();
      await settle(10);

      expect(candidatesOf(host)).toHaveLength(1);
      expect(raw.received.length).toBe(messagesBefore);
      await settle(150);
      expect(raw.received.at(-1)).toMatchObject({ state: { phase: 'locked', opening: 2 } });
    });

    it('drops the buzz of a player who joined during the question, then lets them play', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      await enter(network, 'Ann');
      host.getState().arm();
      const late = await enter(network, 'Late');
      late.getState().buzz();
      await settle(200);
      expect(host.getState().room).toMatchObject({ phase: 'armed', candidates: [] });

      host.getState().endQuestion();
      host.getState().arm();
      await settle(10);
      late.getState().buzz();
      await settle(200);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: late.getState().playerId,
      });
    });

    it('returns to idle when the last player leaves an armed room', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.getState().arm();
      ann.getState().close();
      await settle(10);
      host.getState().removePlayer(idOf(host, 'Ann'));
      expect(host.getState().room).toMatchObject({ phase: 'idle', players: [] });
    });

    it('sends each press with the opening the player sees', async () => {
      const network = createFakeNetwork();
      const hostTransport = expectOk(await network.createTransport().host(CODE));
      const buzzes: PlayerMessage[] = [];
      hostTransport.onMessage((peer, message) => {
        if (message.type === 'buzz') buzzes.push(message);
        if (message.type !== 'join') return;
        hostTransport.send(peer, { type: 'joinAccepted', playerId: 'p1' as PlayerId });
      });
      const ann = playerStore(network);
      await ann.getState().join(CODE, 'Ann');
      await settle(10);
      ann.getState().buzz();
      await settle(10);
      expect(ann.getState()).toMatchObject({ status: 'connected', room: null });
      expect(buzzes).toEqual([]);

      const player = { id: 'p1' as PlayerId, name: 'Ann' };
      const joined = reduceRoom(createRoom(CODE), { type: 'playerJoined', player });
      const state = reduceRoom(joined, { type: 'armed', at: 0 });
      expect(state.phase).toBe('armed');
      hostTransport.broadcast({ type: 'snapshot', state: { ...state, opening: 7 } });
      await settle(10);
      ann.getState().buzz();
      await settle(10);
      expect(buzzes).toEqual([{ type: 'buzz', clientAt: Date.now() - 10, opening: 7 }]);
    });

    it('drops a buzz from a player who has not answered a sync ping', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const raw = await rawPlayer(network, 'Raw');
      await settle(10);
      host.getState().arm();
      raw.transport.send({ type: 'buzz', clientAt: Date.now(), opening: openingOf(host) });
      await settle(500);
      expect(host.getState().room).toMatchObject({ phase: 'armed', candidates: [] });
    });

    it('does not let one outlier sync sample change who wins a close race', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const bob = playerStore(network);
      await bob.getState().join(CODE, 'Bob');
      await settle(10);
      const ann = createPlayerStore({
        transport: network.createTransport({ peerId: 'ann', delayMs: 100 }),
        clock: deviceClock(0),
      });
      await ann.getState().join(CODE, 'Ann');
      await settle(1_350);
      network.setDelay('ann', { up: 400, down: 100 });
      await settle(500);
      network.setDelay('ann', 100);

      host.getState().arm();
      await settle(100);
      ann.getState().buzz();
      await settle(40);
      bob.getState().buzz();
      await settle(200);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: ann.getState().playerId,
      });
    });

    it('keeps correcting a player clock that steps after joining', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const bob = await enter(network, 'Bob');
      let annSkew = 0;
      const ann = createPlayerStore({
        transport: network.createTransport(),
        clock: () => Date.now() + annSkew,
      });
      await ann.getState().join(CODE, 'Ann');
      await settle(3_000);
      annSkew = -500;
      await settle(25_000);

      host.getState().arm();
      await settle(550);
      bob.getState().buzz();
      await settle(50);
      ann.getState().buzz();
      await settle(200);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: bob.getState().playerId,
      });
    });

    it('recovers from a stepped player clock at the next periodic ping', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const bob = await enter(network, 'Bob');
      let annSkew = 0;
      const ann = createPlayerStore({
        transport: network.createTransport({ delayMs: 10 }),
        clock: () => Date.now() + annSkew,
      });
      await ann.getState().join(CODE, 'Ann');
      await settle(3_000);
      annSkew = -500;
      await settle(SYNC_INTERVAL_MS + 100);

      host.getState().arm();
      await settle(1_000);
      bob.getState().buzz();
      await settle(80);
      ann.getState().buzz();
      await settle(200);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: bob.getState().playerId,
      });
    });

    it('stops the buzz window when the host closes', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.getState().arm();
      await settle(0);
      ann.getState().buzz();
      await settle(10);

      host.getState().close();
      const closedRoom = host.getState().room;
      await settle(500);
      expect(host.getState().room).toBe(closedRoom);
    });
  });

  describe('judged game', () => {
    it('plays a full game with three players to game over, then a second game', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob', 20, 4_000);
      const cat = await enter(network, 'Cat', 40, -4_000);
      const everyone = [ann, bob, cat];
      const actions = host.getState();

      actions.endGame();
      expect(host.getState().room.phase).toBe('idle');

      actions.arm();
      await settle(100);
      await winBuzz(host, ann);
      actions.judge(1, 'correct');
      await settle(100);
      for (const player of everyone) {
        expect(player.getState().room).toMatchObject({
          phase: 'idle',
          lastJudgment: { playerId: ann.getState().playerId, verdict: 'correct', points: 1 },
        });
        expect(scoresOf(player.getState().room)).toEqual({ Ann: 1, Bob: 0, Cat: 0 });
      }

      actions.arm();
      await settle(100);
      await answerWrongly(host, ann);
      await settle(100);
      await winBuzz(host, bob);
      actions.judge(3, 'correct');

      actions.arm();
      await settle(100);
      actions.endQuestion();
      expect(host.getState().room.phase).toBe('idle');

      actions.arm();
      await settle(100);
      await winBuzz(host, bob);
      actions.judge(5, 'correct');
      actions.endGame();
      await settle(100);
      for (const player of everyone) {
        expect(player.getState().room).toMatchObject({
          phase: 'over',
          standings: [
            { name: 'Ann', score: 1 },
            { name: 'Bob', score: 2 },
            { name: 'Cat', score: 0 },
          ],
        });
      }
      actions.arm();
      expect(host.getState().room.phase).toBe('over');

      actions.startNewGame();
      await settle(100);
      for (const player of everyone) {
        expect(player.getState().room).toMatchObject({ phase: 'idle', started: false, opening: 5 });
        expect(scoresOf(player.getState().room)).toEqual({ Ann: 0, Bob: 0, Cat: 0 });
      }

      actions.arm();
      await settle(100);
      await winBuzz(host, cat);
      actions.judge(6, 'correct');
      actions.endGame();
      await settle(100);
      expect(ann.getState().room).toMatchObject({
        phase: 'over',
        standings: [
          { name: 'Ann', score: 0 },
          { name: 'Bob', score: 0 },
          { name: 'Cat', score: 1 },
        ],
      });
    });

    it('re-opens for the others after an incorrect answer, stamped with the host clock', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      host.getState().arm();
      await settle(0);
      await winBuzz(host, ann);
      await settle(5_000);
      const judgedAt = Date.now();
      host.getState().judge(1, 'incorrect');
      await settle(10);

      for (const store of [host, ann, bob]) {
        expect(store.getState().room).toMatchObject({
          phase: 'armed',
          opening: 2,
          armedAt: judgedAt,
          candidates: [],
          barred: [{ playerId: ann.getState().playerId, reason: 'incorrect' }],
        });
      }
      ann.getState().buzz();
      await settle(BUZZ_WINDOW_MS + 50);
      expect(host.getState().room.phase).toBe('armed');
      await winBuzz(host, bob);
      host.getState().judge(2, 'incorrect');
      expect(host.getState().room).toMatchObject({ phase: 'idle', opening: 2 });
      expect(scoresOf(host.getState().room)).toEqual({ Ann: 0, Bob: 0 });
    });

    it('carries no press over a re-open, not even one made just behind the winner', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      host.getState().arm();
      await settle(0);
      ann.getState().buzz();
      await settle(10);
      bob.getState().buzz();
      await settle(BUZZ_WINDOW_MS);
      host.getState().judge(1, 'incorrect');
      await settle(1_000);
      expect(host.getState().room).toMatchObject({ phase: 'armed', opening: 2, candidates: [] });
      await winBuzz(host, bob);
    });

    it('never counts a press from opening 1 that stalls past a judged re-open', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      const cat = createPlayerStore({
        transport: network.createTransport({ peerId: 'cat', delayMs: 5 }),
        clock: deviceClock(0),
      });
      await cat.getState().join(CODE, 'Cat');
      await settle(3_000);
      host.getState().arm();
      await settle(100);
      network.setDelay('cat', { up: 4_000, down: 5 });
      cat.getState().buzz();
      network.setDelay('cat', 5);
      await answerWrongly(host, ann);
      const { room } = host.getState();
      const reopenedAt = room.phase === 'armed' ? room.armedAt : Number.NaN;

      await settle(4_000);
      // A clamped time would be inside opening 2, so only the opening number can refuse it.
      expect(Date.now() - (2 * 5 + BUZZ_LATENCY_MARGIN_MS)).toBeGreaterThan(reopenedAt);
      expect(host.getState().room).toMatchObject({ phase: 'armed', opening: 2, candidates: [] });
      await winBuzz(host, bob);
    });

    it('gives a client that lies about the opening no more than the clamp limit', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      const liar = await scriptedClient(network, 'Liar', {
        peerId: 'liar',
        delayMs: 5,
        answer: answerPing,
      });
      await settle(3_000);
      host.getState().arm();
      await settle(100);
      network.setDelay('liar', { up: 4_000, down: 5 });
      liar.transport.send({ type: 'buzz', clientAt: Date.now(), opening: 2 });
      const arrivesAt = Date.now() + 4_000;
      network.setDelay('liar', 5);
      await answerWrongly(host, ann);

      const limit = 2 * 5 + BUZZ_LATENCY_MARGIN_MS;
      await settle(arrivesAt - limit - 10 - Date.now());
      bob.getState().buzz();
      await settle(limit + 10);
      expect(candidatesOf(host)).toEqual([
        { playerId: idOf(host, 'Bob'), correctedAt: arrivesAt - limit - 10 },
        { playerId: idOf(host, 'Liar'), correctedAt: arrivesAt - limit },
      ]);
      await settle(BUZZ_WINDOW_MS);
      expect(host.getState().room).toMatchObject({ winnerId: idOf(host, 'Bob') });
    });

    it('drops a lying press that arrives too soon after the re-open to be moved into it', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const liar = await pongingPlayer(network, 'Liar');
      await settle(3_000);
      host.getState().arm();
      await settle(0);
      const pressedAt = Date.now();
      await answerWrongly(host, ann);
      liar.transport.send({ type: 'buzz', clientAt: pressedAt, opening: 2 });
      await settle(10);
      expect(host.getState().room).toMatchObject({ phase: 'armed', opening: 2, candidates: [] });
    });

    it('tells nobody else about a press after a re-open', async () => {
      const playSecondOpening = async (bobPresses: boolean) => {
        const network = createFakeNetwork();
        const host = openHost(network);
        await settle(0);
        const ann = await enter(network, 'Ann');
        const bob = await enter(network, 'Bob');
        const cat = await pongingPlayer(network, 'Cat');
        const wrong = await pongingPlayer(network, 'Wrong');
        await settle(3_000);
        host.getState().arm();
        await settle(10);
        await answerWrongly(host, ann);
        wrong.transport.send({ type: 'buzz', clientAt: Date.now(), opening: openingOf(host) });
        await settle(BUZZ_WINDOW_MS + 10);
        host.getState().judge(2, 'incorrect');
        await settle(10);
        const before = [cat, wrong].map(({ received }) => received.length);
        if (bobPresses) bob.getState().buzz();
        await settle(BUZZ_WINDOW_MS - 10);
        expect(candidatesOf(host)).toHaveLength(bobPresses ? 1 : 0);
        expect(host.getState().room).toMatchObject({ phase: 'armed', opening: 3 });
        return [cat, wrong].map(({ received }, index) => ({
          total: received.length,
          fresh: received.slice(before[index]),
        }));
      };

      const pressed = await playSecondOpening(true);
      const quiet = await playSecondOpening(false);
      expect(pressed.map(({ fresh }) => fresh)).toEqual([[], []]);
      expect(pressed.map(({ total }) => total)).toEqual(quiet.map(({ total }) => total));
    });

    it('drops the buzz of a barred scripted client, also after it leaves and rejoins', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const bob = await enter(network, 'Bob');
      const cheat = await pongingPlayer(network, 'Cheat');
      await settle(3_000);
      host.getState().arm();
      await settle(0);
      const press = (client: RawPlayer) => {
        client.transport.send({ type: 'buzz', clientAt: Date.now(), opening: openingOf(host) });
      };
      press(cheat);
      await settle(BUZZ_WINDOW_MS + 10);
      expect(host.getState().room).toMatchObject({ winnerId: idOf(host, 'Cheat') });
      host.getState().judge(1, 'incorrect');
      await settle(200);
      press(cheat);
      await settle(BUZZ_WINDOW_MS + 10);
      expect(host.getState().room).toMatchObject({ phase: 'armed', opening: 2, candidates: [] });

      const cheatId = idOf(host, 'Cheat');
      cheat.transport.close();
      await settle(10);
      host.getState().removePlayer(cheatId);
      const returned = await pongingPlayer(network, 'Cheat');
      await settle(3_000);
      press(returned);
      await settle(BUZZ_WINDOW_MS + 10);
      expect(host.getState().room).toMatchObject({
        phase: 'armed',
        candidates: [],
        barred: [{ playerId: idOf(host, 'Cheat'), reason: 'joinedLate' }],
      });
      await winBuzz(host, bob);
    });

    it.each([
      { verdict: 'correct', scores: { Ann: 1, Bob: 0 }, phase: 'idle', opening: 1 },
      { verdict: 'incorrect', scores: { Ann: 0, Bob: 0 }, phase: 'armed', opening: 2 },
    ] as const)('applies a double $verdict once', async ({ verdict, scores, phase, opening }) => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const raw = await pongingPlayer(network, 'Bob');
      await settle(10);
      host.getState().arm();
      await settle(0);
      await winBuzz(host, ann);
      const before = countOf(raw.received, 'snapshot');
      host.getState().judge(1, verdict);
      host.getState().judge(1, verdict);
      await settle(10);
      expect(host.getState().room).toMatchObject({ phase, opening });
      expect(scoresOf(host.getState().room)).toEqual(scores);
      expect(countOf(raw.received, 'snapshot')).toBe(before + 1);
    });

    it('ignores a judgment for another opening, even when the next buzz has locked', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      host.getState().arm();
      await settle(0);
      await answerWrongly(host, ann);
      await winBuzz(host, bob);
      const locked = host.getState().room;
      for (const stale of [0, 1, 3]) {
        host.getState().judge(stale, 'incorrect');
        host.getState().judge(stale, 'correct');
      }
      expect(host.getState().room).toBe(locked);
    });

    it('ends the question without points when the winner leaves before the judgment', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      host.getState().arm();
      await settle(0);
      await winBuzz(host, ann);
      const annId = idOf(host, 'Ann');
      ann.getState().close();
      await settle(10);
      host.getState().removePlayer(annId);
      host.getState().judge(1, 'correct');
      await settle(10);
      expect(bob.getState().room).toMatchObject({ phase: 'idle', lastJudgment: null, barred: [] });
      expect(scoresOf(host.getState().room)).toEqual({ Bob: 0 });
    });

    it('ends the question when the last player who may buzz leaves', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      host.getState().arm();
      await settle(0);
      await answerWrongly(host, ann);
      bob.getState().buzz();
      await settle(10);
      const bobId = idOf(host, 'Bob');
      bob.getState().close();
      await settle(10);
      host.getState().removePlayer(bobId);
      await settle(10);
      // Kept so that the host can still undo the judgment.
      const { playerId } = ann.getState();
      expect(ann.getState().room).toMatchObject({
        phase: 'idle',
        barred: [{ playerId, reason: 'incorrect' }],
        lastJudgment: { playerId, verdict: 'incorrect' },
      });

      host.getState().arm();
      await settle(BUZZ_WINDOW_MS);
      expect(host.getState().room).toMatchObject({ phase: 'armed', opening: 3, barred: [] });
      await winBuzz(host, ann);
    });

    it('gives the first press after a re-open a full window', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      const cat = await enter(network, 'Cat');
      host.getState().arm();
      await settle(0);
      // Judging in the same moment the window closes is the tightest that two openings can get.
      const unsubscribe = host.subscribe((state) => {
        if (state.room.phase === 'locked') state.judge(state.room.opening, 'incorrect');
      });
      ann.getState().buzz();
      await settle(BUZZ_WINDOW_MS);
      unsubscribe();
      expect(host.getState().room).toMatchObject({ phase: 'armed', opening: 2, candidates: [] });
      await settle(100);
      bob.getState().buzz();
      await settle(100);
      cat.getState().buzz();
      await settle(BUZZ_WINDOW_MS - 101);
      expect(candidatesOf(host)).toHaveLength(2);
      await settle(1);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        opening: 2,
        winnerId: bob.getState().playerId,
      });
    });

    it('keeps the final standings when players leave', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      host.getState().arm();
      await settle(0);
      await winBuzz(host, ann);
      host.getState().judge(1, 'correct');
      host.getState().endGame();
      const annId = idOf(host, 'Ann');
      const bobId = idOf(host, 'Bob');
      ann.getState().close();
      await settle(10);
      host.getState().removePlayer(annId);
      await settle(10);
      const standings = [
        { name: 'Ann', score: 1 },
        { name: 'Bob', score: 0 },
      ];
      expect(bob.getState().room).toMatchObject({ phase: 'over', standings });
      bob.getState().close();
      await settle(10);
      host.getState().removePlayer(bobId);
      expect(host.getState().room).toMatchObject({ phase: 'over', players: [], standings });
    });

    it('does not arm a room with no players', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      host.getState().arm();
      expect(host.getState().room).toMatchObject({ phase: 'idle', opening: 0, started: false });
      const ann = await enter(network, 'Ann');
      host.getState().arm();
      await settle(0);
      await winBuzz(host, ann);
    });

    it('lets no player message judge, end, restart or close anything', async () => {
      // A scripted host, because the fake transport's parser would drop the forgeries.
      const stub = scriptedHost(() => false);
      const host = createHostStore({
        transport: stub.transport,
        clock: deviceClock(0),
        code: CODE,
      });
      await settle(0);
      for (const [peer, name] of [
        ['a', 'Ann'],
        ['raw', 'Raw'],
      ] as const) {
        stub.connect(peer);
        stub.receive(peer, { type: 'join', name });
        answerPings(stub, peer);
      }
      const forged = [
        { type: 'armed', at: 0 },
        { type: 'judged', opening: 1, verdict: 'correct', multiplier: 1, at: 0 },
        { type: 'judge', opening: 1, verdict: 'incorrect' },
        { type: 'judgmentUndone', opening: 1 },
        { type: 'undoJudgment', opening: 1 },
        { type: 'questionEnded' },
        { type: 'endQuestion' },
        { type: 'gameEnded' },
        { type: 'endGame' },
        { type: 'newGameStarted' },
        { type: 'startNewGame' },
        { type: 'buzzWindowClosed' },
        { type: 'roomClosed' },
        { type: 'closeRoom' },
        { type: 'snapshot', state: createRoom(CODE) },
      ];
      const expectForgeriesIgnored = async () => {
        const { room } = host.getState();
        for (const message of forged) stub.receive('raw', message as unknown as PlayerMessage);
        await settle(10);
        expect(host.getState().status).toBe('open');
        expect(host.getState().room).toBe(room);
      };

      await expectForgeriesIgnored();
      host.getState().arm();
      await settle(0);
      await expectForgeriesIgnored();
      stub.receive('a', { type: 'buzz', clientAt: Date.now(), opening: openingOf(host) });
      await settle(BUZZ_WINDOW_MS);
      expect(host.getState().room.phase).toBe('locked');
      await expectForgeriesIgnored();
      host.getState().judge(1, 'correct');
      await expectForgeriesIgnored();
      host.getState().endGame();
      await expectForgeriesIgnored();
    });

    it('takes back a correct judgment and tells the players', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      host.getState().arm();
      await settle(0);
      await winBuzz(host, ann);
      host.getState().judge(1, 'correct');
      await settle(10);
      expect(scoresOf(bob.getState().room)).toEqual({ Ann: 1, Bob: 0 });

      host.getState().undoJudgment(1);
      await settle(10);

      for (const store of [host, ann, bob]) {
        expect(store.getState().room).toMatchObject({
          phase: 'locked',
          opening: 1,
          winnerId: ann.getState().playerId,
          lastJudgment: null,
        });
        expect(scoresOf(store.getState().room)).toEqual({ Ann: 0, Bob: 0 });
      }
    });

    it('undoes a judgment after a real re-open and judges again with the new opening', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      const bob = await enter(network, 'Bob');
      host.getState().arm();
      await settle(0);
      await answerWrongly(host, ann);
      bob.getState().buzz();
      await settle(BUZZ_WINDOW_MS - 50);
      expect(candidatesOf(host)).toHaveLength(1);
      const reopened = host.getState().room;
      host.getState().undoJudgment(1);
      expect(host.getState().room).toBe(reopened);

      host.getState().undoJudgment(2);
      await settle(BUZZ_WINDOW_MS * 2);

      for (const store of [host, ann, bob]) {
        expect(store.getState().room).toMatchObject({
          phase: 'locked',
          opening: 2,
          winnerId: ann.getState().playerId,
          barred: [],
          lastJudgment: null,
        });
      }
      const locked = host.getState().room;
      host.getState().undoJudgment(2);
      host.getState().judge(1, 'correct');
      expect(host.getState().room).toBe(locked);
      host.getState().judge(2, 'correct');
      await settle(10);
      expect(scoresOf(bob.getState().room)).toEqual({ Ann: 1, Bob: 0 });
    });

    it('undoes nothing once the room is closed', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.getState().arm();
      await settle(0);
      await winBuzz(host, ann);
      host.getState().judge(1, 'correct');
      host.getState().closeRoom();
      const { room } = host.getState();
      host.getState().undoJudgment(1);
      expect(host.getState().room).toBe(room);
    });
  });

  describe('host options', () => {
    const WRONG_ENDS: RoomSettings = { rebuzzRule: 'wrongEndsQuestion' };

    function openHostWith(
      network: FakeNetwork,
      settings: RoomSettings = DEFAULT_ROOM_SETTINGS,
    ): HostStore {
      return createHostStore({
        transport: network.createTransport(),
        clock: deviceClock(0),
        code: CODE,
        createPlayerId: counterIds(),
        settings,
      });
    }

    it('opens the room with the settings it is given, and players see them', async () => {
      const network = createFakeNetwork();
      const host = openHostWith(network, WRONG_ENDS);
      await settle(0);
      expect(host.getState().room.settings).toEqual(WRONG_ENDS);
      const ann = await enter(network, 'Ann');
      expect(ann.getState().room?.settings).toEqual(WRONG_ENDS);
    });

    it('opens with the default rule when no settings are given', async () => {
      const network = createFakeNetwork();
      const host = openHostWith(network);
      await settle(0);
      expect(host.getState().room.settings).toEqual(DEFAULT_ROOM_SETTINGS);
    });

    it('scores a correct judgment with the multiplier it is given, and undo takes those points back', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.getState().arm();
      await settle(100);
      await winBuzz(host, ann);
      const { opening } = host.getState().room;
      host.getState().judge(opening, 'correct', 3);
      await settle(100);
      expect(scoresOf(ann.getState().room)).toEqual({ Ann: 3 });
      expect(ann.getState().room).toMatchObject({
        lastJudgment: { verdict: 'correct', points: 3 },
      });

      host.getState().undoJudgment(opening);
      await settle(100);
      expect(scoresOf(ann.getState().room)).toEqual({ Ann: 0 });
    });

    it('sends a score edit to the players', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.getState().editScore(idOf(host, 'Ann'), 7);
      await settle(100);
      expect(scoresOf(host.getState().room)).toEqual({ Ann: 7 });
      expect(scoresOf(ann.getState().room)).toEqual({ Ann: 7 });
    });

    it('refuses an invalid multiplier and an invalid score edit, and keeps the question open', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.getState().arm();
      await settle(100);
      await winBuzz(host, ann);
      const { opening } = host.getState().room;
      for (const multiplier of [0, 4, 1.5]) {
        host.getState().judge(opening, 'correct', multiplier as Multiplier);
        expect(host.getState().room).toMatchObject({ phase: 'locked', opening });
        expect(scoresOf(host.getState().room)).toEqual({ Ann: 0 });
      }
      for (const score of [-1, 1.5, 10_000]) {
        host.getState().editScore(idOf(host, 'Ann'), score);
        expect(scoresOf(host.getState().room)).toEqual({ Ann: 0 });
      }
      host.getState().judge(opening, 'correct', 2);
      expect(scoresOf(host.getState().room)).toEqual({ Ann: 2 });
    });
  });

  describe('closing the room', () => {
    it('tells every connected peer, joined or not, before the disconnect', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const join = async (delayMs: number, name?: string) => {
        const transport = expectOk(await network.createTransport({ delayMs }).join(CODE));
        if (name !== undefined) transport.send({ type: 'join', name });
        return transport;
      };
      const peers = [await join(0, 'Ann'), await join(300, 'Bob'), await join(20)];
      await settle(1_000);
      const traces = peers.map(traceEnd);
      host.getState().closeRoom();
      expect(host.getState().status).toBe('closed');
      await settle(LAST_MESSAGE_TIMEOUT_MS);
      for (const { events } of traces) {
        expect(events.slice(-2)).toEqual(['roomClosed', 'disconnected']);
        expect(events.filter((event) => event === 'roomClosed')).toHaveLength(1);
      }
    });

    it('sends no room-closed message on a plain close', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const raw = await rawPlayer(network, 'Ann');
      await settle(10);
      const { events } = traceEnd(raw.transport);
      host.getState().close();
      await settle(10);
      expect(events).toEqual(['disconnected']);
    });

    it.each(['closeRoom', 'close'] as const)('is safe to follow with %s', async (again) => {
      const stub = scriptedHost();
      const host = createHostStore({
        transport: stub.transport,
        clock: deviceClock(0),
        code: CODE,
      });
      await settle(0);
      host.getState().closeRoom();
      host.getState()[again]();
      expect(stub.ended).toEqual(['roomClosed']);
      expect(host.getState().status).toBe('closed');
    });

    it('processes nothing afterwards and leaves no timer', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann', 50);
      await rawPlayer(network);
      await settle(100);
      host.getState().arm();
      await settle(100);
      ann.getState().buzz();
      await settle(60);
      ann.getState().buzz();
      const { room } = host.getState();
      expect(room).toMatchObject({ phase: 'armed', candidates: [{}] });

      const { arm, judge, endQuestion, endGame, startNewGame, closeRoom } = host.getState();
      closeRoom();
      for (const act of [arm, endQuestion, endGame, startNewGame]) act();
      judge(1, 'correct');
      await settle(1_000);
      expect(host.getState()).toMatchObject({ status: 'closed' });
      expect(host.getState().room).toBe(room);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('drops events still queued when a subscriber closes the room', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      host.subscribe((state) => {
        if (state.status !== 'open' || state.room.players.length === 0) return;
        state.arm();
        state.closeRoom();
      });
      const raw = await rawPlayer(network, 'Ann');
      await settle(10);
      expect(host.getState()).toMatchObject({ status: 'closed', room: { phase: 'idle' } });
      expect(raw.received.at(-1)).toEqual({ type: 'roomClosed' });
    });

    it('closes a room that is still opening', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      host.getState().closeRoom();
      expect(host.getState().status).toBe('closed');
      await settle(0);
      expect(host.getState().status).toBe('closed');
      expectOk(await network.createTransport().host(CODE));
    });

    it('frees the code for a new room at once', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann', 200);
      host.getState().closeRoom();
      const next = openHost(network);
      await settle(0);
      expect(next.getState().status).toBe('open');
      await settle(500);
      expect(ann.getState().status).toBe('roomClosed');
      expect(next.getState().room.players).toEqual([]);
    });
  });

  describe('protocol edges', () => {
    it('broadcasts exactly one snapshot per accepted event and none for ignored ones', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const raw = await rawPlayer(network, 'Raw');
      await settle(10);
      const baseline = countOf(raw.received, 'snapshot');

      host.getState().arm();
      await settle(10);
      expect(countOf(raw.received, 'snapshot')).toBe(baseline + 1);

      host.getState().arm();
      await settle(10);
      expect(countOf(raw.received, 'snapshot')).toBe(baseline + 1);

      host.getState().endQuestion();
      await settle(10);
      expect(countOf(raw.received, 'snapshot')).toBe(baseline + 2);

      host.getState().endQuestion();
      await settle(10);
      expect(countOf(raw.received, 'snapshot')).toBe(baseline + 2);
    });

    it('ignores a duplicate join from the same peer', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const raw = await rawPlayer(network, 'Ann');
      await settle(10);
      raw.transport.send({ type: 'join', name: 'Bob' });
      await settle(10);

      expect(host.getState().room.players.map((player) => player.name)).toEqual(['Ann']);
      expect(countOf(raw.received, 'joinAccepted')).toBe(1);
    });

    it('ignores a syncPong with an unknown pingId', async () => {
      const network = createFakeNetwork();
      openHost(network);
      await settle(0);
      const raw = await rawPlayer(network, 'Ann');
      await settle(10);
      raw.transport.send({ type: 'syncPong', pingId: 999, clientAt: Date.now() });
      await settle(PING_RETRY_MS - 20);
      expect(countOf(raw.received, 'syncPing')).toBe(1);
    });

    it('sends snapshots only to joined players', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const watcher = await rawPlayer(network);
      await enter(network, 'Ann');
      host.getState().arm();
      await settle(10);
      expect(countOf(watcher.received, 'snapshot')).toBe(0);
    });

    it('ends on the latest state when a send disconnects a player mid-broadcast', async () => {
      const stub = scriptedHost();
      const host = createHostStore({
        transport: stub.transport,
        clock: deviceClock(0),
        code: CODE,
        createPlayerId: idsInOrder('a', 'b'),
      });
      await settle(0);
      stub.connect('a');
      stub.connect('b');
      stub.receive('a', { type: 'join', name: 'Ann' });
      stub.receive('b', { type: 'join', name: 'Bob' });
      answerPings(stub, 'a');
      answerPings(stub, 'b');

      host.getState().arm();
      stub.receive('a', { type: 'buzz', clientAt: Date.now(), opening: openingOf(host) });
      await settle(10);
      stub.receive('b', { type: 'buzz', clientAt: Date.now(), opening: openingOf(host) });
      await settle(140);

      expect(host.getState().room).toEqual({
        code: CODE,
        settings: DEFAULT_ROOM_SETTINGS,
        players: [
          { id: 'a', name: 'Ann', score: 0, presence: 'away' },
          { id: 'b', name: 'Bob', score: 0, presence: 'connected' },
        ],
        started: true,
        opening: 1,
        barred: [],
        lastJudgment: null,
        phase: 'locked',
        winnerId: 'a',
      });
      const lastForB = stub.sent.filter((entry) => entry.peer === 'b').at(-1);
      expect(lastForB?.message).toEqual({ type: 'snapshot', state: host.getState().room });

      host.getState().removePlayer('a' as PlayerId);
      await settle(10);
      expect(host.getState().room).toMatchObject({
        phase: 'idle',
        players: [{ id: 'b', name: 'Bob' }],
      });
      const finalForB = stub.sent.filter((entry) => entry.peer === 'b').at(-1);
      expect(finalForB?.message).toEqual({ type: 'snapshot', state: host.getState().room });
    });

    it('leaves no ghost when accepting a join drops the peer', async () => {
      const stub = scriptedHost((peer, message) => peer === 'a' && message.type === 'joinAccepted');
      const host = createHostStore({
        transport: stub.transport,
        clock: deviceClock(0),
        code: CODE,
        createPlayerId: idsInOrder('a', 'b'),
      });
      await settle(0);
      stub.connect('a');
      stub.receive('a', { type: 'join', name: 'Ann' });
      expect(host.getState().room.players).toEqual([]);

      stub.connect('b');
      stub.receive('b', { type: 'join', name: 'Ann' });
      expect(host.getState().room.players).toEqual([
        { id: 'b', name: 'Ann', score: 0, presence: 'connected' },
      ]);
    });
  });

  describe('views', () => {
    const [ann, bob, cat] = ['ann' as PlayerId, 'bob' as PlayerId, 'cat' as PlayerId] as const;
    const players = [
      { id: ann, name: 'Ann', score: 0, presence: 'connected' as const },
      { id: bob, name: 'Bob', score: 0, presence: 'connected' as const },
      { id: cat, name: 'Cat', score: 0, presence: 'connected' as const },
    ];
    const base: RoomBase = {
      code: CODE,
      settings: DEFAULT_ROOM_SETTINGS,
      players,
      started: true,
      opening: 1,
      barred: [],
      lastJudgment: null,
    };
    const armedRoom: RoomState = {
      ...base,
      phase: 'armed',
      armedAt: 1_000,
      candidates: [
        { playerId: ann, correctedAt: 1_200 },
        { playerId: bob, correctedAt: 1_250 },
      ],
    };

    it('shows a player only their own candidate, stamped at arming', () => {
      expect(viewFor(armedRoom, bob)).toEqual({
        ...armedRoom,
        candidates: [{ playerId: bob, correctedAt: 1_000 }],
      });
      expect(viewFor(armedRoom, 'dan' as PlayerId)).toEqual({ ...armedRoom, candidates: [] });
    });

    it('shows idle and locked rooms unchanged', () => {
      const locked: RoomState = { ...base, phase: 'locked', winnerId: ann };
      expect(viewFor(locked, bob)).toEqual(locked);
    });

    it('changes nothing for rivals when a player presses after a re-open', () => {
      const reopened = reduceRoom(
        { ...base, phase: 'locked', winnerId: ann },
        { type: 'judged', opening: 1, verdict: 'incorrect', at: 2_000 },
      );
      const pressed = reduceRoom(reopened, {
        type: 'buzzReceived',
        playerId: bob,
        correctedAt: 2_010,
        opening: 2,
      });
      expect(pressed).toMatchObject({
        phase: 'armed',
        opening: 2,
        barred: [{ playerId: ann }],
        candidates: [{ playerId: bob }],
      });
      for (const rival of [ann, cat]) {
        expect(JSON.stringify(viewFor(pressed, rival))).toBe(
          JSON.stringify(viewFor(reopened, rival)),
        );
      }
      expect(viewFor(pressed, bob)).toEqual({
        ...reopened,
        candidates: [{ playerId: bob, correctedAt: 2_000 }],
      });
    });
  });

  describe('clock sync upkeep', () => {
    it('takes seven samples in a burst, then one per interval', async () => {
      const network = createFakeNetwork();
      openHost(network);
      await settle(0);
      const raw = await pongingPlayer(network, 'Raw');
      await settle(SYNC_INTERVAL_MS - 100);
      expect(countOf(raw.received, 'syncPing')).toBe(7);
      await settle(SYNC_INTERVAL_MS);
      expect(countOf(raw.received, 'syncPing')).toBe(8);
    });

    it('takes the shortest round trip of exactly the last seven samples', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      let pings = 0;
      const raw = await scriptedClient(network, 'Raw', {
        answer: (message, transport) => {
          if (message.type !== 'syncPing') return;
          pings += 1;
          if (pings === 1) {
            answerPing(message, transport);
            return;
          }
          setTimeout(() => {
            answerPing(message, transport, 40);
          }, 10);
        },
      });
      const correctionAfterBuzz = async (): Promise<number | undefined> => {
        host.getState().endQuestion();
        host.getState().arm();
        await settle(200);
        const pressedAt = Date.now();
        raw.transport.send({ type: 'buzz', clientAt: pressedAt, opening: openingOf(host) });
        await settle(10);
        const [candidate] = candidatesOf(host);
        return candidate === undefined ? undefined : candidate.correctedAt - pressedAt;
      };
      await settle(1_000);
      expect(pings).toBe(7);
      expect(await correctionAfterBuzz()).toBe(0);
      await settle(SYNC_INTERVAL_MS);
      expect(pings).toBe(8);
      expect(await correctionAfterBuzz()).toBe(-45);
    });

    it('drops samples the host clock stepped back in, and retries once per interval', async () => {
      const network = createFakeNetwork();
      let hostSkew = 0;
      let stepsBack = true;
      const host = createHostStore({
        transport: network.createTransport(),
        clock: () => Date.now() + hostSkew,
        code: CODE,
      });
      await settle(0);
      const raw = await scriptedClient(network, 'Raw', {
        delayMs: 10,
        answer: (message, transport) => {
          if (message.type === 'syncPing' && stepsBack) hostSkew -= 500;
          answerPing(message, transport);
        },
      });
      await settle(3 * SYNC_INTERVAL_MS + 100);
      expect(countOf(raw.received, 'syncPing')).toBe(4);
      host.getState().arm();
      await settle(200);
      raw.transport.send({ type: 'buzz', clientAt: Date.now(), opening: openingOf(host) });
      await settle(20);
      expect(candidatesOf(host)).toEqual([]);

      stepsBack = false;
      await settle(SYNC_INTERVAL_MS);
      expect(countOf(raw.received, 'syncPing')).toBe(11);
      const pressedAt = Date.now();
      raw.transport.send({ type: 'buzz', clientAt: pressedAt, opening: openingOf(host) });
      await settle(20);
      expect(candidatesOf(host)).toMatchObject([{ correctedAt: pressedAt + hostSkew }]);
    });

    it('does not restart the burst for a single latency spike', async () => {
      const network = createFakeNetwork();
      openHost(network);
      await settle(0);
      const raw = await scriptedClient(network, 'Raw', {
        peerId: 'raw',
        delayMs: 20,
        answer: answerPing,
      });
      await settle(4_000);
      expect(countOf(raw.received, 'syncPing')).toBe(7);
      network.setDelay('raw', { up: 400, down: 20 });
      await settle(2_000);
      network.setDelay('raw', 20);
      await settle(2 * SYNC_INTERVAL_MS);
      expect(countOf(raw.received, 'syncPing')).toBe(10);
    });

    it('restarts the burst at most once per interval for a clock that keeps jumping', async () => {
      const network = createFakeNetwork();
      openHost(network);
      await settle(0);
      let pings = 0;
      await scriptedClient(network, 'Raw', {
        delayMs: 10,
        answer: (message, transport) => {
          if (message.type !== 'syncPing') return;
          pings += 1;
          answerPing(message, transport, pings % 2 === 0 ? 1_000 : 0);
        },
      });
      await settle(SYNC_INTERVAL_MS - 100);
      expect(pings).toBeLessThanOrEqual(8);
      const before = pings;
      await settle(4 * SYNC_INTERVAL_MS);
      expect(pings - before).toBeGreaterThan(4);
      expect(pings - before).toBeLessThanOrEqual(4 * 7);
    });

    it('stops pinging a peer that left', async () => {
      const stub = scriptedHost();
      createHostStore({ transport: stub.transport, clock: deviceClock(0), code: CODE });
      await settle(0);
      stub.connect('a');
      stub.receive('a', { type: 'join', name: 'Ann' });
      answerPings(stub, 'a');
      const pingsToA = () =>
        stub.sent.filter((entry) => entry.peer === 'a' && entry.message.type === 'syncPing').length;
      await settle(SYNC_INTERVAL_MS);
      expect(pingsToA()).toBe(8);

      stub.disconnect('a');
      await settle(3 * SYNC_INTERVAL_MS);
      expect(pingsToA()).toBe(8);
    });
  });

  describe('unanswered pings', () => {
    const SKEW = 40_000;

    async function correctionOfBuzz(host: HostStore, raw: RawPlayer): Promise<number | undefined> {
      host.getState().arm();
      await settle(200);
      const pressedAt = Date.now();
      raw.transport.send({ type: 'buzz', clientAt: pressedAt + SKEW, opening: openingOf(host) });
      await settle(120);
      const [candidate] = candidatesOf(host);
      return candidate === undefined ? undefined : candidate.correctedAt - pressedAt;
    }

    function losingFirstPing(transport: Transport): Transport {
      let lost = false;
      return {
        ...transport,
        host: async (code) => {
          const result = await transport.host(code);
          if (!result.success) return result;
          return ok({
            ...result.data,
            send: (peer, message) => {
              if (message.type === 'syncPing' && !lost) {
                lost = true;
                return;
              }
              result.data.send(peer, message);
            },
          });
        },
      };
    }

    it('accepts a buzz after the first ping was lost', async () => {
      const network = createFakeNetwork();
      const host = createHostStore({
        transport: losingFirstPing(network.createTransport()),
        clock: deviceClock(0),
        code: CODE,
      });
      await settle(0);
      const raw = await scriptedClient(network, 'Raw', {
        answer: (message, transport) => {
          answerPing(message, transport, SKEW);
        },
      });
      await settle(PING_RETRY_MS - 1);
      expect(countOf(raw.received, 'syncPing')).toBe(0);
      await settle(20);
      expect(countOf(raw.received, 'syncPing')).toBe(7);
      expect(await correctionOfBuzz(host, raw)).toBe(0);
    });

    it('accepts a buzz after the first pong was lost', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const pingIds: number[] = [];
      const raw = await scriptedClient(network, 'Raw', {
        answer: (message, transport) => {
          if (message.type !== 'syncPing') return;
          pingIds.push(message.pingId);
          if (pingIds.length > 1) answerPing(message, transport, SKEW);
        },
      });
      await settle(PING_RETRY_MS - 1);
      expect(pingIds).toHaveLength(1);
      await settle(20);
      expect(pingIds).toHaveLength(8);
      expect(new Set(pingIds).size).toBe(8);
      expect(await correctionOfBuzz(host, raw)).toBe(0);
    });

    it('pings a client that never answers once per second, until it leaves', async () => {
      const network = createFakeNetwork();
      openHost(network);
      await settle(0);
      const pingedAt: number[] = [];
      const raw = await scriptedClient(network, 'Raw', {
        answer: (message) => {
          if (message.type === 'syncPing') pingedAt.push(Date.now());
        },
      });
      await settle(4 * SYNC_INTERVAL_MS + 10);
      expect(pingedAt).toHaveLength(HEARTBEAT_LIMIT_MS / PING_RETRY_MS + 1);
      const gaps = pingedAt.slice(1).map((at, index) => at - (pingedAt[index] ?? at));
      expect(new Set(gaps)).toEqual(new Set([PING_RETRY_MS]));

      raw.transport.close();
      await settle(10);
      const timers = vi.getTimerCount();
      await settle(3 * PING_RETRY_MS);
      expect(vi.getTimerCount()).toBe(timers);
      expect(timers).toBe(2);
    });

    it('measures a late answer against its own ping on a link slower than the retry', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const raw = await scriptedClient(network, 'Raw', {
        peerId: 'raw',
        delayMs: 750,
        answer: (message, transport) => {
          answerPing(message, transport, SKEW);
        },
      });
      await settle(2_300);
      network.setDelay('raw', { up: 100, down: 0 });
      expect(await correctionOfBuzz(host, raw)).toBe(0);
    });
  });

  describe('releasing timers and idle peers', () => {
    it('disconnects a peer that has not joined in time, and not before', async () => {
      const network = createFakeNetwork();
      openHost(network);
      await settle(0);
      const idle = await rawPlayer(network);
      const ended = vi.fn();
      idle.transport.onDisconnected(ended);
      await settle(UNJOINED_PEER_TIMEOUT_MS - 1);
      expect(ended).not.toHaveBeenCalled();
      await settle(10);
      expect(ended).toHaveBeenCalledTimes(1);
    });

    it('gives a rejected peer no extra time', async () => {
      const network = createFakeNetwork();
      openHost(network);
      await settle(0);
      await enter(network, 'Ann');
      const rejected = await rawPlayer(network);
      const ended = vi.fn();
      rejected.transport.onDisconnected(ended);
      await settle(10_000);
      rejected.transport.send({ type: 'join', name: 'Ann' });
      await settle(UNJOINED_PEER_TIMEOUT_MS - 10_000 + 10);
      expect(countOf(rejected.received, 'joinRejected')).toBe(1);
      expect(ended).toHaveBeenCalledTimes(1);
    });

    it('keeps a peer that joins just in time', async () => {
      const stub = scriptedHost();
      createHostStore({ transport: stub.transport, clock: deviceClock(0), code: CODE });
      await settle(0);
      stub.connect('a');
      await settle(UNJOINED_PEER_TIMEOUT_MS - 1);
      stub.receive('a', { type: 'join', name: 'Ann' });
      for (let second = 0; second < (2 * UNJOINED_PEER_TIMEOUT_MS) / 1_000; second += 1) {
        await settle(1_000);
        answerPings(stub, 'a');
      }
      expect(stub.droppedByHost).toEqual([]);
    });

    it('gives a peer that reconnects a full new allowance', async () => {
      const stub = scriptedHost();
      createHostStore({ transport: stub.transport, clock: deviceClock(0), code: CODE });
      await settle(0);
      stub.connect('a');
      await settle(5_000);
      const timersWhileUnjoined = vi.getTimerCount();
      stub.disconnect('a');
      expect(vi.getTimerCount()).toBe(timersWhileUnjoined - 2);
      await settle(5_000);
      stub.connect('a');
      await settle(UNJOINED_PEER_TIMEOUT_MS - 1);
      expect(stub.droppedByHost).toEqual([]);
      await settle(1);
      expect(stub.droppedByHost).toEqual(['a']);
    });

    it('leaves no timer running after close', async () => {
      const stub = scriptedHost();
      const host = createHostStore({
        transport: stub.transport,
        clock: deviceClock(0),
        code: CODE,
      });
      await settle(0);
      stub.connect('idle');
      stub.connect('a');
      stub.receive('a', { type: 'join', name: 'Ann' });
      answerPings(stub, 'a');
      host.getState().arm();
      stub.receive('a', { type: 'buzz', clientAt: Date.now(), opening: openingOf(host) });
      expect(vi.getTimerCount()).toBe(5);
      host.getState().close();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('starts no buzz window when a subscriber closes the host on the first press', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      const ann = await enter(network, 'Ann');
      host.subscribe(() => {
        if (candidatesOf(host).length > 0) host.getState().close();
      });
      host.getState().arm();
      await settle(0);
      ann.getState().buzz();
      await settle(10);
      expect(host.getState().status).toBe('closed');
      expect(vi.getTimerCount()).toBe(0);
      await settle(500);
      expect(host.getState().room.phase).toBe('armed');
    });

    it('drops events still queued when a subscriber closes the host', async () => {
      const network = createFakeNetwork();
      const host = openHost(network);
      await settle(0);
      host.subscribe((state) => {
        if (state.status !== 'open' || state.room.players.length === 0) return;
        state.arm();
        state.close();
      });
      await rawPlayer(network, 'Ann');
      await settle(10);
      expect(host.getState()).toMatchObject({ status: 'closed', room: { phase: 'idle' } });
    });
  });
});
