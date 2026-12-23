import { randomBytes } from 'node:crypto';
import {
  chromium,
  expect,
  test,
  type BrowserContext,
  type Page,
  type WebSocket as BrowserSocket,
} from '@playwright/test';
import type { HarnessApi } from '../harness/transport';
import { LAST_MESSAGE_TIMEOUT_MS } from '../src/domain/transport';
import type { RoomCode } from '../src/domain/types';
import { brokerLists, freePort, startBroker, startSilentListener, type Broker } from './peerServer';

type Received = HarnessApi['receivedFromPlayers'][number];
type RawSerialization = 'json' | 'binary' | 'constructor';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SETTLE = { timeout: 15_000 };
const DISCONNECT = { timeout: 45_000 };
const LONG_TEST = 120_000;
const BROKER_PORT = 9000;
const OK = { success: true };
const BACKLOG = 100;

const hostIdOf = (code: RoomCode): string => `buzzerk-${code}`;

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function randomCode(): string {
  return Array.from({ length: 4 }, () =>
    CODE_ALPHABET.charAt(Math.floor(Math.random() * CODE_ALPHABET.length)),
  ).join('');
}

async function openParticipant(context: BrowserContext, query = ''): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`harness/transport.html${query}`);
  return page;
}

const newBrokerToken = (): string => randomBytes(32).toString('base64url');

function tryHost(
  page: Page,
  code: string,
  brokerToken?: string,
): ReturnType<Window['harness']['host']> {
  return page.evaluate((args) => window.harness.host(args.roomCode, false, args.brokerToken), {
    roomCode: code,
    brokerToken,
  });
}

async function hostRoom(page: Page, code: string, greet = false): Promise<void> {
  expect(
    await page.evaluate((args) => window.harness.host(args.roomCode, args.greet), {
      roomCode: code,
      greet,
    }),
  ).toEqual(OK);
}

async function joinRoom(page: Page, code: string): Promise<void> {
  expect(await page.evaluate((roomCode) => window.harness.join(roomCode), code)).toEqual(OK);
}

async function sendJoin(page: Page, name: string): Promise<void> {
  await page.evaluate(
    (playerName) => window.harness.sendToHost({ type: 'join', name: playerName }),
    name,
  );
}

function peerOf(received: readonly Received[], name: string): string {
  const entry = received.find((item) => item.message.type === 'join' && item.message.name === name);
  if (entry === undefined) throw new Error(`no join message from ${name}`);
  return entry.peer;
}

async function seatedPeer(host: Page, name: string): Promise<string> {
  await expect
    .poll(
      () =>
        host.evaluate(
          (playerName) =>
            window.harness.receivedFromPlayers.some(
              (item) => item.message.type === 'join' && item.message.name === playerName,
            ),
          name,
        ),
      SETTLE,
    )
    .toBe(true);
  return peerOf(await host.evaluate(() => window.harness.receivedFromPlayers), name);
}

async function seatPlayer(
  context: BrowserContext,
  code: string,
  name: string,
  query = '',
): Promise<Page> {
  const player = await openParticipant(context, query);
  await joinRoom(player, code);
  await sendJoin(player, name);
  return player;
}

async function openRaw(
  page: Page,
  code: string,
  slot: string,
  serialization: RawSerialization = 'json',
  peerName = slot,
): Promise<void> {
  await page.evaluate(
    (args) => window.harness.openRaw(args.code, args.slot, args.serialization, args.peerName),
    { code, slot, serialization, peerName },
  );
}

async function sendOnRaw(page: Page, slot: string, payload: unknown): Promise<void> {
  await page.evaluate((args) => window.harness.sendOnRaw(args.slot, args.payload), {
    slot,
    payload,
  });
}

function rawState(page: Page, slot: string): Promise<string | undefined> {
  return page.evaluate((name) => window.harness.rawState(name), slot);
}

// Chromium sometimes delivers a data channel that is already open and then fires 'open' twice.
function repeatIncomingChannelOpen(): void {
  const Native = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Native {
    constructor(configuration?: RTCConfiguration) {
      super(configuration);
      this.addEventListener('datachannel', ({ channel }) => {
        channel.addEventListener(
          'open',
          () => {
            setTimeout(() => {
              channel.dispatchEvent(new Event('open'));
              document.documentElement.dataset.repeatedOpen = 'true';
            });
          },
          { once: true },
        );
      });
    }
  };
}

// Chromium reports an incoming channel as open too early and loses what is sent before it is ready.
function loseSendsUntilFirstMessage(): void {
  const Native = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Native {
    constructor(configuration?: RTCConfiguration) {
      super(configuration);
      this.addEventListener('datachannel', ({ channel }) => {
        let ready = false;
        const send = channel.send.bind(channel) as (data: unknown) => void;
        channel.send = (data: unknown) => {
          if (ready) send(data);
        };
        channel.addEventListener('message', () => {
          ready = true;
        });
      });
    }
  };
}

function countPeerConnections(): void {
  const Native = window.RTCPeerConnection;
  let count = 0;
  window.RTCPeerConnection = class extends Native {
    constructor(configuration?: RTCConfiguration) {
      super(configuration);
      count += 1;
      document.documentElement.dataset.peerConnections = String(count);
    }
  };
}

function blockIce(): void {
  Object.defineProperty(RTCPeerConnection.prototype, 'onicecandidate', {
    configurable: true,
    get: () => null,
    set: () => undefined,
  });
  RTCPeerConnection.prototype.addIceCandidate = () => Promise.resolve();
}

declare global {
  interface Window {
    openConnections: () => number;
    reportFullChannels: boolean;
  }
}

function trackOpenConnections(): void {
  const Native = window.RTCPeerConnection;
  const created: RTCPeerConnection[] = [];
  window.RTCPeerConnection = class extends Native {
    constructor(configuration?: RTCConfiguration) {
      super(configuration);
      created.push(this);
    }
  };
  window.openConnections = () =>
    created.filter((connection) => connection.connectionState !== 'closed').length;
}

// Makes PeerJS hold messages in its own queue, as it does above 8 MB.
function fakeFullChannels(): void {
  window.reportFullChannels = false;
  const native = Object.getOwnPropertyDescriptor(RTCDataChannel.prototype, 'bufferedAmount');
  Object.defineProperty(RTCDataChannel.prototype, 'bufferedAmount', {
    configurable: true,
    get(this: RTCDataChannel): unknown {
      return window.reportFullChannels ? Number.MAX_SAFE_INTEGER : native?.get?.call(this);
    },
  });
}

// Makes PeerJS refuse the first room-closed message as too big, which clears that data channel.
function oversizeFirstRoomClosed(): void {
  const native = TextEncoder.prototype.encode;
  let refused = false;
  TextEncoder.prototype.encode = function (input?: string) {
    if (refused || !input?.includes('"roomClosed"')) return native.call(this, input);
    refused = true;
    return new Uint8Array(20_000);
  };
}

async function openTrackedHost(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript(trackOpenConnections);
  await page.addInitScript(fakeFullChannels);
  await page.goto('harness/transport.html');
  return page;
}

// Resolves with the start time and how long the host kept any connection open.
function closeRoomAndWait(
  host: Page,
): Promise<{ readonly startedAt: number; readonly tookMs: number }> {
  return host.evaluate(async () => {
    const startedAt = Date.now();
    window.harness.closeAfter({ type: 'roomClosed' });
    while (window.openConnections() > 0 && Date.now() - startedAt < 10_000) {
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
    return { startedAt, tookMs: Date.now() - startedAt };
  });
}

function sendBacklog(host: Page): Promise<void> {
  return host.evaluate((count) => {
    const padding = 'x'.repeat(10_000);
    for (let pingId = 1; pingId <= count; pingId += 1) {
      const padded = { type: 'syncPing', pingId, padding } as const;
      window.harness.broadcast(padded);
    }
  }, BACKLOG);
}

async function arrivalsOn(page: Page, link: string): Promise<HarnessApi['arrivals']> {
  const all = await page.evaluate(() => window.harness.arrivals);
  return all.filter((arrival) => arrival.link === link);
}

async function expectClosedAfterMessage(page: Page, link: string): Promise<void> {
  await expect
    .poll(async () => (await arrivalsOn(page, link)).slice(-2).map(({ event }) => event), SETTLE)
    .toEqual(['roomClosed', 'disconnected']);
}

async function expectConnected(host: Page, count: number): Promise<void> {
  await expect
    .poll(() => host.evaluate(() => window.harness.connectedPeers.length), SETTLE)
    .toBe(count);
}

test.describe('peer transport', () => {
  test('host opens a room', async ({ context }) => {
    const host = await openParticipant(context);

    await hostRoom(host, randomCode());
  });

  test('two players join and the host sees two distinct peers', async ({ context }) => {
    const code = randomCode();
    const host = await openParticipant(context);
    const ada = await openParticipant(context);
    const ben = await openParticipant(context);

    await hostRoom(host, code);
    await joinRoom(ada, code);
    await joinRoom(ben, code);

    await expect
      .poll(() => host.evaluate(() => window.harness.connectedPeers.length), SETTLE)
      .toBe(2);
    const peers = await host.evaluate(() => window.harness.connectedPeers);
    expect(new Set(peers).size).toBe(2);
  });

  test('player messages reach the host tagged by sender and host sends reach only their target', async ({
    context,
  }) => {
    const code = randomCode();
    const host = await openParticipant(context);
    const ada = await openParticipant(context);
    const ben = await openParticipant(context);
    await hostRoom(host, code);
    await joinRoom(ada, code);
    await joinRoom(ben, code);

    await sendJoin(ada, 'Ada');
    await sendJoin(ben, 'Ben');
    await expect
      .poll(() => host.evaluate(() => window.harness.receivedFromPlayers.length), SETTLE)
      .toBe(2);
    const received = await host.evaluate(() => window.harness.receivedFromPlayers);
    const adaPeer = peerOf(received, 'Ada');
    const benPeer = peerOf(received, 'Ben');
    expect(adaPeer).not.toBe(benPeer);

    await host.evaluate(
      (peer) => window.harness.sendToPeer(peer, { type: 'syncPing', pingId: 7 }),
      adaPeer,
    );
    await host.evaluate(() => window.harness.broadcast({ type: 'syncPing', pingId: 8 }));
    await expect
      .poll(() => ada.evaluate(() => window.harness.receivedFromHost), SETTLE)
      .toEqual([
        { type: 'syncPing', pingId: 7 },
        { type: 'syncPing', pingId: 8 },
      ]);
    await expect
      .poll(() => ben.evaluate(() => window.harness.receivedFromHost), SETTLE)
      .toEqual([{ type: 'syncPing', pingId: 8 }]);
  });

  test('an invalid raw payload is dropped while a later valid payload arrives', async ({
    context,
  }) => {
    const code = randomCode();
    const host = await openParticipant(context);
    const raw = await openParticipant(context);
    await hostRoom(host, code);

    await raw.evaluate((roomCode) => window.harness.sendRaw(roomCode, { type: 'bogus' }), code);
    await raw.evaluate(
      (roomCode) => window.harness.sendRaw(roomCode, { type: 'join', name: 'Raw' }),
      code,
    );

    await expect
      .poll(() => host.evaluate(() => window.harness.receivedFromPlayers), SETTLE)
      .toEqual([{ peer: expect.any(String), message: { type: 'join', name: 'Raw' } }]);
  });

  test('joining an unhosted code reports roomNotFound', async ({ context }) => {
    const player = await openParticipant(context);

    expect(
      await player.evaluate((roomCode) => window.harness.join(roomCode), randomCode()),
    ).toEqual({ success: false, error: 'roomNotFound' });
  });

  test('hosting a code that is already hosted reports codeTaken', async ({ context }) => {
    const code = randomCode();
    const first = await openParticipant(context);
    const second = await openParticipant(context);
    await hostRoom(first, code);

    expect(await second.evaluate((roomCode) => window.harness.host(roomCode), code)).toEqual({
      success: false,
      error: 'codeTaken',
    });
  });

  test('a player closing makes the host see exactly one disconnect for that player', async ({
    context,
  }) => {
    const code = randomCode();
    const host = await openParticipant(context);
    const ada = await openParticipant(context);
    const ben = await openParticipant(context);
    await hostRoom(host, code);
    await joinRoom(ada, code);
    await joinRoom(ben, code);
    await sendJoin(ada, 'Ada');
    await sendJoin(ben, 'Ben');
    await expect
      .poll(() => host.evaluate(() => window.harness.receivedFromPlayers.length), SETTLE)
      .toBe(2);
    const adaPeer = peerOf(await host.evaluate(() => window.harness.receivedFromPlayers), 'Ada');

    await ada.evaluate(() => window.harness.close());

    await expect
      .poll(() => host.evaluate(() => window.harness.disconnectedPeers), SETTLE)
      .toEqual([adaPeer]);
  });

  test('closing the host makes each player see exactly one disconnect', async ({ context }) => {
    const code = randomCode();
    const host = await openParticipant(context);
    const ada = await openParticipant(context);
    const ben = await openParticipant(context);
    await hostRoom(host, code);
    await joinRoom(ada, code);
    await joinRoom(ben, code);
    await expect
      .poll(() => host.evaluate(() => window.harness.connectedPeers.length), SETTLE)
      .toBe(2);

    await host.evaluate(() => window.harness.close());

    await expect.poll(() => ada.evaluate(() => window.harness.ownDisconnects), SETTLE).toBe(1);
    await expect.poll(() => ben.evaluate(() => window.harness.ownDisconnects), SETTLE).toBe(1);
  });

  test('an unused broker port yields brokerUnreachable for host and join', async ({ context }) => {
    const code = randomCode();
    const page = await openParticipant(context, '?port=9999&timeoutMs=3000');

    expect(await page.evaluate((roomCode) => window.harness.host(roomCode), code)).toEqual({
      success: false,
      error: 'brokerUnreachable',
    });
    expect(await page.evaluate((roomCode) => window.harness.join(roomCode), code)).toEqual({
      success: false,
      error: 'brokerUnreachable',
    });
  });

  test('a broker that never answers gives brokerUnreachable at the timeout for host and join', async ({
    context,
  }) => {
    const port = await freePort();
    const stop = await startSilentListener(port);
    try {
      const page = await openParticipant(context, `?port=${port}&timeoutMs=3000`);
      const code = randomCode();

      expect(await page.evaluate((roomCode) => window.harness.host(roomCode), code)).toEqual({
        success: false,
        error: 'brokerUnreachable',
      });
      expect(await page.evaluate((roomCode) => window.harness.join(roomCode), code)).toEqual({
        success: false,
        error: 'brokerUnreachable',
      });
    } finally {
      await stop();
    }
  });

  test('a player page that closes makes the host see exactly one disconnect for it', async ({
    context,
  }) => {
    test.setTimeout(LONG_TEST);
    const code = randomCode();
    const host = await openParticipant(context);
    const ben = await openParticipant(context);
    await hostRoom(host, code);
    await joinRoom(ben, code);
    await sendJoin(ben, 'Ben');
    const ada = await seatPlayer(context, code, 'Ada');
    const adaPeer = await seatedPeer(host, 'Ada');

    await ada.close();

    await expect
      .poll(() => host.evaluate(() => window.harness.disconnectedPeers), DISCONNECT)
      .toEqual([adaPeer]);
    await pause(3_000);
    expect(await host.evaluate(() => window.harness.disconnectedPeers)).toEqual([adaPeer]);
  });

  test('a host page that closes makes each player see exactly one disconnect', async ({
    context,
  }) => {
    test.setTimeout(LONG_TEST);
    const code = randomCode();
    const host = await openParticipant(context);
    const ada = await openParticipant(context);
    const ben = await openParticipant(context);
    await hostRoom(host, code);
    await joinRoom(ada, code);
    await joinRoom(ben, code);
    await expect
      .poll(() => host.evaluate(() => window.harness.connectedPeers.length), SETTLE)
      .toBe(2);

    await host.close();

    await expect.poll(() => ada.evaluate(() => window.harness.ownDisconnects), DISCONNECT).toBe(1);
    await expect.poll(() => ben.evaluate(() => window.harness.ownDisconnects), DISCONNECT).toBe(1);
    await pause(3_000);
    expect(await ada.evaluate(() => window.harness.ownDisconnects)).toBe(1);
    expect(await ben.evaluate(() => window.harness.ownDisconnects)).toBe(1);
  });

  test('a player close does not notify its own handler and host close runs no host handler', async ({
    context,
  }) => {
    test.setTimeout(LONG_TEST);
    const code = randomCode();
    const host = await openParticipant(context);
    await hostRoom(host, code);
    const ada = await seatPlayer(context, code, 'Ada');
    const ben = await seatPlayer(context, code, 'Ben');
    const adaPeer = await seatedPeer(host, 'Ada');
    await expect
      .poll(() => host.evaluate(() => window.harness.connectedPeers.length), SETTLE)
      .toBe(2);

    await ada.evaluate(() => window.harness.close());
    expect(await ada.evaluate(() => window.harness.ownDisconnects)).toBe(0);
    await expect
      .poll(() => host.evaluate(() => window.harness.disconnectedPeers), DISCONNECT)
      .toEqual([adaPeer]);

    await host.evaluate(() => window.harness.close());
    await expect.poll(() => ben.evaluate(() => window.harness.ownDisconnects), DISCONNECT).toBe(1);
    expect(await host.evaluate(() => window.harness.disconnectedPeers)).toEqual([adaPeer]);
  });

  test('the host can disconnect one player, once, without touching the others', async ({
    context,
  }) => {
    test.setTimeout(LONG_TEST);
    const code = randomCode();
    const host = await openParticipant(context);
    await hostRoom(host, code);
    const ada = await seatPlayer(context, code, 'Ada');
    const ben = await seatPlayer(context, code, 'Ben');
    const adaPeer = await seatedPeer(host, 'Ada');
    await seatedPeer(host, 'Ben');

    await host.evaluate((peer) => {
      window.harness.disconnectPeer(peer);
      window.harness.disconnectPeer(peer);
    }, adaPeer);

    await expect.poll(() => ada.evaluate(() => window.harness.ownDisconnects), DISCONNECT).toBe(1);
    await pause(500);
    expect(await host.evaluate(() => window.harness.disconnectedPeers)).toEqual([adaPeer]);
    expect(await ben.evaluate(() => window.harness.ownDisconnects)).toBe(0);
  });

  test('connections that never open count towards the cap of 24 until they time out', async ({
    context,
  }) => {
    test.setTimeout(LONG_TEST);
    const code = randomCode();
    const host = await context.newPage();
    await host.addInitScript(countPeerConnections);
    await host.goto('harness/transport.html?timeoutMs=8000');
    await hostRoom(host, code);
    const connectionCount = (): Promise<number> =>
      host.evaluate(() => Number(document.documentElement.dataset.peerConnections ?? 0));
    // PeerJS opens one connection of its own to probe for browser support.
    const probes = await connectionCount();
    const stuck = await context.newPage();
    await stuck.addInitScript(blockIce);
    await stuck.goto('harness/transport.html');
    const ada = await openParticipant(context);
    const ben = await openParticipant(context, '?timeoutMs=2500');

    await stuck.evaluate(async (roomCode) => {
      for (let index = 0; index < 23; index += 1) {
        await window.harness.openRaw(roomCode, `stuck-${index}`, 'json', 'stuck');
      }
    }, code);
    await expect.poll(connectionCount, SETTLE).toBe(probes + 23);
    await joinRoom(ada, code);
    expect(await ben.evaluate((roomCode) => window.harness.join(roomCode), code)).toEqual({
      success: false,
      error: 'connectionFailed',
    });

    await pause(6_000);
    await joinRoom(ben, code);
    expect(await host.evaluate(() => window.harness.disconnectedPeers)).toEqual([]);
  });

  test('a second connection from an already connected peer is refused without events', async ({
    context,
  }) => {
    test.setTimeout(LONG_TEST);
    const code = randomCode();
    const host = await openParticipant(context);
    const raw = await openParticipant(context);
    await hostRoom(host, code);
    await openRaw(raw, code, 'first', 'json', 'dup');
    await expect.poll(() => rawState(raw, 'first'), SETTLE).toBe('open');
    await sendOnRaw(raw, 'first', { type: 'join', name: 'Dup' });
    await expect
      .poll(() => host.evaluate(() => window.harness.connectedPeers.length), SETTLE)
      .toBe(1);

    await openRaw(raw, code, 'second', 'json', 'dup');
    await expect.poll(() => rawState(raw, 'second'), SETTLE).toBe('closed');
    await sendOnRaw(raw, 'first', { type: 'join', name: 'Dup again' });

    await expect
      .poll(
        () =>
          host.evaluate(
            (name) =>
              window.harness.receivedFromPlayers.some(
                (item) => item.message.type === 'join' && item.message.name === name,
              ),
            'Dup again',
          ),
        SETTLE,
      )
      .toBe(true);
    expect(await host.evaluate(() => window.harness.connectedPeers.length)).toBe(1);
    expect(await host.evaluate(() => window.harness.disconnectedPeers)).toEqual([]);
    expect(await rawState(raw, 'first')).toBe('open');
  });

  test('a repeated open on an incoming data channel keeps the player connected', async ({
    context,
  }) => {
    const code = randomCode();
    const host = await context.newPage();
    await host.addInitScript(repeatIncomingChannelOpen);
    await host.goto('harness/transport.html');
    await hostRoom(host, code);

    const ada = await seatPlayer(context, code, 'Ada');
    await expect(host.locator('html')).toHaveAttribute('data-repeated-open', 'true', SETTLE);
    const adaPeer = await seatedPeer(host, 'Ada');
    await host.evaluate(
      (peer) => window.harness.sendToPeer(peer, { type: 'syncPing', pingId: 3 }),
      adaPeer,
    );
    await expect
      .poll(() => ada.evaluate(() => window.harness.receivedFromHost), SETTLE)
      .toEqual([{ type: 'syncPing', pingId: 3 }]);
    await sendJoin(ada, 'Ada again');
    await seatedPeer(host, 'Ada again');

    expect(await host.evaluate(() => window.harness.connectedPeers)).toEqual([adaPeer]);
    expect(await host.evaluate(() => window.harness.disconnectedPeers)).toEqual([]);
  });

  test('a message sent from onPeerConnected arrives when the channel opens before it can send', async ({
    context,
  }) => {
    const code = randomCode();
    const host = await context.newPage();
    await host.addInitScript(loseSendsUntilFirstMessage);
    await host.goto('harness/transport.html');
    await hostRoom(host, code, true);

    const ada = await seatPlayer(context, code, 'Ada');
    await seatedPeer(host, 'Ada');

    await expect
      .poll(() => ada.evaluate(() => window.harness.receivedFromHost), SETTLE)
      .toEqual([{ type: 'syncPing', pingId: 0 }]);
  });

  test('binary and constructor-serialized connections are refused and host close still works', async ({
    context,
  }) => {
    test.setTimeout(LONG_TEST);
    const code = randomCode();
    const host = await openParticipant(context);
    const raw = await openParticipant(context);
    await hostRoom(host, code);
    await openRaw(raw, code, 'binary', 'binary', 'binary-peer');
    await openRaw(raw, code, 'spoofed', 'constructor', 'spoofed-peer');
    const ada = await seatPlayer(context, code, 'Ada');
    await expect
      .poll(() => host.evaluate(() => window.harness.connectedPeers.length), SETTLE)
      .toBe(1);
    await pause(1_500);
    expect(await rawState(raw, 'binary')).not.toBe('open');
    expect(await host.evaluate(() => window.harness.connectedPeers.length)).toBe(1);

    await host.evaluate(() => window.harness.close());

    await expect.poll(() => ada.evaluate(() => window.harness.ownDisconnects), DISCONNECT).toBe(1);
  });

  test('with ICE blocked, join reports connectionFailed near the timeout and closes its broker socket', async ({
    context,
  }) => {
    test.setTimeout(LONG_TEST);
    const code = randomCode();
    const host = await openParticipant(context);
    await hostRoom(host, code);
    const player = await context.newPage();
    const brokerSockets: BrowserSocket[] = [];
    player.on('websocket', (socket) => {
      if (socket.url().includes(`localhost:${BROKER_PORT}`)) brokerSockets.push(socket);
    });
    await player.addInitScript(blockIce);
    await player.goto('harness/transport.html?timeoutMs=4000');

    const started = Date.now();
    expect(await player.evaluate((roomCode) => window.harness.join(roomCode), code)).toEqual({
      success: false,
      error: 'connectionFailed',
    });
    const elapsed = Date.now() - started;

    expect(elapsed).toBeGreaterThanOrEqual(3_000);
    expect(elapsed).toBeLessThan(12_000);
    expect(brokerSockets.length).toBeGreaterThan(0);
    await expect.poll(() => brokerSockets.every((socket) => socket.isClosed()), SETTLE).toBe(true);
  });

  test('a broker restart keeps an existing player connected and lets a new player join', async ({
    context,
  }) => {
    test.setTimeout(LONG_TEST);
    const port = await freePort();
    const query = `?port=${port}`;
    const code = randomCode();
    let broker: Broker | undefined = await startBroker(port);
    try {
      const host = await openParticipant(context, query);
      await hostRoom(host, code);
      const ada = await seatPlayer(context, code, 'Ada', query);
      await expect
        .poll(() => host.evaluate(() => window.harness.connectedPeers.length), SETTLE)
        .toBe(1);

      await broker.stop();
      broker = undefined;
      await pause(4_000);
      expect(await ada.evaluate(() => window.harness.ownDisconnects)).toBe(0);
      expect(await host.evaluate(() => window.harness.disconnectedPeers)).toEqual([]);

      broker = await startBroker(port);
      await expect.poll(() => brokerLists(port, hostIdOf(code as RoomCode)), DISCONNECT).toBe(true);
      const ben = await seatPlayer(context, code, 'Ben', query);
      await expect
        .poll(() => host.evaluate(() => window.harness.connectedPeers.length), SETTLE)
        .toBe(2);
      await host.evaluate(() => window.harness.broadcast({ type: 'syncPing', pingId: 21 }));
      await expect
        .poll(() => ben.evaluate(() => window.harness.receivedFromHost), SETTLE)
        .toEqual([{ type: 'syncPing', pingId: 21 }]);
      await expect
        .poll(() => ada.evaluate(() => window.harness.receivedFromHost), SETTLE)
        .toEqual([{ type: 'syncPing', pingId: 21 }]);
    } finally {
      await broker?.stop();
    }
  });

  test.describe('recovery', () => {
    test('a host takes its code back with its saved token while the broker still holds the old registration', async ({
      context,
    }) => {
      const code = randomCode();
      const token = newBrokerToken();
      const stale = await openParticipant(context);
      expect(await tryHost(stale, code, token)).toEqual(OK);
      const reborn = await openParticipant(context);

      const startedAt = Date.now();
      expect(await tryHost(reborn, code, token)).toEqual(OK);
      expect(Date.now() - startedAt).toBeLessThan(8_000);

      const ada = await seatPlayer(context, code, 'Ada');
      await seatedPeer(reborn, 'Ada');
      await reborn.evaluate(() => window.harness.broadcast({ type: 'syncPing', pingId: 31 }));
      await expect
        .poll(() => ada.evaluate(() => window.harness.receivedFromHost), SETTLE)
        .toEqual([{ type: 'syncPing', pingId: 31 }]);
      expect(await stale.evaluate(() => window.harness.receivedFromPlayers)).toEqual([]);
    });

    test('a host takes its code back with its saved token after the old page is gone', async ({
      context,
    }) => {
      const port = await freePort();
      const query = `?port=${port}`;
      const code = randomCode();
      const token = newBrokerToken();
      const broker = await startBroker(port);
      try {
        const old = await openParticipant(context, query);
        expect(await tryHost(old, code, token)).toEqual(OK);
        await old.close();
        const reborn = await openParticipant(context, query);

        expect(await tryHost(reborn, code, token)).toEqual(OK);
        expect(await brokerLists(port, hostIdOf(code as RoomCode))).toBe(true);
      } finally {
        await broker.stop();
      }
    });

    test('a different token, or none, does not take a held code', async ({ context }) => {
      const code = randomCode();
      const holder = await openParticipant(context);
      expect(await tryHost(holder, code, newBrokerToken())).toEqual(OK);
      const other = await openParticipant(context);

      expect(await tryHost(other, code, newBrokerToken())).toEqual({
        success: false,
        error: 'codeTaken',
      });
      expect(await tryHost(other, code)).toEqual({ success: false, error: 'codeTaken' });
    });

    test('a token that is not in the saved format is refused before the broker is contacted', async ({
      context,
    }) => {
      const port = await freePort();
      const page = await openParticipant(context, `?port=${port}`);

      expect(await tryHost(page, randomCode(), 'x&token=y')).toEqual({
        success: false,
        error: 'connectionFailed',
      });
    });

    test('reclaiming against a broker that never answers gives brokerUnreachable at the timeout', async ({
      context,
    }) => {
      const port = await freePort();
      const stop = await startSilentListener(port);
      try {
        const page = await openParticipant(context, `?port=${port}&timeoutMs=3000`);

        const startedAt = Date.now();
        expect(await tryHost(page, randomCode(), newBrokerToken())).toEqual({
          success: false,
          error: 'brokerUnreachable',
        });
        expect(Date.now() - startedAt).toBeLessThan(6_000);
      } finally {
        await stop();
      }
    });

    test('registering again keeps connected players and leaves the code held', async ({
      context,
    }) => {
      const port = await freePort();
      const query = `?port=${port}`;
      const code = randomCode();
      const broker = await startBroker(port);
      try {
        const host = await openParticipant(context, query);
        expect(await tryHost(host, code, newBrokerToken())).toEqual(OK);
        const ada = await seatPlayer(context, code, 'Ada', query);
        await seatedPeer(host, 'Ada');

        expect(await host.evaluate(() => window.harness.reregister())).toEqual(OK);

        expect(await brokerLists(port, hostIdOf(code as RoomCode))).toBe(true);
        expect(await host.evaluate(() => window.harness.disconnectedPeers)).toEqual([]);
        expect(await ada.evaluate(() => window.harness.ownDisconnects)).toBe(0);
        const ben = await seatPlayer(context, code, 'Ben', query);
        await seatedPeer(host, 'Ben');
        await host.evaluate(() => window.harness.broadcast({ type: 'syncPing', pingId: 32 }));
        await expect
          .poll(() => ben.evaluate(() => window.harness.receivedFromHost), SETTLE)
          .toEqual([{ type: 'syncPing', pingId: 32 }]);
      } finally {
        await broker.stop();
      }
    });

    test('registering again after the broker went away fails while it is down and works once it is back', async ({
      context,
    }) => {
      test.setTimeout(LONG_TEST);
      const port = await freePort();
      const query = `?port=${port}&timeoutMs=4000`;
      const code = randomCode();
      let broker: Broker | undefined = await startBroker(port);
      try {
        const host = await openParticipant(context, query);
        expect(await tryHost(host, code, newBrokerToken())).toEqual(OK);
        const ada = await seatPlayer(context, code, 'Ada', query);
        await seatedPeer(host, 'Ada');

        await broker.stop();
        broker = undefined;
        expect(await host.evaluate(() => window.harness.reregister())).toEqual({
          success: false,
          error: 'brokerUnreachable',
        });

        broker = await startBroker(port);
        expect(await host.evaluate(() => window.harness.reregister())).toEqual(OK);
        await expect.poll(() => brokerLists(port, hostIdOf(code as RoomCode)), SETTLE).toBe(true);
        expect(await ada.evaluate(() => window.harness.ownDisconnects)).toBe(0);
      } finally {
        await broker?.stop();
      }
    });

    test('registering again reports codeTaken when another host took the code meanwhile', async ({
      context,
    }) => {
      test.setTimeout(LONG_TEST);
      const port = await freePort();
      const query = `?port=${port}&timeoutMs=4000`;
      const code = randomCode();
      let broker: Broker | undefined = await startBroker(port);
      try {
        const host = await openParticipant(context, query);
        expect(await tryHost(host, code, newBrokerToken())).toEqual(OK);
        await broker.stop();
        broker = await startBroker(port);
        const thief = await openParticipant(context, query);
        expect(await tryHost(thief, code, newBrokerToken())).toEqual(OK);

        expect(await host.evaluate(() => window.harness.reregister())).toEqual({
          success: false,
          error: 'codeTaken',
        });
      } finally {
        await broker?.stop();
      }
    });

    test('a displaced live host keeps its players, hears none of the new room, and can take the code back', async ({
      context,
    }) => {
      const port = await freePort();
      const query = `?port=${port}`;
      const code = randomCode();
      const token = newBrokerToken();
      const broker = await startBroker(port);
      try {
        const stale = await openParticipant(context, query);
        expect(await tryHost(stale, code, token)).toEqual(OK);
        const ada = await seatPlayer(context, code, 'Ada', query);
        await seatedPeer(stale, 'Ada');
        const reborn = await openParticipant(context, query);
        expect(await tryHost(reborn, code, token)).toEqual(OK);

        await sendJoin(ada, 'Ada again');
        await stale.evaluate(() => window.harness.broadcast({ type: 'syncPing', pingId: 41 }));
        await expect
          .poll(() => ada.evaluate(() => window.harness.receivedFromHost), SETTLE)
          .toEqual([{ type: 'syncPing', pingId: 41 }]);
        await expect
          .poll(
            async () =>
              (await stale.evaluate(() => window.harness.receivedFromPlayers)).map(
                ({ message }) => message.type,
              ),
            SETTLE,
          )
          .toEqual(['join', 'join']);
        expect(await ada.evaluate(() => window.harness.ownDisconnects)).toBe(0);
        expect(await stale.evaluate(() => window.harness.disconnectedPeers)).toEqual([]);
        expect(await reborn.evaluate(() => window.harness.receivedFromPlayers)).toEqual([]);
        const ben = await seatPlayer(context, code, 'Ben', query);
        await seatedPeer(reborn, 'Ben');
        expect(await stale.evaluate(() => window.harness.connectedPeers)).toHaveLength(1);

        expect(await stale.evaluate(() => window.harness.reregister())).toEqual(OK);
        const cy = await seatPlayer(context, code, 'Cy', query);
        await seatedPeer(stale, 'Cy');
        expect(await ben.evaluate(() => window.harness.ownDisconnects)).toBe(0);
        expect(await cy.evaluate(() => window.harness.ownDisconnects)).toBe(0);
      } finally {
        await broker.stop();
      }
    });

    test('registering again on a healthy host starts no reconnect timer', async ({ context }) => {
      const port = await freePort();
      const broker = await startBroker(port);
      try {
        const host = await context.newPage();
        await host.addInitScript(() => {
          const native = window.setTimeout.bind(window);
          const counts = { reconnect: 0 };
          Object.assign(window, { reconnectTimers: counts });
          window.setTimeout = ((handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
            if (delay === 2_000) counts.reconnect += 1;
            return native(handler, delay, ...rest);
          }) as typeof window.setTimeout;
        });
        await host.goto(`harness/transport.html?port=${port}`);
        expect(await tryHost(host, randomCode(), newBrokerToken())).toEqual(OK);

        expect(await host.evaluate(() => window.harness.reregister())).toEqual(OK);

        expect(
          await host.evaluate(
            () => (window as unknown as { reconnectTimers: { reconnect: number } }).reconnectTimers,
          ),
        ).toEqual({ reconnect: 0 });
      } finally {
        await broker.stop();
      }
    });

    test('closing while registering again is retrying ends it at once with a typed error', async ({
      context,
    }) => {
      test.setTimeout(LONG_TEST);
      const port = await freePort();
      let broker: Broker | undefined = await startBroker(port);
      let stopSilent: (() => Promise<void>) | undefined;
      try {
        const host = await openParticipant(context, `?port=${port}&timeoutMs=20000`);
        expect(await tryHost(host, randomCode(), newBrokerToken())).toEqual(OK);
        await broker.stop();
        broker = undefined;
        stopSilent = await startSilentListener(port);
        let sockets = 0;
        host.on('websocket', () => {
          sockets += 1;
        });

        const pending = host.evaluate(async () => {
          const outcome = await window.harness.reregister();
          return { outcome, at: Date.now() };
        });
        await pause(2_200);
        const closedAt = await host.evaluate(() => {
          window.harness.close();
          return Date.now();
        });
        const settled = await pending;
        const socketsAtClose = sockets;
        await pause(2_500);

        expect(settled.outcome).toEqual({ success: false, error: 'connectionFailed' });
        expect(settled.at - closedAt).toBeLessThan(500);
        expect(sockets).toBe(socketsAtClose);
      } finally {
        await stopSilent?.();
        await broker?.stop();
      }
    });

    test('registering again after close reports connectionFailed', async ({ context }) => {
      const host = await openParticipant(context);
      expect(await tryHost(host, randomCode(), newBrokerToken())).toEqual(OK);
      await host.evaluate(() => {
        window.harness.close();
      });

      expect(await host.evaluate(() => window.harness.reregister())).toEqual({
        success: false,
        error: 'connectionFailed',
      });
    });
  });

  test('an unsubscribed handler is not called on either side', async ({ context }) => {
    const code = randomCode();
    const host = await openParticipant(context);
    await hostRoom(host, code);
    const ada = await seatPlayer(context, code, 'Ada');
    await host.evaluate(() => window.harness.subscribeThenDrop('host'));
    await ada.evaluate(() => window.harness.subscribeThenDrop('player'));

    await sendJoin(ada, 'Ada');
    const adaPeer = await seatedPeer(host, 'Ada');
    await host.evaluate(
      (peer) => window.harness.sendToPeer(peer, { type: 'syncPing', pingId: 5 }),
      adaPeer,
    );

    await expect
      .poll(() => ada.evaluate(() => window.harness.receivedFromHost), SETTLE)
      .toEqual([{ type: 'syncPing', pingId: 5 }]);
    expect(await host.evaluate(() => window.harness.staleCalls)).toBe(0);
    expect(await ada.evaluate(() => window.harness.staleCalls)).toBe(0);
  });

  test('an invalid host message sent to a player is dropped', async ({ context }) => {
    const code = randomCode();
    const host = await openParticipant(context);
    await hostRoom(host, code);
    const ada = await seatPlayer(context, code, 'Ada');
    const adaPeer = await seatedPeer(host, 'Ada');

    await host.evaluate((peer) => window.harness.sendRawToPeer(peer, { type: 'bogus' }), adaPeer);
    await host.evaluate(() => window.harness.broadcast({ type: 'syncPing', pingId: 1 }));

    await expect
      .poll(() => ada.evaluate(() => window.harness.receivedFromHost), SETTLE)
      .toEqual([{ type: 'syncPing', pingId: 1 }]);
  });

  test('onPeerConnected fires once per player and a message sent from it arrives', async ({
    context,
  }) => {
    const code = randomCode();
    const host = await openParticipant(context);
    const ada = await openParticipant(context);
    await hostRoom(host, code, true);
    await joinRoom(ada, code);
    await sendJoin(ada, 'Ada');

    await expect
      .poll(() => ada.evaluate(() => window.harness.receivedFromHost), SETTLE)
      .toEqual([{ type: 'syncPing', pingId: 0 }]);
    await pause(1_000);
    expect(await host.evaluate(() => window.harness.connectedPeers.length)).toBe(1);
    expect(await ada.evaluate(() => window.harness.receivedFromHost)).toEqual([
      { type: 'syncPing', pingId: 0 },
    ]);
  });

  test('a last message reaches every peer behind a backlog, joined or not, before the end', async ({
    context,
  }) => {
    const code = randomCode();
    const host = await openTrackedHost(context);
    await hostRoom(host, code);
    const ada = await seatPlayer(context, code, 'Ada');
    const ben = await seatPlayer(context, code, 'Ben');
    const raw = await openParticipant(context);
    await openRaw(raw, code, 'silent');
    await expectConnected(host, 3);

    await sendBacklog(host);
    const { tookMs } = await closeRoomAndWait(host);

    for (const [page, link] of [
      [ada, 'player'],
      [ben, 'player'],
      [raw, 'silent'],
    ] as const) {
      await expectClosedAfterMessage(page, link);
      expect(await arrivalsOn(page, link)).toHaveLength(BACKLOG + 2);
    }
    expect(tookMs).toBeLessThan(LAST_MESSAGE_TIMEOUT_MS);
    expect(await host.evaluate(() => window.harness.disconnectedPeers)).toEqual([]);
  });

  test('a frozen peer delays neither the others nor the end beyond the limit, and the code is free at once', async ({
    context,
    baseURL,
  }) => {
    test.setTimeout(LONG_TEST);
    const code = randomCode();
    const host = await openTrackedHost(context);
    await hostRoom(host, code);
    const frozenBrowser = await chromium.launchServer();
    try {
      const { pid } = frozenBrowser.process();
      if (pid === undefined) throw new Error('the second browser has no process id');
      const remote = await chromium.connect(frozenBrowser.wsEndpoint());
      const frozenContext = await remote.newContext(baseURL === undefined ? {} : { baseURL });
      await seatPlayer(frozenContext, code, 'Frozen');
      const ada = await seatPlayer(context, code, 'Ada');
      const raw = await openParticipant(context);
      await openRaw(raw, code, 'silent');
      const next = await openParticipant(context);
      await expectConnected(host, 3);
      // Playwright starts each browser as a process group, so this stops its network process too.
      process.kill(-pid, 'SIGSTOP');

      const closing = closeRoomAndWait(host);
      await expectClosedAfterMessage(ada, 'player');
      await hostRoom(next, code);
      const hostedAt = Date.now();
      const { startedAt, tookMs } = await closing;

      expect(hostedAt - startedAt).toBeLessThan(LAST_MESSAGE_TIMEOUT_MS);
      await expectClosedAfterMessage(raw, 'silent');
      for (const [page, link] of [
        [ada, 'player'],
        [raw, 'silent'],
      ] as const) {
        const last = (await arrivalsOn(page, link)).at(-1);
        expect((last?.at ?? Infinity) - startedAt).toBeLessThan(LAST_MESSAGE_TIMEOUT_MS / 2);
      }
      expect(tookMs).toBeGreaterThanOrEqual(LAST_MESSAGE_TIMEOUT_MS - 50);
      expect(tookMs).toBeLessThan(LAST_MESSAGE_TIMEOUT_MS + 1_000);
    } finally {
      await frozenBrowser.kill();
    }
  });

  test('a last message that PeerJS itself holds back is still delivered', async ({ context }) => {
    const code = randomCode();
    const host = await openTrackedHost(context);
    await hostRoom(host, code);
    const ada = await seatPlayer(context, code, 'Ada');
    await expectConnected(host, 1);

    await host.evaluate(() => {
      window.reportFullChannels = true;
      setTimeout(() => {
        window.reportFullChannels = false;
      }, 200);
    });
    await closeRoomAndWait(host);

    await expectClosedAfterMessage(ada, 'player');
  });

  test('closing again after a last message neither cuts it off nor sends another', async ({
    context,
  }) => {
    const code = randomCode();
    const host = await openTrackedHost(context);
    await hostRoom(host, code);
    const ada = await seatPlayer(context, code, 'Ada');
    await expectConnected(host, 1);

    await sendBacklog(host);
    await host.evaluate(() => {
      window.harness.closeAfter({ type: 'roomClosed' });
      window.harness.closeAfter({ type: 'roomClosed' });
      window.harness.close();
    });

    await expectClosedAfterMessage(ada, 'player');
    expect(await arrivalsOn(ada, 'player')).toHaveLength(BACKLOG + 2);
  });

  test('a connection that is still being set up does not stop the last message to others', async ({
    context,
  }) => {
    const code = randomCode();
    const host = await openTrackedHost(context);
    await hostRoom(host, code);
    const openConnections = (): Promise<number> => host.evaluate(() => window.openConnections());
    const before = await openConnections();
    const stuck = await context.newPage();
    await stuck.addInitScript(blockIce);
    await stuck.goto('harness/transport.html');
    await openRaw(stuck, code, 'stuck');
    await expect.poll(openConnections, SETTLE).toBe(before + 1);
    const ada = await seatPlayer(context, code, 'Ada');
    await expectConnected(host, 1);

    const { tookMs } = await closeRoomAndWait(host);

    await expectClosedAfterMessage(ada, 'player');
    expect(tookMs).toBeLessThan(LAST_MESSAGE_TIMEOUT_MS);
  });

  test('a refused last message does not stop the others from getting it', async ({ context }) => {
    const code = randomCode();
    const host = await openTrackedHost(context);
    await hostRoom(host, code);
    const ada = await seatPlayer(context, code, 'Ada');
    await expectConnected(host, 1);
    const bob = await seatPlayer(context, code, 'Bob');
    await expectConnected(host, 2);
    await host.evaluate(oversizeFirstRoomClosed);

    await closeRoomAndWait(host);

    await expectClosedAfterMessage(bob, 'player');
    await expect
      .poll(async () => (await arrivalsOn(ada, 'player')).map(({ event }) => event), SETTLE)
      .toEqual(['disconnected']);
  });

  test('closing an empty room with a last message frees its code', async ({ context }) => {
    const code = randomCode();
    const host = await openTrackedHost(context);
    await hostRoom(host, code);

    await closeRoomAndWait(host);

    await hostRoom(await openParticipant(context), code);
  });
});
