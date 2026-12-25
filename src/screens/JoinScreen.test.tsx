import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { JoinScreen } from './JoinScreen';
import { createFakePlayerStore } from './fakeStores';

const CODE_ERROR = 'Enter the 4 character code shown on the host screen';

function renderJoin(state: Parameters<typeof createFakePlayerStore>[0] = {}, initialCode?: string) {
  const store = createFakePlayerStore(state);
  const utils = render(<JoinScreen store={store} initialCode={initialCode} />);
  return { store, ...utils };
}

function codeInput() {
  return screen.getByLabelText('Room code');
}

function nameInput() {
  return screen.getByLabelText('Your name');
}

function joinButton() {
  return screen.getByRole('button', { name: 'Join room' });
}

describe('JoinScreen', () => {
  it('labels the inputs and applies the entry attributes', () => {
    renderJoin();

    expect(codeInput()).toHaveAttribute('maxLength', '4');
    expect(codeInput()).toHaveAttribute('autocapitalize', 'characters');
    expect(codeInput()).toHaveAttribute('autocomplete', 'off');
    expect(codeInput()).toHaveAttribute('spellcheck', 'false');
    expect(nameInput()).toHaveAttribute('maxLength', '20');
  });

  it('prefills the room code when one is given', () => {
    renderJoin({}, 'WXYZ');

    expect(codeInput()).toHaveValue('WXYZ');
  });

  it('joins with a normalised code and the typed name', async () => {
    const user = userEvent.setup();
    const { store } = renderJoin();

    await user.type(codeInput(), 'abcd');
    await user.type(nameInput(), 'Alice');
    await user.click(joinButton());

    expect(store.getState().join).toHaveBeenCalledWith('ABCD', 'Alice');
  });

  it('rejects an invalid code without joining', async () => {
    const user = userEvent.setup();
    const { store } = renderJoin();

    await user.type(codeInput(), 'AB0C');
    await user.type(nameInput(), 'Alice');
    await user.click(joinButton());

    expect(screen.getByRole('alert')).toHaveTextContent(CODE_ERROR);
    expect(store.getState().join).not.toHaveBeenCalled();
  });

  it('rejects a short code without joining', async () => {
    const user = userEvent.setup();
    const { store } = renderJoin();

    await user.type(codeInput(), 'AB');
    await user.click(joinButton());

    expect(screen.getByRole('alert')).toHaveTextContent(CODE_ERROR);
    expect(store.getState().join).not.toHaveBeenCalled();
  });

  it('shows the joining state while connecting', () => {
    renderJoin({ status: 'connecting' });

    const button = screen.getByRole('button', { name: 'Joining…' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');
  });

  it('has an empty status region before joining starts, so the change is announced', () => {
    const { store } = renderJoin();

    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    act(() => {
      store.setState({ status: 'connecting' });
    });

    expect(screen.getByRole('status')).toHaveTextContent('Joining…');
  });

  it.each([
    [
      'failed',
      { status: 'failed', error: 'roomNotFound' },
      'No room with that code. Check the code and try again.',
    ],
    [
      'failed',
      { status: 'failed', error: 'brokerUnreachable' },
      "Can't reach the connection service. Check your internet and try again.",
    ],
    [
      'failed',
      { status: 'failed', error: 'connectionFailed' },
      "Couldn't connect to the host. Try again, or switch to the same Wi-Fi as the host.",
    ],
    [
      'failed',
      { status: 'failed', error: 'codeTaken' },
      "Couldn't connect to the host. Try again, or switch to the same Wi-Fi as the host.",
    ],
    [
      'idle',
      { status: 'idle', joinError: 'invalidName' },
      'Enter a name between 1 and 20 characters',
    ],
    ['idle', { status: 'idle', joinError: 'nameTaken' }, 'That name is taken in this room'],
    ['idle', { status: 'idle', joinError: 'roomFull' }, 'This room is full'],
  ] as const)('shows the %s error text for %j', (_label, state, message) => {
    renderJoin(state);

    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('alert')).toHaveClass('notice', 'notice--error');
  });

  it('keeps typed values after a failed attempt', async () => {
    const user = userEvent.setup();
    const { store } = renderJoin();

    await user.type(codeInput(), 'ABCD');
    await user.type(nameInput(), 'Alice');
    await user.click(joinButton());
    act(() => store.setState({ status: 'failed', error: 'connectionFailed' }));

    expect(codeInput()).toHaveValue('ABCD');
    expect(nameInput()).toHaveValue('Alice');
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't connect to the host. Try again, or switch to the same Wi-Fi as the host.",
    );
  });

  it('shows no alert before any attempt', () => {
    renderJoin();

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('has a visible level 1 heading and a page title', () => {
    renderJoin();

    const heading = screen.getByRole('heading', { level: 1, name: 'Join a game' });
    expect(heading).not.toHaveClass('visually-hidden');
    expect(document.title).toBe('Join a game · Buzzerk');
  });

  it('turns autocorrect off for the room code', () => {
    renderJoin();

    expect(codeInput()).toHaveAttribute('autocorrect', 'off');
  });

  it('ignores a submit while connecting', async () => {
    const user = userEvent.setup();
    const { store } = renderJoin({ status: 'connecting' });

    await user.type(codeInput(), 'ABCD');
    await user.type(nameInput(), 'Alice{Enter}');
    await user.click(screen.getByRole('button', { name: 'Joining…' }));

    expect(store.getState().join).not.toHaveBeenCalled();
  });

  it.each(['', '   '])('rejects the name %j without connecting', async (name) => {
    const user = userEvent.setup();
    const { store } = renderJoin({}, 'ABCD');

    if (name !== '') await user.type(nameInput(), name);
    await user.click(joinButton());

    expect(screen.getByRole('alert')).toHaveTextContent('Enter a name between 1 and 20 characters');
    expect(store.getState().join).not.toHaveBeenCalled();
  });

  it('clears the code format error once the code is corrected', async () => {
    const user = userEvent.setup();
    renderJoin();

    await user.type(codeInput(), 'AB');
    await user.type(nameInput(), 'Alice');
    await user.click(joinButton());
    await user.type(codeInput(), 'CD');
    await user.click(joinButton());

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    ['roomNotFound', { status: 'failed', error: 'roomNotFound' }, 'code'],
    ['nameTaken', { status: 'idle', joinError: 'nameTaken' }, 'name'],
    ['invalidName', { status: 'idle', joinError: 'invalidName' }, 'name'],
    ['roomFull', { status: 'idle', joinError: 'roomFull' }, 'none'],
    ['brokerUnreachable', { status: 'failed', error: 'brokerUnreachable' }, 'none'],
  ] as const)('links the %s error to its field', (_label, state, field) => {
    renderJoin(state);

    const errorId = screen.getByRole('alert').id;
    for (const [key, input] of [
      ['code', codeInput()],
      ['name', nameInput()],
    ] as const) {
      if (key === field) {
        expect(input).toHaveAttribute('aria-invalid', 'true');
        expect(input).toHaveAttribute('aria-describedby', errorId);
      } else {
        expect(input).not.toHaveAttribute('aria-invalid');
        expect(input).not.toHaveAttribute('aria-describedby');
      }
    }
  });

  describe('saved seats', () => {
    const offer = { code: 'WXYZ', playerId: 'p1', name: 'Ann', savedAt: 1 } as const;

    function renderOffers(initialCode?: string) {
      const store = createFakePlayerStore();
      const offersFor = vi.fn((code: string) => (code === 'WXYZ' ? [offer] : []));
      store.setState({ offersFor: offersFor as never });
      render(<JoinScreen store={store} initialCode={initialCode} />);
      return { store, offersFor };
    }

    it('offers a saved seat for the room code beside the form, without claiming it', () => {
      const { store } = renderOffers('WXYZ');

      expect(screen.getByRole('button', { name: 'Rejoin as Ann?' })).toBeVisible();
      expect(joinButton()).toBeVisible();
      expect(store.getState().claimSeat).not.toHaveBeenCalled();
    });

    it('claims the seat only when the button is pressed', async () => {
      const user = userEvent.setup();
      const { store } = renderOffers('WXYZ');

      await user.click(screen.getByRole('button', { name: 'Rejoin as Ann?' }));

      expect(store.getState().claimSeat).toHaveBeenCalledExactlyOnceWith('WXYZ', 'p1');
    });

    it('offers nothing for another code and follows what is typed', async () => {
      const user = userEvent.setup();
      renderOffers('ABCD');
      expect(screen.queryByRole('button', { name: /Rejoin as/ })).not.toBeInTheDocument();

      await user.clear(codeInput());
      await user.type(codeInput(), 'wxyz');

      expect(screen.getByRole('button', { name: 'Rejoin as Ann?' })).toBeVisible();
    });

    it('hides the offers while a join is under way', () => {
      const store = createFakePlayerStore({ status: 'connecting' });
      store.setState({ offersFor: (() => [offer]) as never });
      render(<JoinScreen store={store} initialCode="WXYZ" />);

      expect(screen.queryByRole('button', { name: /Rejoin as/ })).not.toBeInTheDocument();
    });
  });
});
