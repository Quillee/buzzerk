import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ok } from '../domain/result';
import { generateRoomCode } from '../domain/roomCode';
import type { HostOptions, HostTransport, PlayerTransport, Transport } from '../domain/transport';
import type { RoomCode } from '../domain/types';
import {
  createFakeCrypto,
  createFakeRandom,
  createMemoryRoomLock,
  createMemoryStore,
  type MemoryStore,
} from '../recovery/fakePorts';
import type { RoomLock, SecureRandom } from '../recovery/ports';
import {
  createHostRoomSave,
  createHostTabMarker,
  createPlayerSeats,
  HOST_ROOM_KEY,
} from '../recovery/savedSessions';
import { DOUBLE_CLICK_SETTLE_MS } from '../screens/usePressGuard';
import { createHostStore, type HostStore } from '../session/hostStore';
import { createFakeNetwork, type FakeNetwork } from '../transport/fakeTransport';
import { RECOVERY_OFF, type AppRecovery, type RecoveryOn, type Timers } from './context';
import { createAppRouter } from './createAppRouter';
import { createFakeSound } from './fakeSound';

vi.mock('../domain/roomCode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../domain/roomCode')>();
  return { ...actual, generateRoomCode: vi.fn(actual.generateRoomCode) };
});

const ABCD = 'ABCD' as RoomCode;
const WXYZ = 'WXYZ' as RoomCode;
const crypto = createFakeCrypto();
const SETTLE_MS = DOUBLE_CLICK_SETTLE_MS + 50;
const SLOW = { timeout: 4_000 };

type Clock = { now: number; readonly read: () => number };

function createClock(): Clock {
  const clock: Clock = { now: Date.now(), read: () => clock.now };
  return clock;
}

type ManualTimers = Timers & {
  readonly pending: () => number;
  readonly delays: readonly number[];
  readonly flush: () => void;
};

function createManualTimers(): ManualTimers {
  let next = 0;
  const queue = new Map<number, () => void>();
  const delays: number[] = [];
  return {
    setTimeout: (run, ms) => {
      next += 1;
      queue.set(next, run);
      delays.push(ms);
      return next;
    },
    clearTimeout: (handle) => {
      queue.delete(Number(handle));
    },
    pending: () => queue.size,
    delays,
    flush: () => {
      const due = [...queue.entries()];
      queue.clear();
      act(() => {
        for (const [, run] of due) run();
      });
    },
  };
}

type Browser = {
  readonly local: MemoryStore;
  readonly lock: RoomLock;
  readonly random: SecureRandom;
  readonly clock: Clock;
  readonly timers: ManualTimers;
};

const newBrowser = (lock: RoomLock = createMemoryRoomLock()): Browser => ({
  local: createMemoryStore(),
  lock,
  random: createFakeRandom(),
  clock: createClock(),
  timers: createManualTimers(),
});

// A tab shares the browser's local storage and locks, and has a session storage of its own.
function newTab(browser: Browser): RecoveryOn {
  const session = createMemoryStore();
  return {
    kind: 'on',
    clock: browser.clock.read,
    crypto,
    random: browser.random,
    timers: browser.timers,
    seats: createPlayerSeats({ local: browser.local, session, clock: browser.clock.read }),
    host: {
      rooms: createHostRoomSave({ store: browser.local, clock: browser.clock.read }),
      lock: browser.lock,
      tab: createHostTabMarker(session),
    },
  };
}

type Stats = {
  joins: number;
  openJoins: number;
  openHosts: number;
  hostTokens: (string | undefined)[];
};

function track(transport: Transport): { readonly transport: Transport; readonly stats: Stats } {
  const stats: Stats = { joins: 0, openJoins: 0, openHosts: 0, hostTokens: [] };
  const tracked: Transport = {
    host: async (code, options?: HostOptions) => {
      const result = await (options === undefined
        ? transport.host(code)
        : transport.host(code, options));
      if (!result.success) return result;
      stats.hostTokens.push(options?.brokerToken);
      stats.openHosts += 1;
      let open = true;
      const end = () => {
        if (!open) return;
        open = false;
        stats.openHosts -= 1;
      };
      const room: HostTransport = {
        ...result.data,
        close: () => {
          end();
          result.data.close();
        },
        closeAfter: (message) => {
          end();
          result.data.closeAfter(message);
        },
      };
      return ok(room);
    },
    join: async (code) => {
      stats.joins += 1;
      const result = await transport.join(code);
      if (!result.success) return result;
      stats.openJoins += 1;
      let open = true;
      const connection: PlayerTransport = {
        ...result.data,
        close: () => {
          if (open) {
            open = false;
            stats.openJoins -= 1;
          }
          result.data.close();
        },
      };
      return ok(connection);
    },
  };
  return { transport: tracked, stats };
}

function renderApp(path: string, transport: Transport, recovery: AppRecovery = RECOVERY_OFF) {
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter({
    context: { transport, recovery, sound: createFakeSound() },
    history,
    basepath: '/',
  });
  const view = render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
  return { ...view, router, view: within(view.container) };
}

type RenderedApp = ReturnType<typeof renderApp>;

async function readRoomCode(app: RenderedApp): Promise<RoomCode> {
  const code = await app.view.findByRole('img', { name: /Room code/ });
  return (code.textContent ?? '') as RoomCode;
}

async function openFromForm(app: RenderedApp): Promise<void> {
  await userEvent.click(await app.view.findByRole('button', { name: 'Open room' }));
}

async function joinAs(app: RenderedApp, name: string): Promise<void> {
  const user = userEvent.setup();
  await user.type(await app.view.findByLabelText('Your name'), name);
  await user.click(app.view.getByRole('button', { name: 'Join room' }));
  await app.view.findByText('Waiting for the host');
}

function openRawHost(network: FakeNetwork, code: RoomCode = ABCD): HostStore {
  return createHostStore({
    transport: network.createTransport({ peerId: 'raw-host' }),
    clock: () => Date.now(),
    code,
    crypto,
  });
}

async function openedRawHost(network: FakeNetwork, code: RoomCode = ABCD): Promise<HostStore> {
  const host = openRawHost(network, code);
  await waitFor(() => {
    expect(host.getState().status).toBe('open');
  });
  return host;
}

const presences = (host: HostStore) => host.getState().room.players.map((entry) => entry.presence);

const pageHide = (persisted = false) =>
  act(() => {
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted }));
  });
const pageShow = (persisted: boolean) =>
  act(() => {
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
  });

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const rowOf = (app: RenderedApp, name: string): HTMLElement => {
  const row = app.view.getByText(name).closest('li');
  if (row === null) throw new Error(`no row for ${name}`);
  return row;
};

beforeEach(() => {
  vi.mocked(generateRoomCode).mockReset();
  vi.mocked(generateRoomCode).mockReturnValue(ABCD);
});

afterEach(() => {
  setVisibility('visible');
});

describe('a player page', () => {
  it('puts a refreshed player back in the room as themselves', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    const recovery = newTab(browser);
    const host = await openedRawHost(network);
    const before = renderApp(`/join?code=${ABCD}`, network.createTransport(), recovery);
    await joinAs(before, 'Alice');
    const [alice] = host.getState().room.players;
    before.unmount();
    await waitFor(() => {
      expect(presences(host)).toEqual(['away']);
    });

    const after = renderApp('/join', network.createTransport(), recovery);

    expect(await after.view.findByText('Waiting for the host')).toBeVisible();
    expect(after.view.queryByLabelText('Your name')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(presences(host)).toEqual(['connected']);
    });
    expect(host.getState().room.players.map((entry) => entry.id)).toEqual([alice?.id]);
    host.getState().close();
  });

  it('keeps exactly one live connection while StrictMode mounts the page twice', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    const recovery = newTab(browser);
    const host = await openedRawHost(network);
    const first = renderApp(`/join?code=${ABCD}`, network.createTransport(), recovery);
    await joinAs(first, 'Alice');
    first.unmount();
    const { transport, stats } = track(network.createTransport());

    const second = renderApp('/join', transport, recovery);

    expect(await second.view.findByText('Waiting for the host')).toBeVisible();
    await wait(100);
    expect(stats.openJoins).toBe(1);
    expect(presences(host)).toEqual(['connected']);
    host.getState().close();
  });

  it('comes back after a page hide and a restore from the back-forward cache', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    const host = await openedRawHost(network);
    const { transport, stats } = track(network.createTransport());
    const app = renderApp(`/join?code=${ABCD}`, transport, newTab(browser));
    await joinAs(app, 'Alice');
    const [alice] = host.getState().room.players;

    pageHide(true);
    await waitFor(() => {
      expect(presences(host)).toEqual(['away']);
    });
    expect(stats.openJoins).toBe(0);
    pageShow(true);

    expect(await app.view.findByText('Waiting for the host')).toBeVisible();
    await waitFor(() => {
      expect(presences(host)).toEqual(['connected']);
    });
    expect(stats.openJoins).toBe(1);
    expect(host.getState().room.players.map((entry) => entry.id)).toEqual([alice?.id]);
    host.getState().close();
  });

  it('closes the connection when the page goes away and keeps the seat for the next load', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    const recovery = newTab(browser);
    const host = await openedRawHost(network);
    const { transport, stats } = track(network.createTransport());
    const app = renderApp(`/join?code=${ABCD}`, transport, recovery);
    await joinAs(app, 'Alice');

    pageHide(false);
    await waitFor(() => {
      expect(presences(host)).toEqual(['away']);
    });
    pageShow(false);

    await wait(100);
    expect(stats.openJoins).toBe(0);
    expect(recovery.seats?.loadMine().success).toBe(true);
    host.getState().close();
  });

  it('retries at once when the browser comes back online or the page is visible again', async () => {
    const network = createFakeNetwork();
    const host = await openedRawHost(network);
    const { transport, stats } = track(network.createTransport());
    const app = renderApp(`/join?code=${ABCD}`, transport, newTab(newBrowser()));
    await joinAs(app, 'Alice');
    host.getState().close();
    await app.view.findByText('Host is away');
    await waitFor(() => {
      expect(stats.joins).toBeGreaterThanOrEqual(2);
    });
    const afterFirstFailure = stats.joins;

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => {
      expect(stats.joins).toBe(afterFirstFailure + 1);
    });
    setVisibility('hidden');
    await wait(20);
    expect(stats.joins).toBe(afterFirstFailure + 1);
    setVisibility('visible');

    await waitFor(() => {
      expect(stats.joins).toBe(afterFirstFailure + 2);
    });
  });

  it('does not retry on online while the player is connected', async () => {
    const network = createFakeNetwork();
    const host = await openedRawHost(network);
    const { transport, stats } = track(network.createTransport());
    const app = renderApp(`/join?code=${ABCD}`, transport, newTab(newBrowser()));
    await joinAs(app, 'Alice');
    const joins = stats.joins;

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    setVisibility('visible');

    await wait(50);
    expect(stats.joins).toBe(joins);
    host.getState().close();
  });

  it('does not retry on online or when visible again once the room is closed', async () => {
    const network = createFakeNetwork();
    const host = await openedRawHost(network);
    const { transport, stats } = track(network.createTransport());
    const app = renderApp(`/join?code=${ABCD}`, transport, newTab(newBrowser()));
    await joinAs(app, 'Alice');
    host.getState().closeRoom();
    await app.view.findByRole('heading', { name: 'Room closed' });
    await wait(50);
    const joins = stats.joins;

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    setVisibility('hidden');
    setVisibility('visible');

    await wait(100);
    expect(stats.joins).toBe(joins);
    expect(app.view.getByRole('heading', { name: 'Room closed' })).toBeVisible();
  });

  it('removes its page listeners when it unmounts', async () => {
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');
    const app = renderApp('/join', createFakeNetwork().createTransport(), newTab(newBrowser()));
    await app.view.findByLabelText('Room code');

    app.unmount();

    const names = ['pagehide', 'pageshow', 'online'] as const;
    for (const name of names) {
      const adds = added.mock.calls.filter(([type]) => type === name).length;
      const removes = removed.mock.calls.filter(([type]) => type === name).length;
      expect(adds).toBeGreaterThan(0);
      expect(removes).toBe(adds);
    }
    added.mockRestore();
    removed.mockRestore();
  });

  it('offers a saved seat to a tab with no seat of its own and never claims it unasked', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    const host = await openedRawHost(network);
    const first = renderApp(`/join?code=${ABCD}`, network.createTransport(), newTab(browser));
    await joinAs(first, 'Ann');
    first.unmount();
    await waitFor(() => {
      expect(presences(host)).toEqual(['away']);
    });
    const { transport, stats } = track(network.createTransport());

    const second = renderApp(`/join?code=${ABCD}`, transport, newTab(browser));

    const offer = await second.view.findByRole('button', { name: 'Rejoin as Ann?' });
    expect(second.view.getByRole('button', { name: 'Join room' })).toBeVisible();
    await wait(100);
    expect(stats.joins).toBe(0);
    expect(presences(host)).toEqual(['away']);
    await userEvent.click(offer);
    expect(await second.view.findByText('Waiting for the host')).toBeVisible();
    await waitFor(() => {
      expect(presences(host)).toEqual(['connected']);
    });
    host.getState().close();
  });

  it('only joins as new on an insecure page', async () => {
    const network = createFakeNetwork();
    const host = await openedRawHost(network);
    const recovery = RECOVERY_OFF;
    const first = renderApp(`/join?code=${ABCD}`, network.createTransport(), recovery);
    await joinAs(first, 'Ann');
    first.unmount();

    const second = renderApp('/join', network.createTransport(), recovery);

    expect(await second.view.findByLabelText('Your name')).toBeVisible();
    expect(second.view.queryByRole('button', { name: /Rejoin as/ })).not.toBeInTheDocument();
    host.getState().close();
  });

  it('forgets the seat when the player leaves while reconnecting', async () => {
    const network = createFakeNetwork();
    const recovery = newTab(newBrowser());
    const host = await openedRawHost(network);
    const app = renderApp(`/join?code=${ABCD}`, network.createTransport(), recovery);
    await joinAs(app, 'Ann');
    await waitFor(() => {
      expect(recovery.seats?.loadMine().success).toBe(true);
    });
    host.getState().close();
    await app.view.findByText('Host is away');

    await userEvent.click(app.view.getByRole('button', { name: 'Leave' }));

    expect(await app.view.findByLabelText('Your name')).toBeVisible();
    expect(recovery.seats?.listOffers().success && recovery.seats.listOffers()).toEqual(ok([]));
  });

  it('forgets the seat from Join another room on a closed room', async () => {
    const network = createFakeNetwork();
    const recovery = newTab(newBrowser());
    const host = await openedRawHost(network);
    const app = renderApp(`/join?code=${ABCD}`, network.createTransport(), recovery);
    await joinAs(app, 'Ann');
    await waitFor(() => {
      expect(recovery.seats?.loadMine().success).toBe(true);
    });
    host.getState().closeRoom();
    await app.view.findByRole('heading', { name: 'Room closed' });
    await wait(SETTLE_MS);

    await userEvent.click(app.view.getByRole('button', { name: 'Join another room' }));

    expect(await app.view.findByLabelText('Your name')).toBeVisible();
    expect(recovery.seats?.listOffers()).toEqual(ok([]));
    expect(recovery.seats?.loadMine().success).toBe(false);
  });

  it('keeps the last screen under the notice, with the buzzer off, while reconnecting', async () => {
    const network = createFakeNetwork();
    const host = await openedRawHost(network);
    const app = renderApp(`/join?code=${ABCD}`, network.createTransport(), newTab(newBrowser()));
    await joinAs(app, 'Ann');
    act(() => {
      host.getState().arm();
    });
    await app.view.findByText('Buzzer is open');

    host.getState().close();

    expect(await app.view.findByText('Host is away')).toBeVisible();
    const buzz = app.view.getByRole('button', { name: 'Buzz' });
    expect(buzz).toHaveAttribute('aria-disabled', 'true');
    expect(app.view.queryByText('Buzzer is open')).not.toBeInTheDocument();
  });
});

describe('a host page', () => {
  async function hostWithAlice(network: FakeNetwork, browser: Browser) {
    const hostRecovery = newTab(browser);
    const host = renderApp('/host', network.createTransport(), hostRecovery);
    await openFromForm(host);
    expect(await readRoomCode(host)).toBe(ABCD);
    const alice = renderApp(`/join?code=${ABCD}`, network.createTransport(), newTab(browser));
    await joinAs(alice, 'Alice');
    await host.view.findByText('Alice');
    return { host, hostRecovery, alice };
  }

  it('resumes its own room after a refresh without asking', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    const { host, hostRecovery, alice } = await hostWithAlice(network, browser);
    host.unmount();
    await alice.view.findByText('Host is away');

    const refreshed = renderApp('/host', network.createTransport(), hostRecovery);

    expect(await readRoomCode(refreshed)).toBe(ABCD);
    expect(refreshed.view.queryByRole('button', { name: /Resume room/ })).not.toBeInTheDocument();
    expect(refreshed.view.getByText('Alice')).toBeVisible();
    await waitFor(() => {
      expect(rowOf(refreshed, 'Alice')).not.toHaveTextContent('away');
    }, SLOW);
    expect(await alice.view.findByText('Waiting for the host', {}, SLOW)).toBeVisible();
  });

  it('runs one host under StrictMode and holds the room lock', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    const { transport, stats } = track(network.createTransport());
    const host = renderApp('/host', transport, newTab(browser));
    await openFromForm(host);

    await readRoomCode(host);

    await waitFor(() => {
      expect(stats.openHosts).toBe(1);
    });
    expect(await browser.lock.isHeld(ABCD)).toEqual(ok(true));
    expect(stats.hostTokens).toHaveLength(1);
  });

  it('runs one host after a refresh under StrictMode', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    const { host, hostRecovery } = await hostWithAlice(network, browser);
    host.unmount();
    const { transport, stats } = track(network.createTransport());

    const refreshed = renderApp('/host', transport, hostRecovery);

    expect(await readRoomCode(refreshed)).toBe(ABCD);
    await wait(100);
    expect(stats.openHosts).toBe(1);
    expect(refreshed.view.queryByText(/open in another tab/)).not.toBeInTheDocument();
  });

  it('keeps the room through a page hide and a restore from the back-forward cache', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    const { transport, stats } = track(network.createTransport());
    const hostRecovery = newTab(browser);
    const host = renderApp('/host', transport, hostRecovery);
    await openFromForm(host);
    await readRoomCode(host);
    const player = createHostRoomSave({ store: browser.local, clock: browser.clock.read });
    await waitFor(() => {
      expect(player.load(ABCD).success).toBe(true);
    });

    pageHide(true);
    await host.view.findByRole('heading', { name: 'Room closed' });
    expect(player.load(ABCD).success).toBe(true);
    pageShow(true);

    expect(await readRoomCode(host)).toBe(ABCD);
    await wait(100);
    expect(stats.openHosts).toBe(1);
    expect(player.load(ABCD).success).toBe(true);
  });

  it('keeps the save and frees the lock when the page really goes away', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    const host = renderApp('/host', network.createTransport(), newTab(browser));
    await openFromForm(host);
    await readRoomCode(host);
    const rooms = createHostRoomSave({ store: browser.local, clock: browser.clock.read });
    await waitFor(() => {
      expect(rooms.load(ABCD).success).toBe(true);
    });

    pageHide(false);

    await host.view.findByRole('heading', { name: 'Room closed' });
    expect(rooms.load(ABCD).success).toBe(true);
    expect(await browser.lock.isHeld(ABCD)).toEqual(ok(false));
  });

  it('deletes the save only when the host closes the room', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    const { host } = await hostWithAlice(network, browser);
    const rooms = createHostRoomSave({ store: browser.local, clock: browser.clock.read });
    const user = userEvent.setup();
    await wait(SETTLE_MS);
    expect(rooms.load(ABCD).success).toBe(true);

    await user.click(host.view.getByRole('button', { name: 'Close room' }));
    await wait(SETTLE_MS);
    await user.click(host.view.getByRole('button', { name: 'Press again to close room' }));

    await host.view.findByRole('heading', { name: 'Room closed' });
    expect(rooms.load(ABCD)).toEqual({ success: false, error: 'none' });
  });

  it('offers a new tab to resume the saved room or start a new one', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    const { host } = await hostWithAlice(network, browser);
    host.unmount();

    const tab = renderApp('/host', network.createTransport(), newTab(browser));

    expect(await tab.view.findByText('This browser saved a room with 1 player.')).toBeVisible();
    expect(tab.view.getByRole('button', { name: 'Start a new room' })).toBeVisible();
    await userEvent.click(tab.view.getByRole('button', { name: 'Resume room ABCD' }));
    expect(await readRoomCode(tab)).toBe(ABCD);
    expect(tab.view.getByText('Alice')).toBeVisible();
  });

  it('starts a new room from a new tab and keeps the offered room saved and resumable', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    const { host } = await hostWithAlice(network, browser);
    host.unmount();
    const rooms = createHostRoomSave({ store: browser.local, clock: browser.clock.read });
    const tab = renderApp('/host', network.createTransport(), newTab(browser));
    const startNew = await tab.view.findByRole('button', { name: 'Start a new room' });

    vi.mocked(generateRoomCode).mockReturnValue(WXYZ);
    await userEvent.click(startNew);
    await openFromForm(tab);

    expect(await readRoomCode(tab)).toBe(WXYZ);
    await wait(100);
    expect(rooms.load(ABCD).success).toBe(true);
    expect(rooms.load(WXYZ).success).toBe(true);
    const another = renderApp('/host', network.createTransport(), newTab(browser));
    await userEvent.click(await another.view.findByRole('button', { name: 'Resume room ABCD' }));
    expect(await readRoomCode(another)).toBe(ABCD);
    expect(another.view.getByText('Alice')).toBeVisible();
  });

  it('says the room is open in another tab and offers only a new room', async () => {
    const network = createFakeNetwork();
    const browser = newBrowser();
    await hostWithAlice(network, browser);

    const tab = renderApp('/host', network.createTransport(), newTab(browser));

    expect(await tab.view.findByText('Room ABCD is open in another tab.')).toBeVisible();
    expect(tab.view.queryByRole('button', { name: /Resume room/ })).not.toBeInTheDocument();
    expect(browser.timers.delays).toEqual([]);
    vi.mocked(generateRoomCode).mockReturnValue(WXYZ);
    await userEvent.click(tab.view.getByRole('button', { name: 'Start a new room' }));
    await openFromForm(tab);
    expect(await readRoomCode(tab)).toBe(WXYZ);
  });

  it('says a damaged save cannot be resumed and still starts a new room', async () => {
    const browser = newBrowser();
    browser.local.raw.set(HOST_ROOM_KEY, '{not json');

    const tab = renderApp('/host', createFakeNetwork().createTransport(), newTab(browser));

    expect(
      await tab.view.findByText('The saved room could not be read, so it cannot be resumed.'),
    ).toBeVisible();
    await userEvent.click(tab.view.getByRole('button', { name: 'Start a new room' }));
    await openFromForm(tab);
    expect(await readRoomCode(tab)).toBe(ABCD);
  });

  describe('when the room code still looks taken', () => {
    async function takenCode() {
      const network = createFakeNetwork();
      const browser = newBrowser();
      const { host, hostRecovery } = await hostWithAlice(network, browser);
      host.unmount();
      const occupant = await network.createTransport().host(ABCD);
      if (!occupant.success) throw new Error('could not occupy the code');
      return { network, browser, hostRecovery, occupant: occupant.data };
    }

    it('shows Getting your room back, retries, and opens the same code once it is free', async () => {
      const { network, browser, hostRecovery, occupant } = await takenCode();

      const refreshed = renderApp('/host', network.createTransport(), hostRecovery);

      expect(
        await refreshed.view.findByRole('heading', { name: 'Getting your room back' }),
      ).toBeVisible();
      await waitFor(() => {
        expect(browser.timers.pending()).toBe(1);
      });
      browser.clock.now += 30_000;
      occupant.close();
      browser.timers.flush();

      expect(await readRoomCode(refreshed)).toBe(ABCD);
      expect(refreshed.view.getByText('Alice')).toBeVisible();
    });

    it('offers Try again and Start a new room after two minutes', async () => {
      const { network, browser, hostRecovery, occupant } = await takenCode();
      const refreshed = renderApp('/host', network.createTransport(), hostRecovery);
      await refreshed.view.findByRole('heading', { name: 'Getting your room back' });
      await waitFor(() => {
        expect(browser.timers.pending()).toBe(1);
      });

      browser.clock.now += 2 * 60_000;
      browser.timers.flush();

      const tryAgain = await refreshed.view.findByRole('button', { name: 'Try again' });
      expect(refreshed.view.getByRole('button', { name: 'Start a new room' })).toBeVisible();
      expect(browser.timers.pending()).toBe(0);
      occupant.close();
      await userEvent.click(tryAgain);
      expect(await readRoomCode(refreshed)).toBe(ABCD);
    });
  });

  it('opens a plain new room on an insecure page', async () => {
    const network = createFakeNetwork();
    const { transport, stats } = track(network.createTransport());

    const host = renderApp('/host', transport, RECOVERY_OFF);
    await openFromForm(host);

    expect(await readRoomCode(host)).toBe(ABCD);
    await waitFor(() => {
      expect(stats.openHosts).toBe(1);
    });
    expect(stats.hostTokens).toEqual([undefined]);
  });
});

describe('a host page and the room lock', () => {
  const slowLock = () =>
    createMemoryRoomLock({
      deferRelease: (done) => {
        setTimeout(done, 30);
      },
    });

  async function leaveSavedRoom(lock: RoomLock) {
    const network = createFakeNetwork();
    const browser = newBrowser(lock);
    const hostRecovery = newTab(browser);
    const first = renderApp('/host', network.createTransport(), hostRecovery);
    await openFromForm(first);
    expect(await readRoomCode(first)).toBe(ABCD);
    first.unmount();
    await wait(100);
    return { network, browser, hostRecovery };
  }

  it('resumes after a refresh under StrictMode while the lock frees late', async () => {
    const { network, browser, hostRecovery } = await leaveSavedRoom(slowLock());
    const { transport, stats } = track(network.createTransport());

    const app = renderApp('/host', transport, hostRecovery);

    expect(await readRoomCode(app)).toBe(ABCD);
    await wait(150);
    expect(stats.openHosts).toBe(1);
    expect(await browser.lock.isHeld(ABCD)).toEqual(ok(true));
    expect(browser.timers.delays).toEqual([]);
  });

  it('resumes after a page hide and a restore from the cache while the lock frees late', async () => {
    const { network, browser, hostRecovery } = await leaveSavedRoom(slowLock());
    const { transport, stats } = track(network.createTransport());
    const app = renderApp('/host', transport, hostRecovery);
    await readRoomCode(app);

    pageHide(true);
    await app.view.findByRole('heading', { name: 'Room closed' });
    pageShow(true);

    expect(await readRoomCode(app)).toBe(ABCD);
    await wait(150);
    expect(stats.openHosts).toBe(1);
    expect(browser.timers.delays).toEqual([]);
  });

  it('lets a restart wait for the lock of the room it was still hosting', async () => {
    const { network, browser, hostRecovery } = await leaveSavedRoom(slowLock());
    const { transport, stats } = track(network.createTransport());
    const app = renderApp('/host', transport, hostRecovery);
    await readRoomCode(app);

    pageShow(true);

    expect(await readRoomCode(app)).toBe(ABCD);
    await wait(150);
    expect(stats.openHosts).toBe(1);
    expect(browser.timers.delays).toEqual([]);
  });

  it('resumes an own room whose lock frees within the retry time', async () => {
    const { network, browser, hostRecovery } = await leaveSavedRoom(createMemoryRoomLock());
    const blocker = await browser.lock.acquire(ABCD);
    if (!blocker.success) throw new Error('could not hold the lock');

    const app = renderApp('/host', network.createTransport(), hostRecovery);
    await waitFor(() => {
      expect(browser.timers.pending()).toBe(1);
    });
    expect(app.view.queryByText(/open in another tab/)).not.toBeInTheDocument();
    await blocker.data.release();
    browser.timers.flush();

    expect(await readRoomCode(app)).toBe(ABCD);
    expect(browser.timers.delays.reduce((total, ms) => total + ms, 0)).toBeLessThanOrEqual(1_500);
  });

  it('says the room is open in another tab when an own room stays locked after the retries', async () => {
    const { network, browser, hostRecovery } = await leaveSavedRoom(createMemoryRoomLock());
    await browser.lock.acquire(ABCD);

    const app = renderApp('/host', network.createTransport(), hostRecovery);
    for (let turn = 0; turn < 20; turn += 1) {
      if (app.view.queryByText('Room ABCD is open in another tab.') !== null) break;
      await wait(10);
      browser.timers.flush();
    }

    expect(await app.view.findByText('Room ABCD is open in another tab.')).toBeVisible();
    const waited = browser.timers.delays.reduce((total, ms) => total + ms, 0);
    expect(waited).toBeGreaterThanOrEqual(900);
    expect(waited).toBeLessThanOrEqual(1_500);
    expect(browser.timers.pending()).toBe(0);
  });

  it('closes a resume that finishes after the page was left and frees the lock', async () => {
    const network = createFakeNetwork();
    const inner = createMemoryRoomLock();
    let open: () => void = () => undefined;
    let gate: Promise<void> = Promise.resolve();
    const gated: RoomLock = {
      isHeld: inner.isHeld,
      acquire: async (code) => {
        await gate;
        return inner.acquire(code);
      },
    };
    const browser = newBrowser(gated);
    const hostRecovery = newTab(browser);
    const first = renderApp('/host', network.createTransport(), hostRecovery);
    await openFromForm(first);
    await readRoomCode(first);
    first.unmount();
    await wait(50);
    gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { transport, stats } = track(network.createTransport());
    const app = renderApp('/host', transport, hostRecovery);
    await wait(50);

    app.unmount();
    open();
    await wait(100);

    expect(stats.openHosts).toBe(0);
    expect(await inner.isHeld(ABCD)).toEqual(ok(false));
  });

  it('does not restart for a page show that was not restored from the cache', async () => {
    const { network, hostRecovery } = await leaveSavedRoom(createMemoryRoomLock());
    const { transport, stats } = track(network.createTransport());
    const app = renderApp('/host', transport, hostRecovery);
    await readRoomCode(app);

    pageShow(false);

    await wait(100);
    expect(stats.hostTokens).toHaveLength(1);
    expect(stats.openHosts).toBe(1);
  });

  it('removes its page listeners when it unmounts', async () => {
    const { network, hostRecovery } = await leaveSavedRoom(createMemoryRoomLock());
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');
    const app = renderApp('/host', network.createTransport(), hostRecovery);
    await readRoomCode(app);

    app.unmount();

    for (const name of ['pagehide', 'pageshow']) {
      const adds = added.mock.calls.filter(([type]) => type === name).length;
      const removes = removed.mock.calls.filter(([type]) => type === name).length;
      expect(adds).toBeGreaterThan(0);
      expect(removes).toBe(adds);
    }
    added.mockRestore();
    removed.mockRestore();
  });

  it('shows the cannot-resume screen when the offered save vanished before Resume', async () => {
    const { network, browser } = await leaveSavedRoom(createMemoryRoomLock());
    const tab = renderApp('/host', network.createTransport(), newTab(browser));
    const resumeButton = await tab.view.findByRole('button', { name: 'Resume room ABCD' });
    createHostRoomSave({ store: browser.local, clock: browser.clock.read }).remove(ABCD);

    await userEvent.click(resumeButton);

    expect(
      await tab.view.findByText('The saved room is gone, so it cannot be resumed.'),
    ).toBeVisible();
    expect(tab.view.queryByLabelText(/Room code/)).not.toBeInTheDocument();
  });

  it('stops the getting-back retry when the page is left', async () => {
    const { network, browser, hostRecovery } = await leaveSavedRoom(createMemoryRoomLock());
    const occupant = await network.createTransport().host(ABCD);
    expect(occupant.success).toBe(true);
    const app = renderApp('/host', network.createTransport(), hostRecovery);
    await app.view.findByRole('heading', { name: 'Getting your room back' });
    await waitFor(() => {
      expect(browser.timers.pending()).toBe(1);
    });

    app.unmount();

    expect(browser.timers.pending()).toBe(0);
  });
});
