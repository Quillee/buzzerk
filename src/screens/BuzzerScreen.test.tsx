import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Judgment, RoomSettings, RoomState } from '../domain/types';
import { BuzzerScreen } from './BuzzerScreen';
import {
  armedRoom,
  awayPlayer,
  createFakePlayerStore,
  idleRoom,
  lockedRoom,
  player,
} from './fakeStores';
import { createFakeSound } from '../app/fakeSound';

const alice = player('a', 'Alice');
const bob = player('b', 'Bob');

function renderBuzzer(state: Parameters<typeof createFakePlayerStore>[0]) {
  const store = createFakePlayerStore(state);
  const utils = render(<BuzzerScreen mute={createFakeSound().mute} store={store} />);
  return { store, ...utils };
}

function expectUnavailable() {
  expect(buzzerButton()).toHaveAttribute('aria-disabled', 'true');
  expect(buzzerButton()).not.toHaveAttribute('disabled');
}

function expectAvailable() {
  expect(buzzerButton()).toHaveAttribute('aria-disabled', 'false');
}

function buzzerButton() {
  return screen.getByRole('button', { name: 'Buzz' });
}

describe('BuzzerScreen', () => {
  it('waits for the host with a disabled buzzer and the player list', () => {
    renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: idleRoom([alice, bob]),
    });

    expect(screen.getByText('Waiting for the host')).toBeInTheDocument();
    expectUnavailable();
    expect(buzzerButton()).toHaveClass('buzzer', 'buzzer--waiting');
    expect(screen.getByRole('list', { name: 'Players' })).toHaveTextContent('Alice (you)');
  });

  it('uses the buzzer layout that keeps the buzzer in one place', () => {
    renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: idleRoom([alice, bob]),
    });

    expect(screen.getByRole('main')).toHaveClass('screen', 'screen--buzzer');
  });

  it('shows the armed indicator and enables the buzzer when armed', () => {
    renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: armedRoom([alice, bob]),
    });

    expect(screen.getByText('Buzzer is open')).toBeInTheDocument();
    expectAvailable();
    expect(buzzerButton()).toHaveClass('buzzer--armed');
    expect(screen.queryByRole('list', { name: 'Players' })).not.toBeInTheDocument();
  });

  it('disables the buzzer after I have buzzed while the host checks', () => {
    renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: armedRoom([alice, bob], ['a']),
    });

    expect(screen.getByText('Buzzed! Checking who was first')).toBeInTheDocument();
    expectUnavailable();
    expect(buzzerButton()).toHaveClass('buzzer--pressed');
  });

  it('shows the win state with the hero heading', () => {
    renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: lockedRoom([alice, bob], 'a'),
    });

    const heading = screen.getByRole('heading', { level: 2, name: "You're up!" });
    expect(heading).toHaveClass('display', 'display--hero', 'won-title');
    expectUnavailable();
    expect(buzzerButton()).toHaveClass('buzzer--slam');
  });

  it('names the winner when someone else buzzed first', () => {
    renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: lockedRoom([alice, bob], 'b'),
    });

    expect(screen.getByText('Bob buzzed first')).toBeInTheDocument();
    expectUnavailable();
    expect(buzzerButton()).toHaveClass('buzzer--locked');
  });

  it('uses another player when the winner is not in the room', () => {
    renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: lockedRoom([alice], 'gone'),
    });

    expect(screen.getByText('Another player buzzed first')).toBeInTheDocument();
  });

  it('keeps the buzzer name as Buzz in every state', () => {
    const rooms = [
      idleRoom([alice]),
      armedRoom([alice]),
      lockedRoom([alice], 'a'),
      lockedRoom([alice, bob], 'b'),
    ];
    for (const room of rooms) {
      const { unmount } = renderBuzzer({ status: 'connected', playerId: alice.id, room });
      expect(buzzerButton()).toBeInTheDocument();
      unmount();
    }
  });

  it('puts the state text in an assertive live region', () => {
    const { container } = renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: armedRoom([alice]),
    });

    const region = container.querySelector('[aria-live="assertive"]');
    expect(region).not.toBeNull();
    expect(within(region as HTMLElement).getByText('Buzzer is open')).toBeInTheDocument();
  });

  it('calls buzz once for a pointer press', async () => {
    const user = userEvent.setup();
    const { store } = renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: armedRoom([alice]),
    });

    await user.click(buzzerButton());

    expect(store.getState().buzz).toHaveBeenCalledTimes(1);
  });

  it('calls buzz once for an Enter key press', async () => {
    const user = userEvent.setup();
    const { store } = renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: armedRoom([alice]),
    });

    buzzerButton().focus();
    await user.keyboard('{Enter}');

    expect(store.getState().buzz).toHaveBeenCalledTimes(1);
  });

  it('calls buzz once for a Space key press', async () => {
    const user = userEvent.setup();
    const { store } = renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: armedRoom([alice]),
    });

    buzzerButton().focus();
    await user.keyboard(' ');

    expect(store.getState().buzz).toHaveBeenCalledTimes(1);
  });

  it('ignores taps while the buzzer is not armed', async () => {
    const user = userEvent.setup();
    const { store } = renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: idleRoom([alice]),
    });

    await user.click(buzzerButton());
    await user.pointer({ keys: '[MouseLeft]', target: buzzerButton() });

    expect(store.getState().buzz).not.toHaveBeenCalled();
  });

  it('ignores taps after I have already buzzed', async () => {
    const user = userEvent.setup();
    const { store } = renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: armedRoom([alice], ['a']),
    });

    await user.click(buzzerButton());

    expect(store.getState().buzz).not.toHaveBeenCalled();
  });

  it('updates when the room is armed later', async () => {
    const { store } = renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: idleRoom([alice]),
    });

    act(() => store.setState({ room: armedRoom([alice]) }));

    expectAvailable();
  });

  it('shows a hostile player name as text', () => {
    const { container } = renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: lockedRoom([player('x', '<img src=x>')], 'x'),
    });

    expect(screen.getByText('<img src=x> buzzed first')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function renderArmed() {
    return renderBuzzer({ status: 'connected', playerId: alice.id, room: armedRoom([alice]) });
  }

  function renderIdle() {
    return renderBuzzer({ status: 'connected', playerId: alice.id, room: idleRoom([alice]) });
  }

  it('has one level 1 heading and titles the page with the room code', () => {
    renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: lockedRoom([alice], 'a'),
    });

    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent('Buzzer');
    expect(headings[0]).toHaveClass('visually-hidden');
    expect(document.title).toBe('Room ABCD · Buzzerk');
  });

  it('buzzes on pointer down, before the release', () => {
    const { store } = renderArmed();

    fireEvent.pointerDown(buzzerButton(), { button: 0 });

    expect(store.getState().buzz).toHaveBeenCalledTimes(1);
  });

  it('ignores a press with a secondary mouse button', () => {
    const { store } = renderArmed();

    fireEvent.pointerDown(buzzerButton(), { button: 2 });

    expect(store.getState().buzz).not.toHaveBeenCalled();
  });

  it.each([0, 1, 2])(
    'buzzes for an assistive technology click with detail %i and no pointer down',
    (detail) => {
      const { store } = renderArmed();

      fireEvent.click(buzzerButton(), { detail });

      expect(store.getState().buzz).toHaveBeenCalledTimes(1);
    },
  );

  it('buzzes once for a press followed by its click', () => {
    const { store } = renderArmed();

    fireEvent.pointerDown(buzzerButton(), { button: 0 });
    fireEvent.pointerUp(buzzerButton(), { button: 0 });
    fireEvent.click(buzzerButton(), { detail: 1 });

    expect(store.getState().buzz).toHaveBeenCalledTimes(1);
  });

  it('accepts an assistive click after a press that was released elsewhere', () => {
    vi.useFakeTimers();
    const { store } = renderArmed();

    fireEvent.pointerDown(buzzerButton(), { button: 0 });
    fireEvent.pointerUp(document.body, { button: 0 });
    act(() => vi.advanceTimersByTime(1000));
    fireEvent.click(buzzerButton(), { detail: 1 });

    expect(store.getState().buzz).toHaveBeenCalledTimes(2);
  });

  it('does not buzz for the click of a press that started before the round armed', () => {
    const { store } = renderIdle();

    fireEvent.pointerDown(buzzerButton(), { button: 0 });
    act(() => store.setState({ room: armedRoom([alice]) }));
    fireEvent.pointerUp(buzzerButton(), { button: 0 });
    fireEvent.click(buzzerButton(), { detail: 1 });

    expect(store.getState().buzz).not.toHaveBeenCalled();
  });

  it.each(['Enter', ' '])('ignores the auto-repeat of a held %j when the round arms', (key) => {
    const { store } = renderIdle();

    fireEvent.keyDown(buzzerButton(), { key });
    act(() => store.setState({ room: armedRoom([alice]) }));
    fireEvent.keyDown(buzzerButton(), { key, repeat: true });

    expect(store.getState().buzz).not.toHaveBeenCalled();
  });

  it('does not buzz when Space is pressed before the round arms and released after', async () => {
    const user = userEvent.setup();
    const { store } = renderIdle();

    buzzerButton().focus();
    await user.keyboard('[Space>]');
    act(() => store.setState({ room: armedRoom([alice]) }));
    await user.keyboard('[/Space]');

    expect(store.getState().buzz).not.toHaveBeenCalled();
  });

  it('keeps focus on the buzzer from one round to the next', () => {
    const { store } = renderArmed();
    buzzerButton().focus();

    act(() => store.setState({ room: lockedRoom([alice], 'a') }));

    expect(buzzerButton()).toHaveFocus();
  });

  it.each(['body', 'heading'])('focuses the buzzer when it arms and %s has focus', (holder) => {
    const { store } = renderIdle();
    if (holder === 'heading') screen.getByRole('heading', { level: 1 }).focus();
    const focus = vi.spyOn(buzzerButton(), 'focus');

    act(() => store.setState({ room: armedRoom([alice]) }));

    expect(buzzerButton()).toHaveFocus();
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('leaves focus alone when it arms and something else has focus', () => {
    const { store } = renderIdle();
    const other = document.body.appendChild(document.createElement('input'));
    other.focus();

    act(() => store.setState({ room: armedRoom([alice]) }));

    expect(other).toHaveFocus();
    other.remove();
  });
});

describe('BuzzerScreen between questions', () => {
  it('shows who is away in the standings but offers no remove control', () => {
    renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: { ...idleRoom([alice, awayPlayer('b', 'Bob')]), started: true, opening: 1 },
    });

    expect(within(screen.getByRole('list', { name: 'Standings' })).getByText('Away')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
  });
});

describe('BuzzerScreen points and rule text', () => {
  const withRule = (room: RoomState, rebuzzRule: RoomSettings['rebuzzRule']): RoomState =>
    ({ ...room, settings: { rebuzzRule } }) as RoomState;
  const judgedBy = (judgment: Judgment): RoomState =>
    ({ ...idleRoom([alice, bob]), started: true, opening: 1, lastJudgment: judgment }) as RoomState;

  it.each([
    [1, 'Alice answered correctly: +1 point'],
    [2, 'Alice answered correctly: +2 points'],
    [3, 'Alice answered correctly: +3 points'],
  ])('says a correct judgment gave %i point(s) in the between screen', (points, text) => {
    renderBuzzer({
      status: 'connected',
      playerId: bob.id,
      room: judgedBy({ playerId: alice.id, verdict: 'correct', points }),
    });

    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('gives no points text after a wrong answer', () => {
    const { container } = renderBuzzer({
      status: 'connected',
      playerId: bob.id,
      room: judgedBy({ playerId: alice.id, verdict: 'incorrect', points: 0 }),
    });

    expect(screen.getByText('Nobody got it')).toBeInTheDocument();
    expect(container.querySelector('.buzzer-status')).not.toHaveTextContent(/[+]\d|points?/);
  });

  it.each([
    ['lockOutAndReopen', 'Lock out and re-open: a wrong answer locks that player out.'],
    ['wrongEndsQuestion', 'Wrong answer ends the question: nobody else gets a turn.'],
  ] as const)('shows the %s rule while waiting, armed and between questions', (rule, text) => {
    const { store } = renderBuzzer({
      status: 'connected',
      playerId: alice.id,
      room: withRule(idleRoom([alice, bob]), rule),
    });
    expect(screen.getByText(text)).toBeInTheDocument();

    act(() => store.setState({ room: withRule(armedRoom([alice, bob]), rule) }));
    expect(screen.getByText(text)).toBeInTheDocument();

    act(() =>
      store.setState({
        room: withRule(judgedBy({ playerId: bob.id, verdict: 'incorrect', points: 0 }), rule),
      }),
    );
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});
