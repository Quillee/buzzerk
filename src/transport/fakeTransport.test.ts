import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostMessage, PlayerMessage } from '../domain/protocol';
import type { Result } from '../domain/result';
import {
  LAST_MESSAGE_TIMEOUT_MS,
  type HostTransport,
  type PlayerTransport,
  type TransportError,
} from '../domain/transport';
import type { PeerId, RoomCode } from '../domain/types';
import { createFakeNetwork, type FakeNetwork, type LinkDelay } from './fakeTransport';

const CODE = 'ABCD' as RoomCode;
const JOIN: PlayerMessage = { type: 'join', name: 'Ann' };
const PING: HostMessage = { type: 'syncPing', pingId: 1 };
const PING_TWO: HostMessage = { type: 'syncPing', pingId: 2 };

function expectOk<T>(result: Result<T, TransportError>): T {
  if (!result.success) throw new Error(`expected ok, got ${result.error}`);
  return result.data;
}

async function hostRoom(network: FakeNetwork): Promise<HostTransport> {
  return expectOk(await network.createTransport().host(CODE));
}

async function join(network: FakeNetwork, delayMs: LinkDelay = 0): Promise<PlayerTransport> {
  return expectOk(await network.createTransport({ delayMs }).join(CODE));
}

describe('createFakeNetwork', () => {
  let network: FakeNetwork;

  beforeEach(() => {
    vi.useFakeTimers();
    network = createFakeNetwork();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('rooms', () => {
    it('refuses to host a code that is already hosted', async () => {
      await hostRoom(network);
      expect(await network.createTransport().host(CODE)).toEqual({
        success: false,
        error: 'codeTaken',
      });
    });

    it('refuses to join a code that is not hosted', async () => {
      expect(await network.createTransport().join(CODE)).toEqual({
        success: false,
        error: 'roomNotFound',
      });
    });

    it('frees the code immediately when the host closes', async () => {
      const host = await hostRoom(network);
      host.close();
      expectOk(await network.createTransport().host(CODE));
    });

    it('resolves brokerUnreachable for host and join once offline', async () => {
      await hostRoom(network);
      network.goOffline();
      expect(await network.createTransport().host(CODE)).toEqual({
        success: false,
        error: 'brokerUnreachable',
      });
      expect(await network.createTransport().join(CODE)).toEqual({
        success: false,
        error: 'brokerUnreachable',
      });
    });
  });

  describe('delivery', () => {
    it('delivers nothing synchronously, even with zero delay', async () => {
      const host = await hostRoom(network);
      const received: PlayerMessage[] = [];
      host.onMessage((_peer, message) => {
        received.push(message);
      });
      const player = await join(network);
      player.send(JOIN);
      expect(received).toEqual([]);
      await vi.advanceTimersByTimeAsync(0);
      expect(received).toEqual([JOIN]);
    });

    it('applies the one-way delay to both directions of a link', async () => {
      const host = await hostRoom(network);
      const fromPlayer: PlayerMessage[] = [];
      const fromHost: HostMessage[] = [];
      host.onMessage((_peer, message) => {
        fromPlayer.push(message);
      });
      const player = await join(network, 100);
      player.onMessage((message) => {
        fromHost.push(message);
      });
      player.send(JOIN);
      host.broadcast(PING);
      await vi.advanceTimersByTimeAsync(99);
      expect(fromPlayer).toEqual([]);
      expect(fromHost).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(fromPlayer).toEqual([JOIN]);
      expect(fromHost).toEqual([PING]);
    });

    it('delays player-to-host and host-to-player messages by their own amounts', async () => {
      const host = await hostRoom(network);
      const fromPlayer: PlayerMessage[] = [];
      const fromHost: HostMessage[] = [];
      host.onMessage((_peer, message) => {
        fromPlayer.push(message);
      });
      const player = await join(network, { up: 100, down: 0 });
      player.onMessage((message) => {
        fromHost.push(message);
      });
      await vi.advanceTimersByTimeAsync(100);
      fromPlayer.length = 0;
      player.send(JOIN);
      host.broadcast(PING);
      await vi.advanceTimersByTimeAsync(0);
      expect(fromHost).toEqual([PING]);
      expect(fromPlayer).toEqual([]);
      await vi.advanceTimersByTimeAsync(99);
      expect(fromPlayer).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(fromPlayer).toEqual([JOIN]);
    });

    it('applies separate up and down delays from setDelay', async () => {
      const host = await hostRoom(network);
      const received: PlayerMessage[] = [];
      host.onMessage((_peer, message) => {
        received.push(message);
      });
      const player = await join(network);
      network.setDelay('peer-2', { up: 50, down: 10 });
      player.send(JOIN);
      await vi.advanceTimersByTimeAsync(49);
      expect(received).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(received).toEqual([JOIN]);
    });

    it('applies a delay changed with setDelay to later messages', async () => {
      const host = await hostRoom(network);
      const received: PlayerMessage[] = [];
      host.onMessage((_peer, message) => {
        received.push(message);
      });
      const player = await join(network);
      network.setDelay('peer-2', 50);
      player.send(JOIN);
      await vi.advanceTimersByTimeAsync(49);
      expect(received).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(received).toEqual([JOIN]);
    });

    it('keeps per-link order when setDelay lowers the delay while messages are in flight', async () => {
      const host = await hostRoom(network);
      const received: PlayerMessage[] = [];
      host.onMessage((_peer, message) => {
        received.push(message);
      });
      const player = await join(network, 100);
      const first: PlayerMessage = { type: 'join', name: 'first' };
      const second: PlayerMessage = { type: 'join', name: 'second' };
      player.send(first);
      await vi.advanceTimersByTimeAsync(10);
      network.setDelay('peer-2', 0);
      player.send(second);
      await vi.advanceTimersByTimeAsync(89);
      expect(received).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(received).toEqual([first, second]);
    });

    it('fires onPeerConnected before any message from that peer arrives', async () => {
      const host = await hostRoom(network);
      const events: string[] = [];
      host.onPeerConnected((peer) => {
        events.push(`connected:${peer}`);
      });
      host.onMessage((peer, message) => {
        events.push(`message:${peer}:${message.type}`);
      });
      const player = await join(network, 50);
      player.send(JOIN);
      expect(events).toEqual([]);
      await vi.advanceTimersByTimeAsync(50);
      expect(events).toEqual(['connected:peer-2', 'message:peer-2:join']);
    });

    it('passes a snapshot of each message so the sides never share references', async () => {
      const host = await hostRoom(network);
      const received: PlayerMessage[] = [];
      host.onMessage((_peer, message) => {
        received.push(message);
      });
      const player = await join(network);
      const draft = { type: 'join' as const, name: 'Ann' };
      player.send(draft);
      draft.name = 'Changed';
      await vi.advanceTimersByTimeAsync(0);
      expect(received).toEqual([JOIN]);
      expect(received[0]).not.toBe(draft);
    });

    it('never delivers a host message that the parser refuses', async () => {
      const host = await hostRoom(network);
      const player = await join(network);
      const received: HostMessage[] = [];
      player.onMessage((message) => {
        received.push(message);
      });
      host.broadcast({ type: 'syncPing', pingId: Number.NaN });
      host.broadcast(PING);
      await vi.advanceTimersByTimeAsync(0);
      expect(received).toEqual([PING]);
    });

    it('drops sends to unknown peers without throwing', async () => {
      const host = await hostRoom(network);
      const player = await join(network);
      const received: HostMessage[] = [];
      player.onMessage((message) => {
        received.push(message);
      });
      expect(() => {
        host.send('peer-99' as PeerId, PING);
      }).not.toThrow();
      await vi.advanceTimersByTimeAsync(0);
      expect(received).toEqual([]);
    });

    it('broadcasts to every connected player and skips players who left', async () => {
      const host = await hostRoom(network);
      const firstReceived: HostMessage[] = [];
      const secondReceived: HostMessage[] = [];
      const first = await join(network);
      const second = await join(network);
      first.onMessage((message) => {
        firstReceived.push(message);
      });
      second.onMessage((message) => {
        secondReceived.push(message);
      });
      host.broadcast(PING);
      await vi.advanceTimersByTimeAsync(0);
      expect(firstReceived).toEqual([PING]);
      expect(secondReceived).toEqual([PING]);

      first.close();
      host.broadcast(PING_TWO);
      await vi.advanceTimersByTimeAsync(0);
      expect(firstReceived).toEqual([PING]);
      expect(secondReceived).toEqual([PING, PING_TWO]);
    });
  });

  describe('closing', () => {
    it('tells the host once when a player closes, and not the player', async () => {
      const host = await hostRoom(network);
      const disconnected: PeerId[] = [];
      host.onPeerDisconnected((peer) => {
        disconnected.push(peer);
      });
      const player = await join(network);
      const playerEnded = vi.fn();
      player.onDisconnected(playerEnded);
      player.close();
      player.close();
      await vi.advanceTimersByTimeAsync(0);
      expect(disconnected).toEqual(['peer-2']);
      expect(playerEnded).not.toHaveBeenCalled();
    });

    it('tells every player once when the host closes', async () => {
      const host = await hostRoom(network);
      const first = await join(network, 30);
      const second = await join(network, 80);
      const firstEnded = vi.fn();
      const secondEnded = vi.fn();
      first.onDisconnected(firstEnded);
      second.onDisconnected(secondEnded);
      host.close();
      host.close();
      await vi.advanceTimersByTimeAsync(80);
      expect(firstEnded).toHaveBeenCalledTimes(1);
      expect(secondEnded).toHaveBeenCalledTimes(1);
    });

    it('stops a player from running its handlers after it closes, even for in-flight messages', async () => {
      const host = await hostRoom(network);
      const player = await join(network, 100);
      const playerMessages = vi.fn();
      player.onMessage(playerMessages);
      host.broadcast(PING);
      player.close();
      await vi.advanceTimersByTimeAsync(500);
      expect(playerMessages).not.toHaveBeenCalled();
    });

    it('stops the host from running its handlers after it closes, even for in-flight messages', async () => {
      const host = await hostRoom(network);
      const player = await join(network, 100);
      const hostMessages = vi.fn();
      host.onMessage(hostMessages);
      player.send(JOIN);
      host.close();
      await vi.advanceTimersByTimeAsync(500);
      expect(hostMessages).not.toHaveBeenCalled();
    });

    it('does not leak deliveries from an old connection into a rejoined one', async () => {
      const host = await hostRoom(network);
      const events: string[] = [];
      host.onPeerConnected((peer) => {
        events.push(`connected:${peer}`);
      });
      host.onPeerDisconnected((peer) => {
        events.push(`disconnected:${peer}`);
      });
      const playerDevice = network.createTransport({ delayMs: 100 });
      const firstSeat = expectOk(await playerDevice.join(CODE));
      await vi.advanceTimersByTimeAsync(100);
      const oldMessages = vi.fn();
      firstSeat.onMessage(oldMessages);
      host.send('peer-2' as PeerId, PING);
      firstSeat.close();

      const secondSeat = expectOk(await playerDevice.join(CODE));
      const newMessages: HostMessage[] = [];
      secondSeat.onMessage((message) => {
        newMessages.push(message);
      });
      host.send('peer-2' as PeerId, PING_TWO);
      await vi.advanceTimersByTimeAsync(1000);

      expect(oldMessages).not.toHaveBeenCalled();
      expect(newMessages).toEqual([PING_TWO]);
      expect(events).toEqual(['connected:peer-2', 'disconnected:peer-2', 'connected:peer-2']);
    });
  });

  describe('closing after a last message', () => {
    const CLOSED: HostMessage = { type: 'roomClosed' };

    const trace = (player: PlayerTransport): string[] => {
      const events: string[] = [];
      player.onMessage((message) => events.push(message.type));
      player.onDisconnected(() => events.push('disconnected'));
      return events;
    };

    it('delivers what was sent before, then the message, then the end', async () => {
      const host = await hostRoom(network);
      const near = trace(await join(network));
      const far = trace(await join(network, LAST_MESSAGE_TIMEOUT_MS));
      host.broadcast(PING);
      host.closeAfter(CLOSED);
      host.closeAfter(CLOSED);
      host.close();
      await vi.advanceTimersByTimeAsync(0);
      expect(near).toEqual(['syncPing', 'roomClosed', 'disconnected']);
      await vi.advanceTimersByTimeAsync(LAST_MESSAGE_TIMEOUT_MS);
      expect(far).toEqual(['syncPing', 'roomClosed', 'disconnected']);
    });

    it('gives up on a peer slower than the limit and frees the code at once', async () => {
      const host = await hostRoom(network);
      const stalled = trace(await join(network, LAST_MESSAGE_TIMEOUT_MS + 1));
      host.closeAfter(CLOSED);
      expectOk(await network.createTransport().host(CODE));
      await vi.advanceTimersByTimeAsync(LAST_MESSAGE_TIMEOUT_MS + 1);
      expect(stalled).toEqual(['disconnected']);
    });

    it('loses a message sent just before a plain close', async () => {
      const host = await hostRoom(network);
      const events = trace(await join(network));
      host.broadcast(CLOSED);
      host.close();
      await vi.advanceTimersByTimeAsync(0);
      expect(events).toEqual(['disconnected']);
    });
  });

  describe('disconnecting a peer', () => {
    it('ends that player only and tells the host once, never inside the call', async () => {
      const host = await hostRoom(network);
      const disconnected: PeerId[] = [];
      host.onPeerDisconnected((peer) => {
        disconnected.push(peer);
      });
      const dropped = await join(network, 30);
      const kept = await join(network);
      const droppedEnded = vi.fn();
      const keptEnded = vi.fn();
      dropped.onDisconnected(droppedEnded);
      kept.onDisconnected(keptEnded);
      await vi.advanceTimersByTimeAsync(30);

      host.disconnect('peer-2' as PeerId);
      host.disconnect('peer-2' as PeerId);
      expect(disconnected).toEqual([]);
      expect(droppedEnded).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(0);
      expect(disconnected).toEqual(['peer-2']);
      await vi.advanceTimersByTimeAsync(30);
      expect(droppedEnded).toHaveBeenCalledTimes(1);

      dropped.close();
      await vi.advanceTimersByTimeAsync(500);
      expect(disconnected).toEqual(['peer-2']);
      expect(keptEnded).not.toHaveBeenCalled();
    });

    it('drops messages from that player that were still in flight', async () => {
      const host = await hostRoom(network);
      const messages = vi.fn();
      host.onMessage(messages);
      const player = await join(network, 50);
      await vi.advanceTimersByTimeAsync(50);
      player.send(JOIN);
      host.disconnect('peer-2' as PeerId);
      player.send(JOIN);
      await vi.advanceTimersByTimeAsync(500);
      expect(messages).not.toHaveBeenCalled();
    });

    it('ignores an unknown peer', async () => {
      const host = await hostRoom(network);
      const disconnected = vi.fn();
      host.onPeerDisconnected(disconnected);
      host.disconnect('peer-99' as PeerId);
      await vi.advanceTimersByTimeAsync(0);
      expect(disconnected).not.toHaveBeenCalled();
    });
  });

  describe('one seat per device', () => {
    it('ends the old seat when a device joins again without closing', async () => {
      const host = await hostRoom(network);
      const disconnected: PeerId[] = [];
      host.onPeerDisconnected((peer) => {
        disconnected.push(peer);
      });
      const device = network.createTransport();
      const oldMessages = vi.fn();
      expectOk(await device.join(CODE)).onMessage(oldMessages);
      expectOk(await device.join(CODE));
      host.broadcast(PING);
      await vi.advanceTimersByTimeAsync(0);
      expect(disconnected).toEqual(['peer-2']);
      expect(oldMessages).not.toHaveBeenCalled();
    });

    it('clears a player handlers on close even after the host has closed', async () => {
      const host = await hostRoom(network);
      const player = await join(network, 100);
      const messages = vi.fn();
      const ended = vi.fn();
      player.onMessage(messages);
      player.onDisconnected(ended);
      host.broadcast(PING);
      host.close();
      player.close();
      await vi.advanceTimersByTimeAsync(500);
      expect(messages).not.toHaveBeenCalled();
      expect(ended).not.toHaveBeenCalled();
    });
  });

  describe('subscriptions', () => {
    it('skips a handler removed during the same emit', async () => {
      const host = await hostRoom(network);
      const second = vi.fn();
      host.onMessage(() => {
        unsubscribeSecond();
      });
      const unsubscribeSecond = host.onMessage(second);
      const player = await join(network);
      player.send(JOIN);
      await vi.advanceTimersByTimeAsync(0);
      expect(second).not.toHaveBeenCalled();
    });

    it('supports several handlers and working unsubscribe functions', async () => {
      const host = await hostRoom(network);
      const first = vi.fn();
      const second = vi.fn();
      const unsubscribeFirst = host.onMessage(first);
      host.onMessage(second);
      const player = await join(network);
      unsubscribeFirst();
      player.send(JOIN);
      await vi.advanceTimersByTimeAsync(0);
      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledWith('peer-2', JOIN);
    });
  });
});
