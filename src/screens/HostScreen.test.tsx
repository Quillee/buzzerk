import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostScreen } from './HostScreen';
import {
  armedRoom,
  awayPlayer,
  createFakeHostStore,
  idleRoom,
  lockedRoom,
  overRoom,
  player,
} from './fakeStores';
import { DOUBLE_CLICK_SETTLE_MS } from './usePressGuard';
import { createFakeSound } from '../app/fakeSound';

const JOIN_URL = 'https://example.test/buzzerk/join/ABCD';
const alice = player('a', 'Alice');
const bob = player('b', 'Bob');

function renderHost(state: Parameters<typeof createFakeHostStore>[0], onRestart = vi.fn()) {
  const store = createFakeHostStore(state);
  const utils = render(
    <HostScreen sound={createFakeSound()} store={store} joinUrl={JOIN_URL} onRestart={onRestart} />,
  );
  return { store, onRestart, ...utils };
}

describe('HostScreen', () => {
  it('shows the opening message while the room opens', () => {
    renderHost({ status: 'opening' });

    expect(screen.getByText('Opening room…')).toBeInTheDocument();
  });

  it('announces that the room is opening', () => {
    renderHost({ status: 'opening' });

    expect(screen.getByRole('status')).toHaveTextContent('Opening room…');
  });

  it.each([
    ['brokerUnreachable', "Can't reach the connection service. Check your internet and try again."],
    ['codeTaken', 'That room code is in use.'],
    ['roomNotFound', "Couldn't open a room."],
    ['connectionFailed', "Couldn't open a room."],
  ] as const)('shows the failure for %s', (error, message) => {
    renderHost({ status: 'failed', error });

    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('alert')).toHaveClass('notice', 'notice--error');
  });

  it('shows a generic failure when there is no error', () => {
    renderHost({ status: 'failed', error: null });

    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't open a room.");
  });

  it('restarts from the failed state', async () => {
    const user = userEvent.setup();
    const { onRestart } = renderHost({ status: 'failed', error: 'codeTaken' });

    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(onRestart).toHaveBeenCalledTimes(1);
  });

  it('shows the closed message and restarts a new room', async () => {
    const user = userEvent.setup();
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    const { onRestart } = renderHost({ status: 'closed' });
    now.mockReturnValue(DOUBLE_CLICK_SETTLE_MS);

    expect(screen.getByRole('heading', { name: 'Room closed' })).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open a new room' }));

    expect(onRestart).toHaveBeenCalledTimes(1);
  });

  it('keeps the final standings and the winners when the room closes after a game', () => {
    const { store } = renderHost({
      status: 'open',
      room: overRoom([player('a', 'Alice', 1), player('b', 'Bob', 2)]),
    });

    act(() => store.setState({ status: 'closed' }));

    expect(screen.getByRole('heading', { level: 1, name: 'Room closed' })).toBeVisible();
    expect(screen.getByText('Bob wins')).toBeVisible();
    const rows = within(screen.getByRole('list', { name: 'Final standings' })).getAllByRole(
      'listitem',
    );
    expect(rows.map((row) => row.textContent)).toEqual(['1Bob2 points', '2Alice1 point']);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Open a new room',
    ]);
  });

  it.each([
    ['the lobby', idleRoom([alice, bob])],
    ['a question', armedRoom([alice, bob])],
  ])('shows no standings when the room closes during %s', (_, room) => {
    renderHost({ status: 'closed', room });

    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.queryByText(/win/)).not.toBeInTheDocument();
  });

  it.each([
    ['after a game', overRoom([alice])],
    ['before the end of a game', idleRoom([alice])],
  ])('does not open a new room on a slow double click on Close room %s', (_, room) => {
    vi.useFakeTimers();
    const { store, onRestart } = renderHost({ status: 'open', room });
    act(() => store.setState({ status: 'closed' }));
    const open = screen.getByRole('button', { name: 'Open a new room' });

    act(() => vi.advanceTimersByTime(DOUBLE_CLICK_SETTLE_MS - 1));
    fireEvent.click(open);
    expect(onRestart).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    fireEvent.click(open);
    expect(onRestart).toHaveBeenCalledTimes(1);
  });

  it('spells the room code for assistive tech', () => {
    renderHost({ status: 'open', room: idleRoom() });

    expect(screen.getByRole('img', { name: 'Room code A B C D' })).toHaveTextContent('ABCD');
    expect(screen.getByRole('img', { name: 'Room code A B C D' })).toHaveClass('room-code');
  });

  it('shows the join address and player count', () => {
    renderHost({ status: 'open', room: idleRoom([alice, bob]) });

    expect(screen.getByText(`Join at ${JOIN_URL}`)).toBeInTheDocument();
    expect(screen.getByText('2 of 12 players')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Players' })).toHaveTextContent('Alice');
  });

  it('reads the controls before the players', () => {
    renderHost({ status: 'open', room: idleRoom([alice, bob]) });

    const code = screen.getByRole('img', { name: 'Room code A B C D' });
    const join = screen.getByText(`Join at ${JOIN_URL}`);
    const button = screen.getByRole('button', { name: 'Arm buzzer' });
    const count = screen.getByText('2 of 12 players');
    const list = screen.getByRole('list', { name: 'Players' });
    const inOrder = [code, join, button, count, list];
    for (let index = 1; index < inOrder.length; index += 1) {
      const earlier = inOrder[index - 1];
      const later = inOrder[index];
      if (earlier === undefined || later === undefined) throw new Error('Missing element');
      expect(
        earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it('disables Arm buzzer with no players', () => {
    renderHost({ status: 'open', room: idleRoom() });

    expect(screen.getByText('No players yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Arm buzzer' })).toBeDisabled();
  });

  it('arms the buzzer when players are present', async () => {
    const user = userEvent.setup();
    const { store } = renderHost({ status: 'open', room: idleRoom([alice]) });

    await user.click(screen.getByRole('button', { name: 'Arm buzzer' }));

    expect(store.getState().arm).toHaveBeenCalledTimes(1);
  });

  it('shows the open buzzer and ends the question', async () => {
    const user = userEvent.setup();
    const { store } = renderHost({ status: 'open', room: armedRoom([alice, bob]) });

    expect(screen.getByText('Buzzer is open')).toHaveClass('armed-indicator');
    expect(screen.queryByRole('button', { name: 'Arm buzzer' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'End question' }));

    expect(store.getState().endQuestion).toHaveBeenCalledTimes(1);
  });

  it('shows the winner and ends the question', async () => {
    const user = userEvent.setup();
    const { store } = renderHost({ status: 'open', room: lockedRoom([alice, bob], 'b') });

    expect(screen.getByRole('heading', { name: 'Bob' })).toHaveClass(
      'display',
      'display--hero',
      'tilt',
    );
    expect(screen.getByText('buzzed first')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'End question' }));

    expect(store.getState().endQuestion).toHaveBeenCalledTimes(1);
  });

  it('announces the open buzzer and the winner politely', () => {
    const { container, unmount } = renderHost({ status: 'open', room: armedRoom([alice]) });
    const armedRegion = container.querySelector('[aria-live="polite"]');
    expect(armedRegion).not.toBeNull();
    expect(within(armedRegion as HTMLElement).getByText('Buzzer is open')).toBeInTheDocument();
    unmount();

    const locked = renderHost({ status: 'open', room: lockedRoom([alice, bob], 'a') });
    const lockedRegion = locked.container.querySelector('[aria-live="polite"]');
    expect(lockedRegion).toHaveTextContent('Alice buzzed first');
  });

  it('updates from armed to locked when the room changes', () => {
    const { store } = renderHost({ status: 'open', room: armedRoom([alice]) });

    act(() => store.setState({ room: lockedRoom([alice], 'a') }));

    expect(screen.getByRole('heading', { name: 'Alice' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End question' })).toBeInTheDocument();
  });

  it('says that the game is over and offers no question or judgment button', () => {
    renderHost({ status: 'open', room: overRoom([alice]) });

    expect(screen.getByText('Game over')).toBeInTheDocument();
    for (const name of ['Arm buzzer', 'End question', 'Correct', 'Incorrect', 'Undo']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('shows a hostile player name as text', () => {
    const hostile = player('x', '<img src=x>');
    const { container } = renderHost({ status: 'open', room: lockedRoom([hostile], 'x') });

    expect(screen.getByRole('heading', { name: '<img src=x>' })).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    [{ status: 'opening' }, 'Host a game'],
    [{ status: 'failed', error: 'codeTaken' }, 'Host a game'],
    [{ status: 'open', room: lockedRoom([alice], 'a') }, 'Room ABCD'],
    [{ status: 'closed' }, 'Room closed'],
  ] as const)('has one level 1 heading and a title for %j', (state, name) => {
    renderHost(state);

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(name);
    expect(document.title).toBe(`${name} · Buzzerk`);
  });

  it('keeps the player list a list and announces the live region as a whole', () => {
    const { container } = renderHost({ status: 'open', room: idleRoom([alice]) });

    expect(screen.getByRole('list', { name: 'Players' })).toHaveAttribute('role', 'list');
    expect(container.querySelector('[aria-live="polite"]')).toHaveAttribute('aria-atomic', 'true');
  });

  it('ignores End question for 600 ms after the buzzer opens', () => {
    vi.useFakeTimers();
    const { store } = renderHost({ status: 'open', room: idleRoom([alice]) });

    act(() => store.setState({ room: armedRoom([alice]) }));
    const button = screen.getByRole('button', { name: 'End question' });
    act(() => vi.advanceTimersByTime(599));
    fireEvent.click(button);

    expect(store.getState().endQuestion).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    fireEvent.click(button);

    expect(store.getState().endQuestion).toHaveBeenCalledTimes(1);
  });

  it('warns that the room cannot be saved on this device', () => {
    renderHost({ status: 'open', room: idleRoom([alice]), persistence: 'failing' });

    expect(
      screen.getByText("This room can't be saved on this device. Don't refresh this page."),
    ).toHaveAttribute('role', 'status');
  });

  it('shows no save warning while the room is saved', () => {
    renderHost({ status: 'open', room: idleRoom([alice]), persistence: 'saved' });

    expect(screen.queryByText(/can't be saved on this device/)).not.toBeInTheDocument();
  });

  it('removes an away player from the lobby list', async () => {
    const user = userEvent.setup();
    const { store } = renderHost({
      status: 'open',
      room: idleRoom([alice, awayPlayer('b', 'Bob')]),
    });

    await user.click(screen.getByRole('button', { name: 'Remove Bob' }));
    expect(store.getState().removePlayer).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Yes, remove Bob' }));

    expect(store.getState().removePlayer).toHaveBeenCalledWith('b');
  });
});
