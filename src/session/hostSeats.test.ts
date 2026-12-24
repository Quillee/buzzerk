import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostMessage } from '../domain/protocol';
import type { Result } from '../domain/result';
import type { PlayerTransport } from '../domain/transport';
import { MAX_PLAYERS, type PlayerId, type RoomCode } from '../domain/types';
import type { ProofCrypto } from '../recovery/ports';
import { createFakeCrypto, createFakeRandom } from '../recovery/fakePorts';
import { computeProof } from '../recovery/seatProof';
import { createFakeNetwork, type FakeNetwork } from '../transport/fakeTransport';
import {
  CHALLENGE_LIFETIME_MS,
  createHostStore,
  MAX_FAILED_REJOINS,
  HEARTBEAT_LIMIT_MS,
  UNJOINED_PEER_TIMEOUT_MS,
  type HostStore,
} from './hostStore';

const CODE = 'ABCD' as RoomCode;
const crypto = createFakeCrypto();

type Client = {
  readonly peerId: string;
  readonly transport: PlayerTransport;
  readonly received: HostMessage[];
  readonly ended: { value: boolean };
  readonly mute: { value: boolean };
};

type Seat = { readonly playerId: PlayerId; readonly secret: string };

const settle = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function expectOk<T, E>(result: Result<T, E>): T {
  if (!result.success) throw new Error(`expected ok, got ${String(result.error)}`);
  return result.data;
}

function counterIds(): () => PlayerId {
  let count = 0;
  return () => {
    count += 1;
    return `player-${count}` as PlayerId;
  };
}

type GatedCrypto = {
  readonly crypto: ProofCrypto;
  readonly hold: () => void;
  readonly release: () => Promise<void>;
};

function gatedCrypto(): GatedCrypto {
  let held = false;
  const waiting: (() => void)[] = [];
  return {
    crypto: {
      hmac: async (key, message) => {
        if (held) await new Promise<void>((resume) => waiting.push(resume));
        return crypto.hmac(key, message);
      },
    },
    hold: () => {
      held = true;
    },
    release: async () => {
      held = false;
      for (const resume of waiting.splice(0)) resume();
      await settle(0);
    },
  };
}

async function openHost(
  network: FakeNetwork,
  hostCrypto: ProofCrypto = crypto,
): Promise<HostStore> {
  const host = createHostStore({
    transport: network.createTransport({ peerId: 'host' }),
    clock: () => Date.now(),
    code: CODE,
    createPlayerId: counterIds(),
    random: createFakeRandom(),
    crypto: hostCrypto,
  });
  await settle(0);
  return host;
}

async function connect(network: FakeNetwork, peerId: string): Promise<Client> {
  const transport = expectOk(await network.createTransport({ peerId }).join(CODE));
  const received: HostMessage[] = [];
  const ended = { value: false };
  const mute = { value: false };
  transport.onMessage((message) => {
    received.push(message);
    if (message.type !== 'syncPing' || mute.value) return;
    transport.send({ type: 'syncPong', pingId: message.pingId, clientAt: Date.now() });
  });
  transport.onDisconnected(() => {
    ended.value = true;
  });
  return { peerId, transport, received, ended, mute };
}

function messagesOf<T extends HostMessage['type']>(
  client: Client,
  type: T,
): readonly Extract<HostMessage, { type: T }>[] {
  return client.received.filter(
    (message): message is Extract<HostMessage, { type: T }> => message.type === type,
  );
}

function seatOf(client: Client): Seat {
  const accepted = messagesOf(client, 'joinAccepted')[0];
  const granted = messagesOf(client, 'seatGranted')[0];
  if (accepted === undefined || granted === undefined) throw new Error('no seat was granted');
  return { playerId: accepted.playerId, secret: granted.seatSecret };
}

async function join(network: FakeNetwork, peerId: string, name: string): Promise<Client> {
  const client = await connect(network, peerId);
  client.transport.send({ type: 'join', name });
  await settle(3_000);
  return client;
}

async function proofFor(seat: Seat, challenge: string): Promise<string> {
  return expectOk(await computeProof(crypto, seat.secret, challenge));
}

async function askToRejoin(client: Client, seat: Seat): Promise<string> {
  client.transport.send({ type: 'rejoin', playerId: seat.playerId });
  await settle(10);
  const challenge = messagesOf(client, 'rejoinChallenge').at(-1);
  if (challenge === undefined) throw new Error('no challenge was sent');
  return challenge.challenge;
}

async function rejoin(network: FakeNetwork, peerId: string, seat: Seat): Promise<Client> {
  const client = await connect(network, peerId);
  const challenge = await askToRejoin(client, seat);
  client.transport.send({ type: 'rejoinProof', proof: await proofFor(seat, challenge) });
  await settle(3_000);
  return client;
}

const presenceOf = (host: HostStore, playerId: PlayerId): string | undefined =>
  host.getState().room.players.find((player) => player.id === playerId)?.presence;

const namesOf = (host: HostStore): readonly string[] =>
  host.getState().room.players.map((player) => player.name);

describe('host seats and presence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('granting a seat', () => {
    it('sends the secret only to the player who joined, after joinAccepted', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const bob = await join(network, 'bob', 'Bob');

      const types = ann.received.map((message) => message.type);
      expect(types.indexOf('joinAccepted')).toBeLessThan(types.indexOf('seatGranted'));
      expect(messagesOf(ann, 'seatGranted')).toHaveLength(1);
      expect(messagesOf(bob, 'seatGranted')).toHaveLength(1);
      expect(seatOf(ann).secret).not.toBe(seatOf(bob).secret);
      expect(JSON.stringify(bob.received)).not.toContain(seatOf(ann).secret);
      expect(JSON.stringify(ann.received)).not.toContain(seatOf(bob).secret);
    });

    it('never puts a secret in the room state or in later snapshots', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      host.getState().arm();
      await settle(3_000);

      const { secret } = seatOf(ann);
      expect(JSON.stringify(host.getState().room)).not.toContain(secret);
      const snapshots = messagesOf(ann, 'snapshot');
      expect(snapshots.length).toBeGreaterThan(0);
      expect(JSON.stringify(snapshots)).not.toContain(secret);
    });

    it('turns a join away when no secret can be made', async () => {
      const network = createFakeNetwork();
      const host = createHostStore({
        transport: network.createTransport({ peerId: 'host' }),
        clock: () => Date.now(),
        code: CODE,
        random: () => ({ success: false, error: 'randomUnavailable' }),
        crypto,
      });
      await settle(0);
      const ann = await join(network, 'ann', 'Ann');
      expect(host.getState().room.players).toEqual([]);
      expect(messagesOf(ann, 'seatGranted')).toHaveLength(0);
      expect(messagesOf(ann, 'joinAccepted')).toHaveLength(0);
    });
  });

  describe('a dropped connection', () => {
    it('marks the player away and keeps their place, score and name', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const bob = await join(network, 'bob', 'Bob');

      ann.transport.close();
      await settle(10);

      expect(presenceOf(host, seatOf(ann).playerId)).toBe('away');
      expect(presenceOf(host, seatOf(bob).playerId)).toBe('connected');
      expect(namesOf(host)).toEqual(['Ann', 'Bob']);

      const another = await connect(network, 'other');
      another.transport.send({ type: 'join', name: 'ann' });
      await settle(10);
      expect(messagesOf(another, 'joinRejected')).toEqual([
        { type: 'joinRejected', reason: 'nameTaken' },
      ]);
    });

    it('keeps an away winner as the winner', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      await join(network, 'bob', 'Bob');
      host.getState().arm();
      await settle(10);
      ann.transport.send({ type: 'buzz', clientAt: Date.now(), opening: 1 });
      await settle(300);
      expect(host.getState().room.phase).toBe('locked');

      ann.transport.close();
      await settle(10);
      expect(host.getState().room).toMatchObject({
        phase: 'locked',
        winnerId: seatOf(ann).playerId,
      });
    });
  });

  describe('heartbeats', () => {
    it('marks a silent player away after the limit, and not before', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const bob = await join(network, 'bob', 'Bob');

      network.dropLink('ann');
      await settle(6_000);
      expect(presenceOf(host, seatOf(ann).playerId)).toBe('connected');
      await settle(HEARTBEAT_LIMIT_MS + 2_000);
      expect(presenceOf(host, seatOf(ann).playerId)).toBe('away');
      expect(presenceOf(host, seatOf(bob).playerId)).toBe('connected');
    });

    it('keeps a player who answers every ping', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      await settle(60_000);
      expect(presenceOf(host, seatOf(ann).playerId)).toBe('connected');
    });

    it('lets a player back in after the timeout', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      network.dropLink('ann');
      await settle(HEARTBEAT_LIMIT_MS + 8_000);
      expect(presenceOf(host, seat.playerId)).toBe('away');

      network.restoreLink('ann');
      await rejoin(network, 'ann-again', seat);
      expect(presenceOf(host, seat.playerId)).toBe('connected');
    });

    it('does not mark everyone away when the whole host stalls', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const hostSilence = HEARTBEAT_LIMIT_MS * 5;
      vi.setSystemTime(Date.now() + hostSilence);
      await settle(2_000);
      expect(presenceOf(host, seatOf(ann).playerId)).toBe('connected');
    });
  });

  describe('rejoining', () => {
    it('returns an away player to their seat after a valid proof', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      await join(network, 'bob', 'Bob');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);

      const back = await rejoin(network, 'ann-again', seat);

      expect(presenceOf(host, seat.playerId)).toBe('connected');
      expect(host.getState().room.players).toHaveLength(2);
      const snapshot = messagesOf(back, 'snapshot').at(-1);
      expect(snapshot?.state.players.map((player) => player.presence)).toEqual([
        'connected',
        'connected',
      ]);
      expect(messagesOf(back, 'rejoinRejected')).toHaveLength(0);
      expect(messagesOf(back, 'seatGranted')).toHaveLength(0);
    });

    it('keeps the score of the returning player', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      host.getState().arm();
      await settle(10);
      ann.transport.send({ type: 'buzz', clientAt: Date.now(), opening: 1 });
      await settle(300);
      host.getState().judge(1, 'correct');
      ann.transport.close();
      await settle(10);

      await rejoin(network, 'ann-again', seatOf(ann));
      expect(host.getState().room.players[0]).toMatchObject({ score: 1, presence: 'connected' });
    });

    it('sends a challenge that differs on every request', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      const first = await connect(network, 'one');
      const second = await connect(network, 'two');
      expect(await askToRejoin(first, seat)).not.toBe(await askToRejoin(second, seat));
    });

    it('rejects a wrong proof and leaves the seat away', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);

      const thief = await connect(network, 'thief');
      const challenge = await askToRejoin(thief, seat);
      const forged = await proofFor({ ...seat, secret: 'x'.repeat(43) }, challenge);
      thief.transport.send({ type: 'rejoinProof', proof: forged });
      await settle(10);

      expect(messagesOf(thief, 'rejoinRejected')).toEqual([
        { type: 'rejoinRejected', reason: 'proofFailed' },
      ]);
      expect(presenceOf(host, seat.playerId)).toBe('away');
      expect(messagesOf(thief, 'snapshot')).toHaveLength(0);
    });

    it('rejects a proof that is not a token', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      ann.transport.close();
      await settle(10);
      const thief = await connect(network, 'thief');
      await askToRejoin(thief, seatOf(ann));
      thief.transport.send({ type: 'rejoinProof', proof: 'short' });
      await settle(10);
      expect(presenceOf(host, seatOf(ann).playerId)).toBe('away');
      expect(messagesOf(thief, 'snapshot')).toHaveLength(0);
    });

    it('rejects a proof that comes without a challenge', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);

      const thief = await connect(network, 'thief');
      thief.transport.send({ type: 'rejoinProof', proof: await proofFor(seat, 'c'.repeat(43)) });
      await settle(10);

      expect(messagesOf(thief, 'rejoinRejected')).toEqual([
        { type: 'rejoinRejected', reason: 'proofFailed' },
      ]);
      expect(presenceOf(host, seat.playerId)).toBe('away');
    });

    it('rejects a proof for a challenge that was given to another connection', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);

      const real = await connect(network, 'real');
      const watcher = await connect(network, 'watcher');
      const challenge = await askToRejoin(real, seat);
      watcher.transport.send({ type: 'rejoinProof', proof: await proofFor(seat, challenge) });
      await settle(10);

      expect(messagesOf(watcher, 'rejoinRejected')).toHaveLength(1);
      expect(presenceOf(host, seat.playerId)).toBe('away');
    });

    it('does not accept the same proof twice', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);

      const first = await connect(network, 'first');
      const challenge = await askToRejoin(first, seat);
      const proof = await proofFor(seat, challenge);
      first.transport.send({ type: 'rejoinProof', proof });
      await settle(3_000);
      expect(presenceOf(host, seat.playerId)).toBe('connected');

      first.transport.close();
      await settle(10);
      expect(presenceOf(host, seat.playerId)).toBe('away');

      const replay = await connect(network, 'replay');
      await askToRejoin(replay, seat);
      replay.transport.send({ type: 'rejoinProof', proof });
      await settle(10);
      expect(messagesOf(replay, 'rejoinRejected')).toEqual([
        { type: 'rejoinRejected', reason: 'proofFailed' },
      ]);
      expect(presenceOf(host, seat.playerId)).toBe('away');
    });

    it('ignores a second proof on a connection that already holds the seat', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);
      const back = await connect(network, 'back');
      const challenge = await askToRejoin(back, seat);
      const proof = await proofFor(seat, challenge);
      back.transport.send({ type: 'rejoinProof', proof });
      await settle(3_000);
      back.transport.send({ type: 'rejoinProof', proof });
      await settle(10);
      expect(messagesOf(back, 'rejoinRejected')).toHaveLength(0);
      expect(presenceOf(host, seat.playerId)).toBe('connected');
    });

    it('rejects a proof that arrives after the challenge ran out', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);

      const slow = await connect(network, 'slow');
      const challenge = await askToRejoin(slow, seat);
      await settle(CHALLENGE_LIFETIME_MS + 100);
      slow.transport.send({ type: 'rejoinProof', proof: await proofFor(seat, challenge) });
      await settle(10);

      const reasons = messagesOf(slow, 'rejoinRejected').map((message) => message.reason);
      expect(reasons).toContain('proofFailed');
      expect(presenceOf(host, seat.playerId)).toBe('away');
    });

    it('tells an unknown seat it is gone', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const stranger = await connect(network, 'stranger');
      stranger.transport.send({ type: 'rejoin', playerId: 'nobody' as PlayerId });
      await settle(10);
      expect(messagesOf(stranger, 'rejoinRejected')).toEqual([
        { type: 'rejoinRejected', reason: 'seatGone' },
      ]);
      expect(messagesOf(stranger, 'rejoinChallenge')).toHaveLength(0);
    });

    it('lets a player who wins a rejoin take part in the next opening', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);
      const back = await rejoin(network, 'ann-again', seat);
      host.getState().arm();
      await settle(10);
      back.transport.send({ type: 'buzz', clientAt: Date.now(), opening: 1 });
      await settle(300);
      expect(host.getState().room).toMatchObject({ phase: 'locked', winnerId: seat.playerId });
    });

    it('rejoins into a room whose seats are all held', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const clients: Client[] = [];
      for (let index = 0; index < MAX_PLAYERS; index += 1) {
        clients.push(await join(network, `p${index}`, `Player ${index}`));
      }
      for (const client of clients) client.transport.close();
      await settle(10);
      expect(host.getState().room.players.every((player) => player.presence === 'away')).toBe(true);

      const newcomer = await connect(network, 'newcomer');
      newcomer.transport.send({ type: 'join', name: 'Newcomer' });
      await settle(10);
      expect(messagesOf(newcomer, 'joinRejected')).toEqual([
        { type: 'joinRejected', reason: 'roomFull' },
      ]);

      const first = clients[0];
      if (first === undefined) throw new Error('no client');
      await rejoin(network, 'p0-again', seatOf(first));
      expect(presenceOf(host, seatOf(first).playerId)).toBe('connected');
      expect(host.getState().room.players).toHaveLength(MAX_PLAYERS);
    });
  });

  describe('newest connection wins', () => {
    it('tells the old connection it was replaced and stops treating it as the player', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const old = await join(network, 'old', 'Ann');
      await join(network, 'bob', 'Bob');
      const seat = seatOf(old);

      const fresh = await rejoin(network, 'fresh', seat);

      expect(messagesOf(old, 'seatReplaced')).toHaveLength(1);
      expect(old.ended.value).toBe(true);
      expect(messagesOf(fresh, 'seatReplaced')).toHaveLength(0);
      expect(presenceOf(host, seat.playerId)).toBe('connected');

      await settle(20_000);
      expect(presenceOf(host, seat.playerId)).toBe('connected');
    });

    it('ignores a press from the replaced connection', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const old = await join(network, 'old', 'Ann');
      await join(network, 'bob', 'Bob');
      const seat = seatOf(old);
      await rejoin(network, 'fresh', seat);
      host.getState().arm();
      await settle(10);

      old.transport.send({ type: 'buzz', clientAt: Date.now(), opening: 1 });
      await settle(300);
      expect(host.getState().room).toMatchObject({ phase: 'armed', candidates: [] });
    });

    it('does not mark the seat away when the replaced connection closes', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const old = await join(network, 'old', 'Ann');
      const seat = seatOf(old);
      await rejoin(network, 'fresh', seat);
      old.transport.close();
      await settle(50);
      expect(presenceOf(host, seat.playerId)).toBe('connected');
    });

    it('ends with one seated connection when two rejoins race', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);

      const left = await connect(network, 'left');
      const right = await connect(network, 'right');
      const leftChallenge = await askToRejoin(left, seat);
      const rightChallenge = await askToRejoin(right, seat);
      left.transport.send({ type: 'rejoinProof', proof: await proofFor(seat, leftChallenge) });
      right.transport.send({ type: 'rejoinProof', proof: await proofFor(seat, rightChallenge) });
      await settle(3_000);

      const replaced = [left, right].filter(
        (client) => messagesOf(client, 'seatReplaced').length > 0,
      );
      expect(replaced).toHaveLength(1);
      expect(presenceOf(host, seat.playerId)).toBe('connected');

      const winner = replaced[0] === left ? right : left;
      host.getState().arm();
      await settle(10);
      replaced[0]?.transport.send({ type: 'buzz', clientAt: Date.now(), opening: 1 });
      await settle(300);
      expect(host.getState().room).toMatchObject({ phase: 'armed', candidates: [] });
      winner.transport.send({ type: 'buzz', clientAt: Date.now(), opening: 1 });
      await settle(300);
      expect(host.getState().room.phase).toBe('locked');
    });
  });

  describe('proofs and challenges are bound to one seat and used once', () => {
    it('refuses a proof made with another seat secret', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const bob = await join(network, 'bob', 'Bob');
      const annSeat = seatOf(ann);
      const bobSeat = seatOf(bob);
      ann.transport.close();
      bob.transport.close();
      await settle(10);

      for (const [asked, secretOf] of [
        [annSeat, bobSeat],
        [bobSeat, annSeat],
      ] as const) {
        const thief = await connect(network, `thief-${asked.playerId}`);
        const challenge = await askToRejoin(thief, asked);
        thief.transport.send({ type: 'rejoinProof', proof: await proofFor(secretOf, challenge) });
        await settle(10);
        expect(messagesOf(thief, 'rejoinRejected')).toEqual([
          { type: 'rejoinRejected', reason: 'proofFailed' },
        ]);
      }
      expect(host.getState().room.players.map((player) => player.presence)).toEqual([
        'away',
        'away',
      ]);
    });

    it('consumes a challenge with its first proof, right or wrong', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);

      const client = await connect(network, 'client');
      const challenge = await askToRejoin(client, seat);
      client.transport.send({ type: 'rejoinProof', proof: 'a'.repeat(43) });
      await settle(10);
      client.transport.send({ type: 'rejoinProof', proof: await proofFor(seat, challenge) });
      await settle(3_000);

      expect(messagesOf(client, 'rejoinRejected')).toEqual([
        { type: 'rejoinRejected', reason: 'proofFailed' },
        { type: 'rejoinRejected', reason: 'proofFailed' },
      ]);
      expect(presenceOf(host, seat.playerId)).toBe('away');
    });

    it('sends the current room to a connection that replaces a live one', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const old = await join(network, 'old', 'Ann');
      await join(network, 'bob', 'Bob');
      host.getState().arm();
      await settle(10);
      expect(presenceOf(host, seatOf(old).playerId)).toBe('connected');

      const fresh = await rejoin(network, 'fresh', seatOf(old));

      const last = messagesOf(fresh, 'snapshot').at(-1);
      expect(last).toBeDefined();
      expect(JSON.stringify(last?.state)).toBe(JSON.stringify(host.getState().room));
    });

    it('clears a pending challenge when the connection joins instead', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      ann.transport.close();
      await settle(10);
      const client = await connect(network, 'client');
      await askToRejoin(client, seatOf(ann));
      client.transport.send({ type: 'join', name: 'Zed' });
      await settle(CHALLENGE_LIFETIME_MS + 1_000);
      expect(messagesOf(client, 'joinAccepted')).toHaveLength(1);
      expect(messagesOf(client, 'rejoinRejected')).toHaveLength(0);
      expect(namesOf(host)).toEqual(['Ann', 'Zed']);
    });

    it('clears the challenge timer of a connection that goes away', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      ann.transport.close();
      await settle(10);
      const baseline = vi.getTimerCount();
      const client = await connect(network, 'client');
      await askToRejoin(client, seatOf(ann));
      client.transport.close();
      await settle(10);
      expect(vi.getTimerCount()).toBe(baseline);
    });
  });

  describe('a connection that changes while its proof is being checked', () => {
    it('does not seat a connection that dropped, nor cut off the live one', async () => {
      const gate = gatedCrypto();
      const network = createFakeNetwork();
      const host = await openHost(network, gate.crypto);
      const old = await join(network, 'old', 'Ann');
      const seat = seatOf(old);
      const back = await connect(network, 'back');
      const challenge = await askToRejoin(back, seat);
      const proof = await proofFor(seat, challenge);

      gate.hold();
      back.transport.send({ type: 'rejoinProof', proof });
      await settle(10);
      back.transport.close();
      await settle(10);
      await gate.release();
      await settle(100);

      expect(messagesOf(old, 'seatReplaced')).toHaveLength(0);
      expect(old.ended.value).toBe(false);
      expect(presenceOf(host, seat.playerId)).toBe('connected');
      old.transport.close();
      await settle(10);
      expect(presenceOf(host, seat.playerId)).toBe('away');
    });

    it('leaves a dropped connection without a seat when the seat was away', async () => {
      const gate = gatedCrypto();
      const network = createFakeNetwork();
      const host = await openHost(network, gate.crypto);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);
      const back = await connect(network, 'back');
      const challenge = await askToRejoin(back, seat);
      const proof = await proofFor(seat, challenge);

      gate.hold();
      back.transport.send({ type: 'rejoinProof', proof });
      await settle(10);
      back.transport.close();
      await settle(10);
      await gate.release();
      await settle(100);

      expect(presenceOf(host, seat.playerId)).toBe('away');
    });

    it('answers seatGone when the seat is removed during the check', async () => {
      const gate = gatedCrypto();
      const network = createFakeNetwork();
      const host = await openHost(network, gate.crypto);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);
      const back = await connect(network, 'back');
      const challenge = await askToRejoin(back, seat);
      const proof = await proofFor(seat, challenge);

      gate.hold();
      back.transport.send({ type: 'rejoinProof', proof });
      await settle(10);
      host.getState().removePlayer(seat.playerId);
      await gate.release();
      await settle(100);

      expect(messagesOf(back, 'rejoinRejected')).toEqual([
        { type: 'rejoinRejected', reason: 'seatGone' },
      ]);
      expect(messagesOf(back, 'snapshot')).toHaveLength(0);
      expect(host.getState().room.players).toEqual([]);
    });
  });

  describe('failed rejoin attempts', () => {
    it('closes a connection after the third rejected attempt, whatever the reason', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const client = await connect(network, 'client');
      expect(MAX_FAILED_REJOINS).toBe(3);

      client.transport.send({ type: 'rejoin', playerId: 'one' as PlayerId });
      await settle(10);
      client.transport.send({ type: 'rejoinProof', proof: 'a'.repeat(43) });
      await settle(10);
      expect(client.ended.value).toBe(false);
      client.transport.send({ type: 'rejoin', playerId: 'two' as PlayerId });
      await settle(10);

      expect(messagesOf(client, 'rejoinRejected')).toHaveLength(3);
      expect(client.ended.value).toBe(true);
    });

    it('counts failed attempts per connection', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const first = await connect(network, 'first');
      const second = await connect(network, 'second');
      const reject = async (client: Client, playerId: string) => {
        client.transport.send({ type: 'rejoin', playerId: playerId as PlayerId });
        await settle(10);
      };

      await reject(first, 'one');
      await reject(first, 'two');
      await reject(second, 'one');
      await reject(second, 'two');
      expect(first.ended.value).toBe(false);
      expect(second.ended.value).toBe(false);

      await reject(first, 'three');
      expect(first.ended.value).toBe(true);
      expect(second.ended.value).toBe(false);
      await reject(second, 'three');
      expect(second.ended.value).toBe(true);
    });

    it('starts a new connection with the same peer id at zero', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const first = await connect(network, 'same');
      for (const playerId of ['one', 'two', 'three']) {
        first.transport.send({ type: 'rejoin', playerId: playerId as PlayerId });
        await settle(10);
      }
      expect(first.ended.value).toBe(true);

      const again = await connect(network, 'same');
      for (const playerId of ['one', 'two']) {
        again.transport.send({ type: 'rejoin', playerId: playerId as PlayerId });
        await settle(10);
      }
      expect(again.ended.value).toBe(false);
    });

    it('lets a connection succeed on its third attempt', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);

      const client = await connect(network, 'client');
      client.transport.send({ type: 'rejoin', playerId: 'one' as PlayerId });
      await settle(10);
      client.transport.send({ type: 'rejoinProof', proof: 'a'.repeat(43) });
      await settle(10);
      const challenge = await askToRejoin(client, seat);
      client.transport.send({ type: 'rejoinProof', proof: await proofFor(seat, challenge) });
      await settle(3_000);

      expect(client.ended.value).toBe(false);
      expect(presenceOf(host, seat.playerId)).toBe('connected');
    });

    it('does not give a rejected connection extra time', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const client = await connect(network, 'client');
      await settle(10_000);
      client.transport.send({ type: 'rejoin', playerId: 'one' as PlayerId });
      await settle(UNJOINED_PEER_TIMEOUT_MS - 10_000 + 100);
      expect(messagesOf(client, 'rejoinRejected')).toHaveLength(1);
      expect(client.ended.value).toBe(true);
    });
  });

  describe('secrets in traffic', () => {
    it('appear only in seatGranted to the player who owns the seat', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const bob = await join(network, 'bob', 'Bob');
      const cy = await join(network, 'cy', 'Cy');
      const seats = [seatOf(ann), seatOf(bob), seatOf(cy)];
      const everyone: Client[] = [ann, bob, cy];

      host.getState().arm();
      await settle(10);
      bob.transport.send({ type: 'buzz', clientAt: Date.now(), opening: 1 });
      await settle(300);
      host.getState().judge(1, 'correct');
      ann.transport.close();
      cy.transport.close();
      await settle(10);
      everyone.push(await rejoin(network, 'ann-again', seats[0] as Seat));
      everyone.push(await rejoin(network, 'bob-again', seats[1] as Seat));
      host.getState().removePlayer(seats[2]?.playerId as PlayerId);
      const gone = await connect(network, 'cy-again');
      gone.transport.send({ type: 'rejoin', playerId: seats[2]?.playerId as PlayerId });
      const thief = await connect(network, 'thief');
      const challenge = await askToRejoin(thief, seats[0] as Seat);
      thief.transport.send({
        type: 'rejoinProof',
        proof: await proofFor(seats[1] as Seat, challenge),
      });
      everyone.push(gone, thief);
      host.getState().endQuestion();
      await settle(3_000);

      expect(messagesOf(bob, 'seatReplaced')).toHaveLength(1);
      const secrets = seats.map((seat) => seat.secret);
      const owners = [ann, bob, cy];
      for (const client of everyone) {
        for (const message of client.received) {
          const text = JSON.stringify(message);
          const leaked = secrets.filter((secret) => text.includes(secret));
          if (leaked.length === 0) continue;
          const ownIndex = owners.indexOf(client);
          expect(message.type).toBe('seatGranted');
          expect(leaked).toEqual([secrets[ownIndex]]);
        }
      }
      for (const secret of secrets) {
        expect(JSON.stringify(host.getState().room)).not.toContain(secret);
      }
      expect(messagesOf(gone, 'rejoinRejected')).toHaveLength(1);
    });
  });

  describe('connections that have not proven a seat', () => {
    it('ignores a press, and sends no snapshot', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      await join(network, 'ann', 'Ann');
      host.getState().arm();
      await settle(10);

      const stranger = await connect(network, 'stranger');
      await settle(3_000);
      stranger.transport.send({ type: 'buzz', clientAt: Date.now(), opening: 1 });
      await settle(300);

      expect(host.getState().room).toMatchObject({ phase: 'armed', candidates: [] });
      expect(messagesOf(stranger, 'snapshot')).toHaveLength(0);
    });

    it('is disconnected when it never proves a seat', async () => {
      const network = createFakeNetwork();
      await openHost(network);
      const stranger = await connect(network, 'stranger');
      await settle(UNJOINED_PEER_TIMEOUT_MS + 100);
      expect(stranger.ended.value).toBe(true);
    });

    it('is disconnected when its challenge goes unanswered', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      ann.transport.close();
      await settle(10);
      const slow = await connect(network, 'slow');
      await askToRejoin(slow, seatOf(ann));
      await settle(CHALLENGE_LIFETIME_MS + UNJOINED_PEER_TIMEOUT_MS + 200);
      expect(slow.ended.value).toBe(true);
      expect(presenceOf(host, seatOf(ann).playerId)).toBe('away');
    });
  });

  describe('clock sync after a return', () => {
    it('drops a press made before the returning connection has a clock sample', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      await join(network, 'bob', 'Bob');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);
      host.getState().arm();
      await settle(10);

      const back = await connect(network, 'back');
      back.mute.value = true;
      const challenge = await askToRejoin(back, seat);
      back.transport.send({ type: 'rejoinProof', proof: await proofFor(seat, challenge) });
      await settle(50);
      expect(presenceOf(host, seat.playerId)).toBe('connected');
      back.transport.send({ type: 'buzz', clientAt: Date.now(), opening: 1 });
      await settle(300);
      expect(host.getState().room).toMatchObject({ phase: 'armed', candidates: [] });

      back.mute.value = false;
      await settle(6_000);
      back.transport.send({ type: 'buzz', clientAt: Date.now(), opening: 1 });
      await settle(300);
      expect(host.getState().room).toMatchObject({ phase: 'locked', winnerId: seat.playerId });
    });

    it('does not reuse samples from the connection that was replaced', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const old = await join(network, 'old', 'Ann');
      await join(network, 'bob', 'Bob');
      const seat = seatOf(old);
      const back = await connect(network, 'back');
      back.mute.value = true;
      const challenge = await askToRejoin(back, seat);
      back.transport.send({ type: 'rejoinProof', proof: await proofFor(seat, challenge) });
      await settle(50);
      host.getState().arm();
      await settle(10);
      back.transport.send({ type: 'buzz', clientAt: Date.now(), opening: 1 });
      await settle(300);
      expect(host.getState().room).toMatchObject({ phase: 'armed', candidates: [] });
    });
  });

  describe('removing an away player', () => {
    it('removes them, frees the name and tells them the seat is gone when they return', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      await join(network, 'bob', 'Bob');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);

      host.getState().removePlayer(seat.playerId);
      await settle(10);
      expect(namesOf(host)).toEqual(['Bob']);

      const returning = await connect(network, 'returning');
      returning.transport.send({ type: 'rejoin', playerId: seat.playerId });
      await settle(10);
      expect(messagesOf(returning, 'rejoinRejected')).toEqual([
        { type: 'rejoinRejected', reason: 'seatGone' },
      ]);
      expect(messagesOf(returning, 'rejoinChallenge')).toHaveLength(0);

      const again = await join(network, 'again', 'Ann');
      expect(messagesOf(again, 'joinAccepted')).toHaveLength(1);
      expect(seatOf(again).playerId).not.toBe(seat.playerId);
    });

    it('refuses a proof that finishes after the seat was removed', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      const seat = seatOf(ann);
      ann.transport.close();
      await settle(10);
      const back = await connect(network, 'back');
      const challenge = await askToRejoin(back, seat);
      const proof = await proofFor(seat, challenge);
      host.getState().removePlayer(seat.playerId);
      back.transport.send({ type: 'rejoinProof', proof });
      await settle(3_000);
      expect(messagesOf(back, 'rejoinRejected').at(-1)).toEqual({
        type: 'rejoinRejected',
        reason: 'seatGone',
      });
      expect(host.getState().room.players).toEqual([]);
    });

    it('refuses to remove a connected player', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      host.getState().removePlayer(seatOf(ann).playerId);
      await settle(10);
      expect(namesOf(host)).toEqual(['Ann']);
      expect(ann.ended.value).toBe(false);
      const rejoined = await rejoin(network, 'ann-again', seatOf(ann));
      expect(messagesOf(rejoined, 'rejoinRejected')).toHaveLength(0);
    });

    it('ignores an id nobody holds', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      await join(network, 'ann', 'Ann');
      host.getState().removePlayer('ghost' as PlayerId);
      await settle(10);
      expect(namesOf(host)).toEqual(['Ann']);
    });
  });

  describe('closing', () => {
    it('leaves no timer running with challenges pending and players away', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      await join(network, 'bob', 'Bob');
      ann.transport.close();
      await settle(10);
      const pending = await connect(network, 'pending');
      await askToRejoin(pending, seatOf(ann));

      host.getState().close();
      await settle(10);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('answers nothing after close', async () => {
      const network = createFakeNetwork();
      const host = await openHost(network);
      const ann = await join(network, 'ann', 'Ann');
      ann.transport.close();
      await settle(10);
      const pending = await connect(network, 'pending');
      const challenge = await askToRejoin(pending, seatOf(ann));
      const proof = await proofFor(seatOf(ann), challenge);
      host.getState().close();
      pending.transport.send({ type: 'rejoinProof', proof });
      await settle(100);
      expect(host.getState().room.players[0]?.presence).toBe('away');
    });
  });
});
