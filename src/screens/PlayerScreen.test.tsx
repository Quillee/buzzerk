import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PlayerScreen } from './PlayerScreen';
import { ScreenFocusProvider } from './ScreenHeading';
import { createFakePlayerStore, idleRoom, player } from './fakeStores';

describe('PlayerScreen', () => {
  it('shows the join form while idle', () => {
    const store = createFakePlayerStore();
    render(<PlayerScreen store={store} />);

    expect(screen.getByLabelText('Room code')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Join room' })).toBeInTheDocument();
  });

  it('prefills the room code from initialCode', () => {
    const store = createFakePlayerStore();
    render(<PlayerScreen store={store} initialCode="WXYZ" />);

    expect(screen.getByLabelText('Room code')).toHaveValue('WXYZ');
  });

  it('shows the buzzer when connected', () => {
    const alice = player('a', 'Alice');
    const store = createFakePlayerStore({
      status: 'connected',
      playerId: alice.id,
      room: idleRoom([alice]),
    });
    render(<PlayerScreen store={store} />);

    expect(screen.getByRole('button', { name: 'Buzz' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Room code')).not.toBeInTheDocument();
  });

  it('shows host disconnected and closes the store on leave', async () => {
    const user = userEvent.setup();
    const store = createFakePlayerStore({ status: 'hostGone' });
    render(<PlayerScreen store={store} />);

    expect(screen.getByRole('heading', { name: 'Host disconnected' })).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 650));
    await user.click(screen.getByRole('button', { name: 'Join another room' }));

    expect(store.getState().close).toHaveBeenCalledTimes(1);
  });

  it('keeps the same join form mounted through idle, connecting and failed', async () => {
    const user = userEvent.setup();
    const store = createFakePlayerStore();
    render(<PlayerScreen store={store} />);

    const input = screen.getByLabelText('Room code');
    await user.type(input, 'ABCD');
    act(() => store.setState({ status: 'connecting' }));
    expect(screen.getByLabelText('Room code')).toBe(input);
    act(() => store.setState({ status: 'failed', error: 'roomNotFound' }));

    expect(screen.getByLabelText('Room code')).toBe(input);
    expect(input).toHaveValue('ABCD');
    expect(screen.getByRole('alert')).toHaveTextContent('No room with that code');
  });

  function renderFocused(store: ReturnType<typeof createFakePlayerStore>) {
    return render(
      <StrictMode>
        <ScreenFocusProvider>
          <PlayerScreen store={store} />
        </ScreenFocusProvider>
      </StrictMode>,
    );
  }

  function heading() {
    return screen.getByRole('heading', { level: 1 });
  }

  it('does not take focus on the first screen', () => {
    renderFocused(createFakePlayerStore());

    expect(document.body).toHaveFocus();
  });

  it('focuses the heading of each later screen without scrolling', () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    const store = createFakePlayerStore();
    renderFocused(store);
    const alice = player('a', 'Alice');

    act(() => store.setState({ status: 'connected', playerId: alice.id, room: idleRoom() }));
    expect(heading()).toHaveTextContent('Buzzer');
    expect(heading()).toHaveFocus();
    expect(heading()).toHaveAttribute('tabindex', '-1');
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });

    act(() => store.setState({ status: 'hostGone' }));
    expect(heading()).toHaveFocus();
    expect(document.title).toBe('Host disconnected · Buzzerk');

    act(() => store.setState({ status: 'idle' }));
    expect(heading()).toHaveTextContent('Join a game');
    expect(heading()).toHaveFocus();
    focus.mockRestore();
  });

  it('does not take focus from a field the user is typing in', () => {
    const store = createFakePlayerStore();
    renderFocused(store);
    const other = document.body.appendChild(document.createElement('input'));
    other.focus();

    act(() => store.setState({ status: 'hostGone' }));

    expect(other).toHaveFocus();
    other.remove();
  });

  it('shows the reconnecting screen with the reason', () => {
    const store = createFakePlayerStore({ status: 'reconnecting', reason: 'hostAway' });
    render(<PlayerScreen store={store} />);

    expect(screen.getByRole('heading', { name: 'Host is away' })).toBeInTheDocument();
  });

  it('shows the seat lost screen with the reason', () => {
    const store = createFakePlayerStore({ status: 'seatLost', reason: 'replaced' });
    render(<PlayerScreen store={store} />);

    expect(screen.getByRole('heading', { name: 'Playing in another tab' })).toBeInTheDocument();
    expect(screen.queryByText('Host disconnected')).not.toBeInTheDocument();
  });
});
