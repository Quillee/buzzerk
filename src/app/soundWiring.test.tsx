import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { describe, expect, it } from 'vitest';
import type { Transport } from '../domain/transport';
import type { RoomCode } from '../domain/types';
import { createMemoryStore } from '../recovery/fakePorts';
import type { KeyValueStore } from '../recovery/ports';
import type { SoundCue } from '../sound/cues';
import type { PlayerState } from '../session/playerStore';
import { createRecordingAudio, type RecordingAudio } from '../sound/fakeAudio';
import { DOUBLE_CLICK_SETTLE_MS } from '../screens/usePressGuard';
import { createFakeNetwork } from '../transport/fakeTransport';
import { PlayerScreen } from '../screens/PlayerScreen';
import {
  armedRoom,
  createFakePlayerStore,
  idleRoom,
  lockedRoom,
  overRoom,
  player,
} from '../screens/fakeStores';
import { RECOVERY_OFF } from './context';
import { createAppRouter } from './createAppRouter';
import { createAppSound, type AppSound } from './sound';

const SETTLE_MS = DOUBLE_CLICK_SETTLE_MS + 50;

type Device = {
  readonly container: HTMLElement;
  readonly unmount: () => void;
  readonly sound: AppSound;
  readonly audio: RecordingAudio;
};

function renderDevice(
  path: string,
  transport: Transport,
  storage: KeyValueStore = createMemoryStore(),
  audio = createRecordingAudio(),
): Device {
  const sound = createAppSound({ audio, storage, foreground: null });
  const router = createAppRouter({
    context: { transport, recovery: RECOVERY_OFF, sound },
    history: createMemoryHistory({ initialEntries: [path] }),
    basepath: '/',
  });
  const view = render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
  return { container: view.container, unmount: view.unmount, sound, audio };
}

const heard = (device: Device): readonly SoundCue[] =>
  device.audio.played.map((entry) => entry.cue);

async function openRoom(host: Device): Promise<RoomCode> {
  await userEvent.click(await within(host.container).findByRole('button', { name: 'Open room' }));
  const code = await within(host.container).findByRole('img', { name: /Room code/ });
  return (code.textContent ?? '') as RoomCode;
}

async function joinAs(device: Device, name: string): Promise<void> {
  const user = userEvent.setup();
  const view = within(device.container);
  await user.type(await view.findByLabelText('Your name'), name);
  await user.click(view.getByRole('button', { name: 'Join room' }));
  await view.findByRole('button', { name: /Sound (on|off)/ });
}

const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

describe('sound wiring', () => {
  it('plays the cues of a round on the host and on each player phone', async () => {
    const network = createFakeNetwork();
    const host = renderDevice('/host', network.createTransport());
    const code = await openRoom(host);
    const alice = renderDevice(`/join?code=${code}`, network.createTransport());
    const bob = renderDevice(`/join?code=${code}`, network.createTransport());
    await joinAs(alice, 'Alice');
    await joinAs(bob, 'Bob');
    const user = userEvent.setup();
    const hostView = within(host.container);

    await user.click(await hostView.findByRole('button', { name: 'Arm buzzer' }));
    await within(alice.container).findByText('Buzzer is open');
    await user.click(within(alice.container).getByRole('button', { name: 'Buzz' }));
    await within(bob.container).findByText('Alice buzzed first');
    await settle();
    await user.click(await hostView.findByRole('button', { name: 'Correct' }));

    const expected = ['buzzerOpen', 'buzzWon', 'correct'];
    await waitFor(() => {
      expect(heard(host)).toEqual(expected);
      expect(heard(alice)).toEqual(expected);
      expect(heard(bob)).toEqual(expected);
    });
  });

  it('plays nothing to a player who joins while the buzzer is already open', async () => {
    const network = createFakeNetwork();
    const host = renderDevice('/host', network.createTransport());
    const code = await openRoom(host);
    const alice = renderDevice(`/join?code=${code}`, network.createTransport());
    await joinAs(alice, 'Alice');
    await userEvent.click(
      await within(host.container).findByRole('button', { name: 'Arm buzzer' }),
    );
    await within(alice.container).findByText('Buzzer is open');
    const late = renderDevice(`/join?code=${code}`, network.createTransport());

    await joinAs(late, 'Carol');

    expect(heard(late)).toEqual([]);
  });

  it('keeps a muted phone silent while the other devices still play', async () => {
    const network = createFakeNetwork();
    const host = renderDevice('/host', network.createTransport());
    const code = await openRoom(host);
    const alice = renderDevice(`/join?code=${code}`, network.createTransport());
    await joinAs(alice, 'Alice');
    const user = userEvent.setup();
    await user.click(within(alice.container).getByRole('button', { name: 'Sound on' }));

    await user.click(await within(host.container).findByRole('button', { name: 'Arm buzzer' }));
    await within(alice.container).findByText('Buzzer is open');

    expect(heard(alice)).toEqual([]);
    expect(heard(host)).toEqual(['buzzerOpen']);
  });

  it('shows Sound off after a reload of a phone that was muted', async () => {
    const network = createFakeNetwork();
    const host = renderDevice('/host', network.createTransport());
    const code = await openRoom(host);
    const storage = createMemoryStore();
    const first = renderDevice(`/join?code=${code}`, network.createTransport(), storage);
    await joinAs(first, 'Alice');
    await userEvent.click(within(first.container).getByRole('button', { name: 'Sound on' }));
    first.unmount();

    const reloaded = renderDevice(`/join?code=${code}`, network.createTransport(), storage);
    await joinAs(reloaded, 'Bob');

    expect(within(reloaded.container).getByRole('button', { name: 'Sound off' })).toBeVisible();
  });

  it('calls unlock once per tap on click, and never on pointerdown', async () => {
    const network = createFakeNetwork();
    const device = renderDevice('/', network.createTransport());
    const join = await within(device.container).findByRole('button', { name: 'Join a game' });

    fireEvent.pointerDown(join);
    expect(device.audio.unlockCalls).toBe(0);

    await userEvent.click(join);
    expect(device.audio.unlockCalls).toBe(1);

    fireEvent.touchEnd(document.body);
    expect(device.audio.unlockCalls).toBe(2);
  });

  it('keeps calling unlock on every tap while the audio is not running', async () => {
    const network = createFakeNetwork();
    const audio = createRecordingAudio({ running: false });
    const device = renderDevice('/', network.createTransport(), createMemoryStore(), audio);
    const join = await within(device.container).findByRole('button', { name: 'Join a game' });

    await userEvent.click(join);
    await userEvent.click(document.body);

    expect(audio.unlockCalls).toBe(2);
  });

  it('does not multiply unlock calls across remounts', async () => {
    const network = createFakeNetwork();
    const audio = createRecordingAudio();
    const first = renderDevice('/', network.createTransport(), createMemoryStore(), audio);
    const join = await within(first.container).findByRole('button', { name: 'Join a game' });
    await userEvent.click(join);
    first.unmount();

    const second = renderDevice('/', network.createTransport(), createMemoryStore(), audio);
    const again = await within(second.container).findByRole('button', { name: 'Join a game' });
    await userEvent.click(again);

    expect(audio.unlockCalls).toBe(2);
  });

  describe('a player that comes back to the room', () => {
    const alice = player('a', 'Alice');
    const bob = player('b', 'Bob');
    const players = [alice, bob];

    function renderPlayer(status: 'connected' | 'connecting', room: ReturnType<typeof idleRoom>) {
      const audio = createRecordingAudio();
      const sound = createAppSound({ audio, storage: createMemoryStore(), foreground: null });
      sound.engine.unlock();
      const store = createFakePlayerStore({ status, playerId: alice.id, room });
      render(<PlayerScreen store={store} sound={sound} />);
      const set = (next: Partial<PlayerState>) => {
        act(() => {
          store.setState(next);
        });
      };
      const heard = (): readonly SoundCue[] => audio.played.map((entry) => entry.cue);
      return { set, heard };
    }

    it('plays no cue on the first snapshot back after a reconnect', () => {
      const { set, heard } = renderPlayer('connected', idleRoom(players));
      set({ room: armedRoom(players) });
      expect(heard()).toEqual(['buzzerOpen']);

      set({ status: 'reconnecting', reason: 'reconnecting', graceEndsAt: null });
      set({ status: 'connected', reason: null, room: overRoom(players) });

      expect(heard()).toEqual(['buzzerOpen']);
    });

    it('plays no cue on the first snapshot after a join that lands mid-question', () => {
      const { set, heard } = renderPlayer('connecting', armedRoom(players));

      set({ status: 'connected', room: lockedRoom(players, bob.id) });

      expect(heard()).toEqual([]);
    });
  });
});
