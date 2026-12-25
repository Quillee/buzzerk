import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateRoomCode } from '../domain/roomCode';
import { ok } from '../domain/result';
import type { HostTransport, Transport } from '../domain/transport';
import type { RoomCode } from '../domain/types';
import { systemClock } from '../session/clock';
import { DOUBLE_CLICK_SETTLE_MS } from '../screens/usePressGuard';
import { createHostStore } from '../session/hostStore';
import { createPlayerStore } from '../session/playerStore';
import { createFakeNetwork } from '../transport/fakeTransport';
import { RECOVERY_OFF } from './context';
import { createAppRouter } from './createAppRouter';
import { createFakeSound } from './fakeSound';

vi.mock('../domain/roomCode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../domain/roomCode')>();
  return { ...actual, generateRoomCode: vi.fn(actual.generateRoomCode) };
});

const ABCD = 'ABCD' as RoomCode;
const WXYZ = 'WXYZ' as RoomCode;

function renderApp(path: string, transport: Transport) {
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter({
    context: { transport, recovery: RECOVERY_OFF, sound: createFakeSound() },
    history,
    basepath: '/',
  });
  const view = render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
  return { ...view, router };
}

type RenderedApp = ReturnType<typeof renderApp>;

async function readRoomCode(app: RenderedApp): Promise<RoomCode> {
  const code = await within(app.container).findByRole('img', { name: /Room code/ });
  return (code.textContent ?? '') as RoomCode;
}

async function openRoomFromForm(app: RenderedApp): Promise<void> {
  const open = await within(app.container).findByRole('button', { name: 'Open room' });
  await userEvent.click(open);
}

async function joinAs(app: RenderedApp, name: string): Promise<void> {
  const user = userEvent.setup();
  const view = within(app.container);
  await user.type(await view.findByLabelText('Your name'), name);
  await user.click(view.getByRole('button', { name: 'Join room' }));
  await view.findByText('Waiting for the host');
}

const HOST_BUTTON_SETTLE_MS = DOUBLE_CLICK_SETTLE_MS + 50;

function waitForHostButton() {
  return new Promise((resolve) => setTimeout(resolve, HOST_BUTTON_SETTLE_MS));
}

function trackOpenRooms(transport: Transport) {
  const openRooms = new Set<HostTransport>();
  const tracked: Transport = {
    host: async (code) => {
      const result = await transport.host(code);
      if (!result.success) return result;
      const room = result.data;
      openRooms.add(room);
      return ok({
        ...room,
        close: () => {
          openRooms.delete(room);
          room.close();
        },
      });
    },
    join: transport.join,
  };
  return { transport: tracked, openRooms };
}

beforeEach(() => {
  vi.mocked(generateRoomCode).mockReset();
});

describe('routing', () => {
  it('navigates from the landing page to the host screen', async () => {
    const app = renderApp('/', createFakeNetwork().createTransport());

    await userEvent.click(
      await within(app.container).findByRole('button', { name: 'Host a game' }),
    );

    await waitFor(() => {
      expect(app.router.state.location.pathname).toBe('/host');
    });
    expect(
      await within(app.container).findByRole('radiogroup', { name: 'When an answer is wrong' }),
    ).toBeVisible();
    await openRoomFromForm(app);
    expect(await within(app.container).findByRole('img', { name: /Room code/ })).toBeVisible();
  });

  it('opens a new room with the rule the host picked', async () => {
    const network = createFakeNetwork();
    const host = renderApp('/host', network.createTransport());
    const user = userEvent.setup();
    await user.click(
      await within(host.container).findByRole('radio', {
        name: 'Wrong answer ends the question',
      }),
    );
    await user.click(within(host.container).getByRole('button', { name: 'Open room' }));
    const code = await readRoomCode(host);

    const playerStore = createPlayerStore({
      transport: network.createTransport(),
      clock: systemClock,
    });
    await playerStore.getState().join(code, 'Raw');

    await waitFor(() => {
      expect(playerStore.getState().room?.settings).toEqual({ rebuzzRule: 'wrongEndsQuestion' });
    });
  });

  it('navigates from the landing page to the join screen', async () => {
    const app = renderApp('/', createFakeNetwork().createTransport());

    await userEvent.click(
      await within(app.container).findByRole('button', { name: 'Join a game' }),
    );

    await waitFor(() => {
      expect(app.router.state.location.pathname).toBe('/join');
    });
    expect(await within(app.container).findByLabelText('Room code')).toBeInTheDocument();
  });

  it('pre-fills a valid room code from the URL', async () => {
    const app = renderApp('/join?code=abcd', createFakeNetwork().createTransport());

    expect(await within(app.container).findByLabelText('Room code')).toHaveValue('ABCD');
  });

  it('leaves the room code empty when the URL code is invalid', async () => {
    const app = renderApp('/join?code=ab', createFakeNetwork().createTransport());

    expect(await within(app.container).findByLabelText('Room code')).toHaveValue('');
  });

  it.each([
    ['2345', '2345'],
    ['2E34', '2E34'],
    ['7e22', '7E22'],
    ['ABCD', 'ABCD'],
    ['true', 'TRUE'],
    ['null', 'NULL'],
  ])('pre-fills the number-like or word-like code %s', async (code, expected) => {
    const app = renderApp(`/join?code=${code}`, createFakeNetwork().createTransport());

    expect(await within(app.container).findByLabelText('Room code')).toHaveValue(expected);
  });

  it.each([
    'code=%5B1%5D',
    'code=[1]',
    'code=%',
    'code=%22ABCD%22',
    'code=false',
    'code=',
    'code=ABCD&code=WXYZ',
    'code=2345&code=2345',
  ])('leaves the room code empty without an error for ?%s', async (query) => {
    const app = renderApp(`/join?${query}`, createFakeNetwork().createTransport());

    expect(await within(app.container).findByLabelText('Room code')).toHaveValue('');
  });

  it('keeps a numeric code readable in the URL across navigation', async () => {
    const app = renderApp('/', createFakeNetwork().createTransport());
    await within(app.container).findByRole('button', { name: 'Join a game' });

    await app.router.navigate({ to: '/join', search: { code: '2345' as RoomCode } });

    expect(await within(app.container).findByLabelText('Room code')).toHaveValue('2345');
    expect(app.router.history.location.search).toBe('?code=2345');
  });

  it('shows the not found page for unknown routes', async () => {
    const app = renderApp('/nowhere', createFakeNetwork().createTransport());

    const view = within(app.container);
    expect(await view.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(view.getByRole('link', { name: 'Go home' })).toHaveAttribute('href', '/');
  });
});

describe('hosting', () => {
  it('keeps exactly one room open under StrictMode', async () => {
    const { transport, openRooms } = trackOpenRooms(createFakeNetwork().createTransport());

    const host = renderApp('/host', transport);
    await openRoomFromForm(host);
    await readRoomCode(host);

    await waitFor(() => {
      expect(openRooms.size).toBe(1);
    });
  });

  it('lets a player join the room the host shows', async () => {
    const network = createFakeNetwork();
    const host = renderApp('/host', network.createTransport());
    await openRoomFromForm(host);
    const code = await readRoomCode(host);

    const player = renderApp(`/join?code=${code}`, network.createTransport());
    await joinAs(player, 'Alice');

    expect(await within(host.container).findByText('Alice')).toBeInTheDocument();
  });

  it('opens with a fresh code when the first generated code is taken', async () => {
    const network = createFakeNetwork();
    const occupant = await network.createTransport().host(ABCD);
    expect(occupant.success).toBe(true);
    vi.mocked(generateRoomCode).mockReturnValueOnce(ABCD).mockReturnValueOnce(ABCD);

    const host = renderApp('/host', network.createTransport());
    await openRoomFromForm(host);

    expect(await readRoomCode(host)).not.toBe(ABCD);
  });

  it('shows the failure after three retries when every code is taken', async () => {
    const network = createFakeNetwork();
    await network.createTransport().host(ABCD);
    vi.mocked(generateRoomCode).mockReturnValue(ABCD);

    const host = renderApp('/host', network.createTransport());
    await openRoomFromForm(host);

    expect(
      await within(host.container).findByText('That room code is in use.'),
    ).toBeInTheDocument();
    expect(generateRoomCode).toHaveBeenCalledTimes(4);
  });

  it('tells players the host disconnected when the host leaves', async () => {
    const network = createFakeNetwork();
    const host = renderApp('/host', network.createTransport());
    await openRoomFromForm(host);
    const code = await readRoomCode(host);
    const player = renderApp(`/join?code=${code}`, network.createTransport());
    await joinAs(player, 'Alice');

    host.unmount();

    expect(
      await within(player.container).findByRole('heading', { name: 'Host disconnected' }),
    ).toBeInTheDocument();
  });

  it('tells players the host is gone when the host page hides', async () => {
    const network = createFakeNetwork();
    const host = renderApp('/host', network.createTransport());
    await openRoomFromForm(host);
    const code = await readRoomCode(host);
    const playerStore = createPlayerStore({
      transport: network.createTransport(),
      clock: systemClock,
    });
    await playerStore.getState().join(code, 'Raw');
    await waitFor(() => {
      expect(playerStore.getState().status).toBe('connected');
    });

    window.dispatchEvent(new Event('pagehide'));

    await waitFor(() => {
      expect(playerStore.getState().status).toBe('hostGone');
    });
  });
});

describe('restarting', () => {
  it('retries a taken code again after Try again', async () => {
    const network = createFakeNetwork();
    await network.createTransport().host(ABCD);
    vi.mocked(generateRoomCode).mockReturnValue(ABCD);
    const host = renderApp('/host', network.createTransport());
    await openRoomFromForm(host);
    const tryAgain = await within(host.container).findByRole('button', { name: 'Try again' });

    vi.mocked(generateRoomCode).mockReturnValue(WXYZ).mockReturnValueOnce(ABCD);
    await userEvent.click(tryAgain);

    expect(await readRoomCode(host)).toBe(WXYZ);
  });

  it('keeps the picked rule when a taken code is retried', async () => {
    const network = createFakeNetwork();
    await network.createTransport().host(ABCD);
    vi.mocked(generateRoomCode).mockReturnValueOnce(ABCD).mockReturnValue(WXYZ);
    const host = renderApp('/host', network.createTransport());
    const user = userEvent.setup();
    await user.click(
      await within(host.container).findByRole('radio', { name: 'Wrong answer ends the question' }),
    );
    await user.click(within(host.container).getByRole('button', { name: 'Open room' }));
    const code = await readRoomCode(host);

    const playerStore = createPlayerStore({
      transport: network.createTransport(),
      clock: systemClock,
    });
    await playerStore.getState().join(code, 'Raw');

    await waitFor(() => {
      expect(playerStore.getState().room?.settings).toEqual({ rebuzzRule: 'wrongEndsQuestion' });
    });
  });

  it('keeps the picked rule after Try again', async () => {
    const network = createFakeNetwork();
    await network.createTransport().host(ABCD);
    vi.mocked(generateRoomCode).mockReturnValue(ABCD);
    const host = renderApp('/host', network.createTransport());
    const user = userEvent.setup();
    await user.click(
      await within(host.container).findByRole('radio', { name: 'Wrong answer ends the question' }),
    );
    await user.click(within(host.container).getByRole('button', { name: 'Open room' }));
    const tryAgain = await within(host.container).findByRole('button', { name: 'Try again' });

    vi.mocked(generateRoomCode).mockReturnValue(WXYZ);
    await user.click(tryAgain);
    const code = await readRoomCode(host);

    const playerStore = createPlayerStore({
      transport: network.createTransport(),
      clock: systemClock,
    });
    await playerStore.getState().join(code, 'Raw');

    await waitFor(() => {
      expect(playerStore.getState().room?.settings).toEqual({ rebuzzRule: 'wrongEndsQuestion' });
    });
  });

  it('opens a new room after the page was hidden', async () => {
    const { transport, openRooms } = trackOpenRooms(createFakeNetwork().createTransport());
    const host = renderApp('/host', transport);
    await openRoomFromForm(host);
    await readRoomCode(host);

    window.dispatchEvent(new Event('pagehide'));
    const open = await within(host.container).findByRole('button', { name: 'Open a new room' });
    await waitForHostButton();
    await userEvent.click(open);

    await openRoomFromForm(host);
    await readRoomCode(host);
    await waitFor(() => {
      expect(openRooms.size).toBe(1);
    });
  });
});

describe('screen focus and titles', () => {
  it('focuses the new heading on a route change but not on first load', async () => {
    const app = renderApp('/', createFakeNetwork().createTransport());
    const view = within(app.container);
    await view.findByRole('heading', { level: 1, name: 'Buzzerk' });
    expect(document.body).toHaveFocus();
    expect(document.title).toBe('Buzzerk');

    await userEvent.click(view.getByRole('button', { name: 'Join a game' }));

    const heading = await view.findByRole('heading', { level: 1, name: 'Join a game' });
    await waitFor(() => {
      expect(heading).toHaveFocus();
    });
    expect(document.title).toBe('Join a game · Buzzerk');
  });

  it('focuses the room heading after navigating to host', async () => {
    const app = renderApp('/', createFakeNetwork().createTransport());
    const view = within(app.container);

    await userEvent.click(await view.findByRole('button', { name: 'Host a game' }));
    await openRoomFromForm(app);

    const code = await readRoomCode(app);
    const heading = view.getByRole('heading', { level: 1, name: `Room ${code}` });
    await waitFor(() => {
      expect(heading).toHaveFocus();
    });
    expect(document.title).toBe(`Room ${code} · Buzzerk`);
  });

  it('does not take focus when the host page is loaded directly', async () => {
    const app = renderApp('/host', createFakeNetwork().createTransport());

    await within(app.container).findByRole('radiogroup', { name: 'When an answer is wrong' });

    expect(document.body).toHaveFocus();
  });

  it('titles the not found page', async () => {
    const app = renderApp('/nowhere', createFakeNetwork().createTransport());

    await within(app.container).findByRole('heading', { level: 1, name: 'Page not found' });

    expect(document.title).toBe('Page not found · Buzzerk');
  });
});

describe('joining', () => {
  it('marks a player away on the host list when the player leaves the join route', async () => {
    const network = createFakeNetwork();
    const hostStore = createHostStore({
      transport: network.createTransport(),
      clock: systemClock,
      code: WXYZ,
    });
    await waitFor(() => {
      expect(hostStore.getState().status).toBe('open');
    });
    const player = renderApp(`/join?code=${WXYZ}`, network.createTransport());
    await joinAs(player, 'Alice');
    await waitFor(() => {
      expect(hostStore.getState().room.players).toHaveLength(1);
    });

    await player.router.navigate({ to: '/' });

    await waitFor(() => {
      expect(hostStore.getState().room.players.map((entry) => entry.presence)).toEqual(['away']);
    });
    hostStore.getState().close();
  });

  it('marks a player away on the host list when the player page hides', async () => {
    const network = createFakeNetwork();
    const hostStore = createHostStore({
      transport: network.createTransport(),
      clock: systemClock,
      code: WXYZ,
    });
    await waitFor(() => {
      expect(hostStore.getState().status).toBe('open');
    });
    const player = renderApp(`/join?code=${WXYZ}`, network.createTransport());
    await joinAs(player, 'Alice');
    await waitFor(() => {
      expect(hostStore.getState().room.players).toHaveLength(1);
    });

    window.dispatchEvent(new Event('pagehide'));

    await waitFor(() => {
      expect(hostStore.getState().room.players.map((entry) => entry.presence)).toEqual(['away']);
    });
    hostStore.getState().close();
  });
});

describe('full round', () => {
  it('plays one round between a host and two players', async () => {
    const network = createFakeNetwork();
    const host = renderApp('/host', network.createTransport());
    await openRoomFromForm(host);
    const code = await readRoomCode(host);
    const alice = renderApp(`/join?code=${code}`, network.createTransport());
    const bob = renderApp(`/join?code=${code}`, network.createTransport());
    await joinAs(alice, 'Alice');
    await joinAs(bob, 'Bob');
    const hostView = within(host.container);
    const user = userEvent.setup();
    expect(await hostView.findByText('Alice')).toBeInTheDocument();
    expect(await hostView.findByText('Bob')).toBeInTheDocument();

    await user.click(hostView.getByRole('button', { name: 'Arm buzzer' }));
    await within(alice.container).findByText('Buzzer is open');
    await within(bob.container).findByText('Buzzer is open');
    await user.click(within(alice.container).getByRole('button', { name: 'Buzz' }));

    expect(
      await within(alice.container).findByRole('heading', { name: "You're up!" }),
    ).toBeInTheDocument();
    expect(await within(bob.container).findByText('Alice buzzed first')).toBeInTheDocument();
    expect(await hostView.findByRole('heading', { name: 'Alice' })).toBeInTheDocument();

    await waitForHostButton();
    await user.click(hostView.getByRole('button', { name: 'End question' }));

    expect(await within(alice.container).findByText('Waiting for the host')).toBeInTheDocument();
    expect(await within(bob.container).findByText('Waiting for the host')).toBeInTheDocument();
  });
});
