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

  describe('recovery controls', () => {
    const TOKEN = 'A'.repeat(43);
    const OTHER_TOKEN = 'B'.repeat(43);
    const HOST_ID = 'host-device';

    async function hostWithToken(token: string | null = TOKEN): Promise<HostTransport> {
      const options = token === null ? undefined : { brokerToken: token };
      return expectOk(await network.createTransport({ peerId: HOST_ID }).host(CODE, options));
    }

    async function joinAs(peerId: string): Promise<PlayerTransport> {
      return expectOk(await network.createTransport({ peerId }).join(CODE));
    }

    function listen(host: HostTransport): {
      readonly messages: PlayerMessage[];
      readonly connected: string[];
      readonly disconnected: string[];
    } {
      const messages: PlayerMessage[] = [];
      const connected: string[] = [];
      const disconnected: string[] = [];
      host.onMessage((_peer, message) => {
        messages.push(message);
      });
      host.onPeerConnected((peer) => {
        connected.push(peer);
      });
      host.onPeerDisconnected((peer) => {
        disconnected.push(peer);
      });
      return { messages, connected, disconnected };
    }

    function listenPlayer(player: PlayerTransport): {
      readonly messages: HostMessage[];
      readonly ended: number[];
    } {
      const messages: HostMessage[] = [];
      const ended: number[] = [];
      player.onMessage((message) => {
        messages.push(message);
      });
      player.onDisconnected(() => {
        ended.push(1);
      });
      return { messages, ended };
    }

    describe('dropLink and restoreLink', () => {
      it('loses messages in both directions without telling either side', async () => {
        const host = await hostWithToken();
        const heard = listen(host);
        const player = await joinAs('ann');
        const hears = listenPlayer(player);
        await vi.advanceTimersByTimeAsync(0);

        network.dropLink('ann');
        player.send(JOIN);
        host.send('ann' as PeerId, PING);
        host.broadcast(PING_TWO);
        await vi.advanceTimersByTimeAsync(60_000);

        expect(heard.messages).toEqual([]);
        expect(hears.messages).toEqual([]);
        expect(heard.disconnected).toEqual([]);
        expect(hears.ended).toEqual([]);
      });

      it('loses a message that was still on its way when the link dropped', async () => {
        const host = await hostWithToken();
        const heard = listen(host);
        const player = await joinAs('ann');
        await vi.advanceTimersByTimeAsync(0);
        network.setDelay('ann', 100);

        player.send(JOIN);
        await vi.advanceTimersByTimeAsync(50);
        network.dropLink('ann');
        await vi.advanceTimersByTimeAsync(1_000);

        expect(heard.messages).toEqual([]);
      });

      it('brings the same connection back on restoreLink, without replaying what was lost', async () => {
        const host = await hostWithToken();
        const heard = listen(host);
        const player = await joinAs('ann');
        const hears = listenPlayer(player);
        await vi.advanceTimersByTimeAsync(0);
        network.dropLink('ann');
        player.send(JOIN);
        host.send('ann' as PeerId, PING);
        await vi.advanceTimersByTimeAsync(1_000);

        network.restoreLink('ann');
        player.send({ type: 'join', name: 'Back' });
        host.send('ann' as PeerId, PING_TWO);
        await vi.advanceTimersByTimeAsync(0);

        expect(heard.messages).toEqual([{ type: 'join', name: 'Back' }]);
        expect(hears.messages).toEqual([PING_TWO]);
        expect(heard.connected).toEqual(['ann']);
        expect(heard.disconnected).toEqual([]);
        expect(hears.ended).toEqual([]);
      });

      it('cuts every player of a host when the host device link drops', async () => {
        const host = await hostWithToken();
        const heard = listen(host);
        const ann = await joinAs('ann');
        const ben = await joinAs('ben');
        const annHears = listenPlayer(ann);
        const benHears = listenPlayer(ben);
        await vi.advanceTimersByTimeAsync(0);

        network.dropLink(HOST_ID);
        ann.send(JOIN);
        host.broadcast(PING);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(heard.messages).toEqual([]);
        expect(annHears.messages).toEqual([]);
        expect(benHears.messages).toEqual([]);

        network.restoreLink(HOST_ID);
        host.broadcast(PING_TWO);
        ben.send(JOIN);
        await vi.advanceTimersByTimeAsync(0);
        expect(annHears.messages).toEqual([PING_TWO]);
        expect(benHears.messages).toEqual([PING_TWO]);
        expect(heard.messages).toEqual([JOIN]);
      });

      it('still lets the host end a silent connection and hear about it itself', async () => {
        const host = await hostWithToken();
        const heard = listen(host);
        const player = await joinAs('ann');
        const hears = listenPlayer(player);
        await vi.advanceTimersByTimeAsync(0);
        network.dropLink('ann');

        host.disconnect('ann' as PeerId);
        await vi.advanceTimersByTimeAsync(1_000);

        expect(heard.disconnected).toEqual(['ann']);
        expect(hears.ended).toEqual([]);
      });

      it('lets a player on a dropped link close without the host noticing', async () => {
        const host = await hostWithToken();
        const heard = listen(host);
        const player = await joinAs('ann');
        await vi.advanceTimersByTimeAsync(0);
        network.dropLink('ann');

        player.close();
        await vi.advanceTimersByTimeAsync(1_000);

        expect(heard.disconnected).toEqual([]);
      });
    });

    describe('crash', () => {
      it('silences a crashed player for good without telling the host', async () => {
        const host = await hostWithToken();
        const heard = listen(host);
        const player = await joinAs('ann');
        const hears = listenPlayer(player);
        await vi.advanceTimersByTimeAsync(0);

        network.crash('ann');
        player.send(JOIN);
        host.send('ann' as PeerId, PING);
        await vi.advanceTimersByTimeAsync(60_000);
        network.restoreLink('ann');
        player.send(JOIN);
        host.send('ann' as PeerId, PING);
        await vi.advanceTimersByTimeAsync(1_000);

        expect(heard.messages).toEqual([]);
        expect(heard.disconnected).toEqual([]);
        expect(hears.messages).toEqual([]);
        expect(hears.ended).toEqual([]);
      });

      it('lets the host drop the stale connection of a crashed player', async () => {
        const host = await hostWithToken();
        const heard = listen(host);
        await joinAs('ann');
        await vi.advanceTimersByTimeAsync(0);
        network.crash('ann');

        host.disconnect('ann' as PeerId);
        await vi.advanceTimersByTimeAsync(0);

        expect(heard.disconnected).toEqual(['ann']);
      });

      it('lets the same device join again after a player crash', async () => {
        const host = await hostWithToken();
        const heard = listen(host);
        await joinAs('ann');
        await vi.advanceTimersByTimeAsync(0);
        network.crash('ann');

        const fresh = await joinAs('ann-reloaded');
        fresh.send(JOIN);
        await vi.advanceTimersByTimeAsync(0);

        expect(heard.connected).toEqual(['ann', 'ann-reloaded']);
        expect(heard.messages).toEqual([JOIN]);
      });

      it('silences a crashed host towards every player and keeps its code held', async () => {
        const host = await hostWithToken();
        const ann = await joinAs('ann');
        const annHears = listenPlayer(ann);
        const heard = listen(host);
        await vi.advanceTimersByTimeAsync(0);

        network.crash(HOST_ID);
        ann.send(JOIN);
        host.broadcast(PING);
        await vi.advanceTimersByTimeAsync(60_000);

        expect(heard.messages).toEqual([]);
        expect(annHears.messages).toEqual([]);
        expect(annHears.ended).toEqual([]);
        expect(await network.createTransport().host(CODE)).toEqual({
          success: false,
          error: 'codeTaken',
        });
      });

      it('does not free the code when a crashed host is closed', async () => {
        const host = await hostWithToken();
        network.crash(HOST_ID);

        host.close();

        expect(await network.createTransport().host(CODE, { brokerToken: OTHER_TOKEN })).toEqual({
          success: false,
          error: 'codeTaken',
        });
      });

      it('refuses a join to a crashed host with connectionFailed', async () => {
        await hostWithToken();
        network.crash(HOST_ID);

        expect(await network.createTransport().join(CODE)).toEqual({
          success: false,
          error: 'connectionFailed',
        });
      });

      it('lets the same token take the code back after a crash', async () => {
        const crashed = await hostWithToken();
        const old = await joinAs('ann');
        const oldHears = listenPlayer(old);
        await vi.advanceTimersByTimeAsync(0);
        network.crash(HOST_ID);

        const reborn = expectOk(
          await network.createTransport({ peerId: 'host-reloaded' }).host(CODE, {
            brokerToken: TOKEN,
          }),
        );
        const heard = listen(reborn);
        const ben = await joinAs('ben');
        ben.send(JOIN);
        await vi.advanceTimersByTimeAsync(0);
        crashed.broadcast(PING);
        reborn.broadcast(PING_TWO);
        await vi.advanceTimersByTimeAsync(1_000);

        expect(heard.connected).toEqual(['ben']);
        expect(heard.messages).toEqual([JOIN]);
        expect(oldHears.messages).toEqual([]);
        expect(oldHears.ended).toEqual([]);
      });

      it('refuses a different token on a crashed code', async () => {
        await hostWithToken();
        network.crash(HOST_ID);

        expect(await network.createTransport().host(CODE, { brokerToken: OTHER_TOKEN })).toEqual({
          success: false,
          error: 'codeTaken',
        });
      });

      it('lets the same token displace a live host, which keeps its own players', async () => {
        const old = await hostWithToken();
        const oldHeard = listen(old);
        const ann = await joinAs('ann');
        const annHears = listenPlayer(ann);
        await vi.advanceTimersByTimeAsync(0);

        const reborn = expectOk(await network.createTransport().host(CODE, { brokerToken: TOKEN }));
        const heard = listen(reborn);
        const ben = await joinAs('ben');
        ben.send(JOIN);
        ann.send({ type: 'join', name: 'Still Ann' });
        old.send('ann' as PeerId, PING);
        reborn.broadcast(PING_TWO);
        await vi.advanceTimersByTimeAsync(1_000);

        expect(heard.connected).toEqual(['ben']);
        expect(heard.messages).toEqual([JOIN]);
        expect(oldHeard.messages).toEqual([{ type: 'join', name: 'Still Ann' }]);
        expect(oldHeard.disconnected).toEqual([]);
        expect(annHears.messages).toEqual([PING]);
        expect(annHears.ended).toEqual([]);
      });

      it('lets a displaced host take the code back with the same token', async () => {
        const old = await hostWithToken();
        const reborn = expectOk(await network.createTransport().host(CODE, { brokerToken: TOKEN }));

        expect(await old.reregister()).toEqual({ success: true, data: undefined });
        const heard = listen(old);
        const ann = await joinAs('ann');
        ann.send(JOIN);
        await vi.advanceTimersByTimeAsync(0);

        expect(heard.messages).toEqual([JOIN]);
        expect(await reborn.reregister()).toEqual({ success: true, data: undefined });
      });

      it('refuses a malformed token like the adapter', async () => {
        expect(await network.createTransport().host(CODE, { brokerToken: 'x&token=y' })).toEqual({
          success: false,
          error: 'connectionFailed',
        });
      });

      it('keeps a crashed host silent when its link is restored', async () => {
        const host = await hostWithToken();
        const heard = listen(host);
        const ann = await joinAs('ann');
        await vi.advanceTimersByTimeAsync(0);
        network.crash(HOST_ID);

        network.restoreLink(HOST_ID);
        ann.send(JOIN);
        await vi.advanceTimersByTimeAsync(1_000);

        expect(heard.messages).toEqual([]);
      });

      it('delivers nothing from a crashed host, not even a broadcast', async () => {
        const host = await hostWithToken();
        const ann = await joinAs('ann');
        const annHears = listenPlayer(ann);
        await vi.advanceTimersByTimeAsync(0);
        network.crash(HOST_ID);

        host.broadcast(PING);
        host.send('ann' as PeerId, PING_TWO);
        await vi.advanceTimersByTimeAsync(1_000);

        expect(annHears.messages).toEqual([]);
      });

      it('loses a host message that was on its way when the link dropped', async () => {
        const host = await hostWithToken();
        const player = await joinAs('ann');
        const hears = listenPlayer(player);
        await vi.advanceTimersByTimeAsync(0);
        network.setDelay('ann', 100);

        host.send('ann' as PeerId, PING);
        await vi.advanceTimersByTimeAsync(50);
        network.dropLink('ann');
        await vi.advanceTimersByTimeAsync(1_000);

        expect(hears.messages).toEqual([]);
      });

      it('loses a player close that was on its way when the link dropped', async () => {
        const host = await hostWithToken();
        const heard = listen(host);
        const player = await joinAs('ann');
        await vi.advanceTimersByTimeAsync(0);
        network.setDelay('ann', 100);

        player.close();
        await vi.advanceTimersByTimeAsync(50);
        network.dropLink('ann');
        await vi.advanceTimersByTimeAsync(1_000);

        expect(heard.disconnected).toEqual([]);
      });

      it('keeps a rejoined peer seated when its earlier connection closes', async () => {
        const host = await hostWithToken();
        const first = await joinAs('ann');
        await vi.advanceTimersByTimeAsync(0);
        const second = await joinAs('ann');
        const hears = listenPlayer(second);
        await vi.advanceTimersByTimeAsync(0);

        first.close();
        await vi.advanceTimersByTimeAsync(0);
        host.send('ann' as PeerId, PING);
        await vi.advanceTimersByTimeAsync(0);

        expect(hears.messages).toEqual([PING]);
      });

      it('never lets a host that sent no token be reclaimed', async () => {
        await hostWithToken(null);
        network.crash(HOST_ID);

        expect(await network.createTransport().host(CODE, { brokerToken: TOKEN })).toEqual({
          success: false,
          error: 'codeTaken',
        });
      });

      it('lets the same token take back a code whose host lost its link', async () => {
        await hostWithToken();
        network.dropLink(HOST_ID);

        const reborn = await network.createTransport().host(CODE, { brokerToken: TOKEN });

        expect(reborn.success).toBe(true);
      });
    });

    describe('reregister', () => {
      it('succeeds for a healthy host and keeps its players', async () => {
        const host = await hostWithToken();
        const heard = listen(host);
        const player = await joinAs('ann');
        await vi.advanceTimersByTimeAsync(0);

        expect(await host.reregister()).toEqual({ success: true, data: undefined });
        player.send(JOIN);
        await vi.advanceTimersByTimeAsync(0);

        expect(heard.messages).toEqual([JOIN]);
        expect(heard.disconnected).toEqual([]);
      });

      it('reports brokerUnreachable while the host link is down, then succeeds once restored', async () => {
        const host = await hostWithToken();
        network.dropLink(HOST_ID);

        expect(await host.reregister()).toEqual({ success: false, error: 'brokerUnreachable' });

        network.restoreLink(HOST_ID);
        expect(await host.reregister()).toEqual({ success: true, data: undefined });
      });

      it('reports brokerUnreachable while the broker is offline, then succeeds online', async () => {
        const host = await hostWithToken();
        network.goOffline();

        expect(await host.reregister()).toEqual({ success: false, error: 'brokerUnreachable' });

        network.goOnline();
        expect(await host.reregister()).toEqual({ success: true, data: undefined });
      });

      it('reports connectionFailed after a crash and after close', async () => {
        const crashed = await hostWithToken();
        network.crash(HOST_ID);
        expect(await crashed.reregister()).toEqual({ success: false, error: 'connectionFailed' });

        const second = await network.createTransport().host(CODE, { brokerToken: TOKEN });
        expect(second.success).toBe(true);
        if (!second.success) return;
        second.data.close();
        expect(await second.data.reregister()).toEqual({
          success: false,
          error: 'connectionFailed',
        });
      });
    });

    describe('goOnline', () => {
      it('lets hosting and joining work again', async () => {
        const host = await hostWithToken();
        network.goOffline();
        expect((await network.createTransport().join(CODE)).success).toBe(false);

        network.goOnline();

        expect((await network.createTransport().join(CODE)).success).toBe(true);
        host.close();
        expect((await network.createTransport().host(CODE)).success).toBe(true);
      });
    });
  });
});
