import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostMessage, PlayerMessage } from '../domain/protocol';
import { ok } from '../domain/result';
import { createRoom } from '../domain/reducer';
import type { PlayerTransport, Transport } from '../domain/transport';
import type { Barred, PlayerId, RoomBase, RoomCode, RoomState } from '../domain/types';
import { createFakeNetwork } from '../transport/fakeTransport';
import { createPlayerStore, PRESS_CONFIRM_TIMEOUT_MS, type PlayerStore } from './playerStore';

const CODE = 'ABCD' as RoomCode;
const ANN = 'ann' as PlayerId;
const BOB = 'bob' as PlayerId;

const settle = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function base(opening: number, barred: readonly Barred[] = []): RoomBase {
  const { code, settings, lastJudgment } = createRoom(CODE);
  return {
    code,
    settings,
    started: true,
    lastJudgment,
    players: [
      { id: ANN, name: 'Ann', score: 0, presence: 'connected' },
      { id: BOB, name: 'Bob', score: 0, presence: 'connected' },
    ],
    opening,
    barred,
  };
}

type ArmedOptions = {
  readonly pressed?: readonly PlayerId[];
  readonly barred?: readonly Barred[];
};

function armed(opening: number, { pressed = [], barred = [] }: ArmedOptions = {}): RoomState {
  return {
    ...base(opening, barred),
    phase: 'armed',
    armedAt: 0,
    candidates: pressed.map((playerId) => ({ playerId, correctedAt: 0 })),
  };
}

const idle = (opening: number): RoomState => ({
  ...base(opening),
  phase: 'idle',
  interrupted: false,
});

const over = (opening: number): RoomState => ({
  ...base(opening),
  phase: 'over',
  standings: [{ playerId: ANN, name: 'Ann', score: 3 }],
});

type Line = {
  readonly sent: PlayerMessage[];
  readonly close: ReturnType<typeof vi.fn<() => void>>;
  readonly receive: (message: HostMessage) => void;
  readonly drop: () => void;
};

// Handlers stay attached after unsubscribing, so events that arrive too late still reach the store.
function scriptedLine(onSend?: (message: PlayerMessage, line: Line) => void) {
  const lines: Line[] = [];

  function open(): PlayerTransport {
    const messageHandlers: ((message: HostMessage) => void)[] = [];
    const dropHandlers: (() => void)[] = [];
    const line: Line = {
      sent: [],
      close: vi.fn<() => void>(),
      receive: (message) => {
        for (const handler of messageHandlers) handler(message);
      },
      drop: () => {
        for (const handler of dropHandlers) handler();
      },
    };
    lines.push(line);
    return {
      send: (message) => {
        line.sent.push(message);
        onSend?.(message, line);
      },
      onMessage: (handler) => {
        messageHandlers.push(handler);
        return () => undefined;
      },
      onDisconnected: (handler) => {
        dropHandlers.push(handler);
        return () => undefined;
      },
      close: line.close,
    };
  }

  const transport: Transport = {
    host: () => Promise.reject(new Error('not a host')),
    join: async () => ok(open()),
  };
  return { transport, lines };
}

type Session = {
  readonly store: PlayerStore;
  readonly line: Line;
  readonly show: (state: RoomState) => void;
  readonly buzzes: () => readonly PlayerMessage[];
};

async function startJoin(onSend?: (message: PlayerMessage, line: Line) => void): Promise<Session> {
  const { transport, lines } = scriptedLine(onSend);
  const store = createPlayerStore({ transport, clock: () => Date.now() });
  await store.getState().join(CODE, 'Ann');
  const line = lines[0];
  if (line === undefined) throw new Error('no connection was opened');
  return {
    store,
    line,
    show: (state) => {
      line.receive({ type: 'snapshot', state });
    },
    buzzes: () => line.sent.filter((message) => message.type === 'buzz'),
  };
}

async function connect(
  room: RoomState | null = armed(1),
  onSend?: (message: PlayerMessage, line: Line) => void,
): Promise<Session> {
  const session = await startJoin(onSend);
  session.line.receive({ type: 'joinAccepted', playerId: ANN });
  if (room !== null) session.show(room);
  return session;
}

const pressedOpening = ({ store }: Session) => store.getState().pressedOpening;
const status = ({ store }: Session) => store.getState().status;
const tap = ({ store }: Session) => {
  store.getState().buzz();
};

describe('player store', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('instant press', () => {
    it('gives up on an unconfirmed press after two seconds', () => {
      expect(PRESS_CONFIRM_TIMEOUT_MS).toBe(2_000);
    });

    it('shows a tap before the host replies and sends the opening shown', async () => {
      const session = await connect(armed(7));
      expect(pressedOpening(session)).toBeNull();

      tap(session);

      expect(pressedOpening(session)).toBe(7);
      expect(session.buzzes()).toEqual([{ type: 'buzz', clientAt: Date.now(), opening: 7 }]);
    });

    it('sends a second tap when the host dropped the first, and the host confirms it', async () => {
      let buzzCount = 0;
      const session = await connect(armed(1), (message, line) => {
        if (message.type !== 'buzz') return;
        buzzCount += 1;
        if (buzzCount < 2) return;
        line.receive({ type: 'snapshot', state: armed(1, { pressed: [ANN] }) });
      });

      tap(session);
      expect(pressedOpening(session)).toBe(1);
      await settle(300);
      tap(session);

      expect(session.buzzes()).toHaveLength(2);
      expect(session.store.getState()).toMatchObject({
        pressedOpening: null,
        room: { candidates: [{ playerId: ANN }] },
      });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('clears the mark after the timeout and not before', async () => {
      const session = await connect();
      tap(session);
      await settle(PRESS_CONFIRM_TIMEOUT_MS - 1);
      expect(pressedOpening(session)).toBe(1);
      await settle(1);
      expect(pressedOpening(session)).toBeNull();
    });

    it('accepts a new tap after the mark expired', async () => {
      const session = await connect();
      tap(session);
      await settle(PRESS_CONFIRM_TIMEOUT_MS);
      tap(session);
      expect(pressedOpening(session)).toBe(1);
      expect(session.buzzes()).toHaveLength(2);
    });

    it('counts the timeout from the last tap', async () => {
      const session = await connect();
      tap(session);
      await settle(1_500);
      tap(session);
      await settle(PRESS_CONFIRM_TIMEOUT_MS - 1);
      expect(pressedOpening(session)).toBe(1);
      await settle(1);
      expect(pressedOpening(session)).toBeNull();
    });

    it('clears the mark in the same update that confirms it, and sends no more', async () => {
      const session = await connect();
      tap(session);
      const seen: (number | null)[] = [];
      session.store.subscribe((state) => seen.push(state.pressedOpening));

      session.show(armed(1, { pressed: [ANN] }));
      tap(session);

      expect(seen).toEqual([null]);
      expect(session.buzzes()).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('keeps the mark and its timer through an unrelated update in the same opening', async () => {
      const session = await connect();
      tap(session);
      await settle(1_000);
      session.show(armed(1, { pressed: [BOB], barred: [{ playerId: BOB, reason: 'joinedLate' }] }));
      expect(pressedOpening(session)).toBe(1);
      await settle(1_000);
      expect(pressedOpening(session)).toBeNull();
    });

    it('clears the mark when the buzzer re-opens, and its timer leaves the next mark', async () => {
      const session = await connect();
      tap(session);
      await settle(1_000);

      session.show(armed(2));
      expect(pressedOpening(session)).toBeNull();
      expect(vi.getTimerCount()).toBe(0);

      tap(session);
      expect(pressedOpening(session)).toBe(2);
      await settle(PRESS_CONFIRM_TIMEOUT_MS - 1);
      expect(pressedOpening(session)).toBe(2);
      await settle(1);
      expect(pressedOpening(session)).toBeNull();
    });

    it.each<readonly [string, RoomState]>([
      ['idle', idle(1)],
      ['locked', { ...base(1), phase: 'locked', winnerId: BOB }],
      ['over', over(1)],
    ])('clears the mark when the room becomes %s in the same opening', async (_phase, room) => {
      const session = await connect();
      tap(session);
      session.show(room);
      expect(pressedOpening(session)).toBeNull();
      expect(vi.getTimerCount()).toBe(0);

      tap(session);
      expect(pressedOpening(session)).toBeNull();
      expect(session.buzzes()).toHaveLength(1);
    });

    it('sends nothing before the first snapshot', async () => {
      const session = await connect(null);
      tap(session);
      expect(pressedOpening(session)).toBeNull();
      expect(session.buzzes()).toEqual([]);
    });

    it.each(['incorrect', 'joinedLate'] as const)(
      'sends nothing for a player barred as %s',
      async (reason) => {
        const session = await connect(armed(1, { barred: [{ playerId: ANN, reason }] }));
        tap(session);
        expect(pressedOpening(session)).toBeNull();
        expect(session.buzzes()).toEqual([]);
        expect(vi.getTimerCount()).toBe(0);
      },
    );

    it('leaves nothing behind when a subscriber closes the store on the tap', async () => {
      const session = await connect();
      session.store.subscribe((state) => {
        if (state.pressedOpening !== null) state.close();
      });
      tap(session);
      expect(session.store.getState()).toMatchObject({ status: 'idle', pressedOpening: null });
      expect(session.buzzes()).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('clears the mark and its timer when the connection drops', async () => {
      const session = await connect();
      tap(session);
      session.line.drop();
      expect(session.store.getState()).toMatchObject({ status: 'hostGone', pressedOpening: null });
      expect(vi.getTimerCount()).toBe(0);
      tap(session);
      expect(session.buzzes()).toHaveLength(1);
    });

    it('clears the mark and its timer on close', async () => {
      const session = await connect();
      tap(session);
      session.store.getState().close();
      expect(session.store.getState()).toMatchObject({
        status: 'idle',
        playerId: null,
        room: null,
        pressedOpening: null,
      });
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('room closed', () => {
    it('closes its side, keeps the final standings, and ignores the disconnect after', async () => {
      const session = await connect(over(4));
      session.line.receive({ type: 'roomClosed' });
      expect(session.store.getState()).toMatchObject({ status: 'roomClosed', room: over(4) });
      expect(session.line.close).toHaveBeenCalledTimes(1);

      session.line.drop();
      expect(session.store.getState()).toMatchObject({ status: 'roomClosed', room: over(4) });
      expect(session.line.close).toHaveBeenCalledTimes(1);
    });

    it('stays hostGone with the last room when the message trails the disconnect', async () => {
      const session = await connect(over(4));
      session.line.drop();
      session.line.receive({ type: 'roomClosed' });
      expect(session.store.getState()).toMatchObject({ status: 'hostGone', room: over(4) });
    });

    it('clears a pending press and accepts no more', async () => {
      const session = await connect();
      tap(session);
      session.line.receive({ type: 'roomClosed' });
      expect(pressedOpening(session)).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
      tap(session);
      expect(pressedOpening(session)).toBeNull();
      expect(session.buzzes()).toHaveLength(1);
    });

    it('fails the join when the room closes before the host replies', async () => {
      const session = await startJoin();
      session.line.receive({ type: 'roomClosed' });
      session.line.drop();
      expect(session.store.getState()).toMatchObject({ status: 'failed', error: 'roomNotFound' });
      expect(session.line.close).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('stays idle when the message arrives after close', async () => {
      const session = await connect();
      session.store.getState().close();
      session.line.receive({ type: 'roomClosed' });
      expect(status(session)).toBe('idle');
    });

    it('resets on close', async () => {
      const session = await connect(over(4));
      session.line.receive({ type: 'roomClosed' });
      session.store.getState().close();
      expect(session.store.getState()).toMatchObject({
        status: 'idle',
        playerId: null,
        room: null,
      });
    });

    it('joins another room afterwards without showing the old one', async () => {
      const { transport, lines } = scriptedLine();
      const store = createPlayerStore({ transport, clock: () => Date.now() });
      await store.getState().join(CODE, 'Ann');
      lines[0]?.receive({ type: 'joinAccepted', playerId: ANN });
      lines[0]?.receive({ type: 'snapshot', state: over(4) });
      lines[0]?.receive({ type: 'roomClosed' });

      const joining = store.getState().join(CODE, 'Ann');
      expect(store.getState()).toMatchObject({ status: 'connecting', playerId: null, room: null });
      await joining;
      lines[1]?.receive({ type: 'joinAccepted', playerId: BOB });
      expect(store.getState()).toMatchObject({ status: 'connected', playerId: BOB });
    });

    it('ends as roomClosed over a network that delivers the message, then the end', async () => {
      const network = createFakeNetwork();
      const hosted = await network.createTransport().host(CODE);
      if (!hosted.success) throw new Error('could not host');
      const left = vi.fn();
      hosted.data.onPeerDisconnected(left);
      hosted.data.onMessage((peer, message) => {
        if (message.type !== 'join') return;
        hosted.data.send(peer, { type: 'joinAccepted', playerId: ANN });
        hosted.data.send(peer, { type: 'snapshot', state: over(4) });
      });
      const store = createPlayerStore({
        transport: network.createTransport({ delayMs: 50 }),
        clock: () => Date.now(),
      });
      await store.getState().join(CODE, 'Ann');
      await settle(200);
      expect(store.getState().status).toBe('connected');

      hosted.data.closeAfter({ type: 'roomClosed' });
      await settle(200);
      expect(store.getState()).toMatchObject({ status: 'roomClosed', room: over(4) });
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
