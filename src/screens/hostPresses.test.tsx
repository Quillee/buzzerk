import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayerId, RoomState } from '../domain/types';
import {
  armedRoom,
  createFakeHostStore,
  idleRoom,
  lockedRoom,
  overRoom,
  player,
} from './fakeStores';
import { CONFIRM_EXPIRES_MS } from './GuardedButton';
import { HostScreen } from './HostScreen';
import { DOUBLE_CLICK_SETTLE_MS, PRESS_SETTLE_MS } from './usePressGuard';
import { createFakeSound } from '../app/fakeSound';

const LONG_AFTER_ANY_GUARD_MS = 1_000;
const everyone = [player('a', 'Ada', 2), player('b', 'Ben', 1)];
const between = { ...idleRoom(everyone), started: true, opening: 1 };

function renderHost(room: RoomState) {
  const store = createFakeHostStore({ status: 'open', room });
  render(
    <HostScreen
      sound={createFakeSound()}
      store={store}
      joinUrl="https://example.test/join"
      onRestart={vi.fn()}
    />,
  );
  const show = (next: RoomState) => {
    act(() => store.setState({ room: next }));
  };
  return { actions: store.getState(), show };
}

const button = (name: string) => screen.getByRole('button', { name });
const wait = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};
const release = (element: HTMLElement) => fireEvent.click(element, { detail: 1 });
const announcements = () =>
  screen
    .getAllByRole('status')
    .map((region) => region.textContent)
    .filter((text) => text !== '');

function press(name: string) {
  const element = button(name);
  fireEvent.pointerDown(element);
  release(element);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a key and a pointer together', () => {
  it.each(['Shift', ' ', 'Enter'])('a %j key does not renew a press held on Correct', (key) => {
    const { actions, show } = renderHost(armedRoom(everyone));
    show(lockedRoom(everyone, 'a'));
    fireEvent.pointerDown(button('Correct'));
    wait(LONG_AFTER_ANY_GUARD_MS);

    fireEvent.keyDown(document.body, { key });
    release(button('Correct'));

    expect(actions.judge).not.toHaveBeenCalled();
  });

  it('a key does not renew a touch that began before the lock', () => {
    const { actions, show } = renderHost(armedRoom(everyone));
    fireEvent.pointerDown(button('End question'));
    show(lockedRoom(everyone, 'a'));
    wait(LONG_AFTER_ANY_GUARD_MS);

    fireEvent.keyDown(document.body, { key: 'Shift' });
    release(button('End question'));

    expect(actions.endQuestion).not.toHaveBeenCalled();
  });

  it('a key click does not make the host forget a pointer that is still down', () => {
    const { actions, show } = renderHost(armedRoom(everyone));
    show(lockedRoom(everyone, 'a'));
    fireEvent.pointerDown(button('Correct'));
    wait(LONG_AFTER_ANY_GUARD_MS);

    fireEvent.keyDown(document.body, { key: ' ' });
    fireEvent.click(document.body);
    release(button('Correct'));

    expect(actions.judge).not.toHaveBeenCalled();
  });

  it('a pointer does not renew a key held on Correct', () => {
    const { actions, show } = renderHost(armedRoom(everyone));
    show(lockedRoom(everyone, 'a'));
    fireEvent.keyDown(button('Correct'), { key: ' ' });
    wait(LONG_AFTER_ANY_GUARD_MS);

    fireEvent.pointerDown(document.body);
    fireEvent.click(button('Correct'));

    expect(actions.judge).not.toHaveBeenCalled();
  });
});

describe('confirmations', () => {
  it('lasts four seconds', () => {
    renderHost(between);
    press('End game');

    wait(3_999);
    expect(button('Press again to end game')).toBeVisible();
    wait(1);
    expect(button('End game')).toBeVisible();
  });

  it.each([
    ['End game', 'Press again to end game', 'Close room', 'Press again to close room'],
    ['Close room', 'Press again to close room', 'End game', 'Press again to end game'],
  ])('asking for %s gives way to another question', (first, firstAsks, second, secondAsks) => {
    const { actions } = renderHost(between);
    press(first);
    expect(button(firstAsks)).toBeVisible();
    wait(LONG_AFTER_ANY_GUARD_MS);

    press(second);

    expect(button(first)).toBeVisible();
    expect(button(secondAsks)).toBeVisible();
    expect(announcements()).toEqual([secondAsks]);
    // The first question's own time runs out without touching the second.
    wait(3_500);
    expect(button(secondAsks)).toBeVisible();
    expect(actions.endGame).not.toHaveBeenCalled();
    expect(actions.closeRoom).not.toHaveBeenCalled();
  });

  it('announces that a question expired, until the next one', () => {
    renderHost(between);
    expect(announcements()).toEqual([]);
    press('End game');
    expect(announcements()).toEqual(['Press again to end game']);

    wait(4_000);
    expect(announcements()).toEqual(['End game cancelled']);

    press('Close room');
    expect(announcements()).toEqual(['Press again to close room']);
  });
});

describe('confirmations of two questions', () => {
  it.each([
    ['End game', 'Close room', 'Press again to close room', 'closeRoom'],
    ['Close room', 'End game', 'Press again to end game', 'endGame'],
  ] as const)('%s, then %s, waits the whole 600 ms again', (first, second, question, action) => {
    const { actions } = renderHost(between);
    press(first);
    wait(DOUBLE_CLICK_SETTLE_MS - 100);
    press(second);

    wait(DOUBLE_CLICK_SETTLE_MS - 1);
    press(question);
    expect(actions[action]).not.toHaveBeenCalled();

    wait(1);
    press(question);
    expect(actions[action]).toHaveBeenCalledTimes(1);
  });

  it('asks twice again after a question expired', () => {
    const { actions } = renderHost(between);
    press('End game');
    wait(CONFIRM_EXPIRES_MS);

    press('End game');
    wait(DOUBLE_CLICK_SETTLE_MS - 1);
    press('Press again to end game');
    expect(actions.endGame).not.toHaveBeenCalled();

    wait(1);
    press('Press again to end game');
    expect(actions.endGame).toHaveBeenCalledTimes(1);
  });
});

describe('a slow double click on the main button', () => {
  const reopened: RoomState = {
    ...armedRoom(everyone),
    opening: 2,
    lastJudgment: { playerId: 'a' as PlayerId, verdict: 'incorrect', points: 0 },
  };

  it.each([
    ['Arm buzzer', between, armedRoom(everyone), 'End question', 'endQuestion'],
    ['Arm buzzer', between, lockedRoom(everyone, 'a'), 'End question', 'endQuestion'],
    ['End question', armedRoom(everyone), between, 'Arm buzzer', 'arm'],
    [
      'End question',
      reopened,
      { ...between, lastJudgment: reopened.lastJudgment },
      'Arm buzzer',
      'arm',
    ],
    ['End question', lockedRoom(everyone, 'a'), between, 'Arm buzzer', 'arm'],
    ['Play again', overRoom(everyone), idleRoom(everyone), 'Arm buzzer', 'arm'],
  ] as const)('on %s does not press what follows (%#)', (first, room, next, second, action) => {
    const { actions, show } = renderHost(room);
    press(first);
    show(next);

    wait(DOUBLE_CLICK_SETTLE_MS - 1);
    press(second);
    expect(actions[action]).not.toHaveBeenCalled();

    wait(1);
    press(second);
    expect(actions[action]).toHaveBeenCalledTimes(1);
  });

  it('is guarded against in every armed phase', () => {
    const { actions, show } = renderHost(lockedRoom(everyone, 'a'));
    press('Incorrect');
    show(reopened);

    wait(DOUBLE_CLICK_SETTLE_MS - 1);
    press('End question');
    expect(actions.endQuestion).not.toHaveBeenCalled();
  });

  it.each([
    ['Correct', lockedRoom(everyone, 'a'), between, 'Arm buzzer', 'arm'],
    ['Arm buzzer', between, lockedRoom(everyone, 'a'), 'Correct', 'judge'],
    ['Incorrect', lockedRoom(everyone, 'a'), reopened, 'Undo', 'undoJudgment'],
    ['End game', between, overRoom(everyone), 'Play again', 'startNewGame'],
    ['End game', between, overRoom(everyone), 'Close room', 'closeRoom'],
  ] as const)('does not slow a host who goes from %s elsewhere (%#)', (...step) => {
    const [first, room, next, second, action] = step;
    const { actions, show } = renderHost(room);
    press(first);
    show(next);

    wait(PRESS_SETTLE_MS);
    press(second);

    expect(actions[action]).toHaveBeenCalledTimes(1);
  });
});

describe('host text', () => {
  it('says that nobody is left during a game', () => {
    const { show } = renderHost(armedRoom(everyone));
    expect(screen.queryByText('No players')).not.toBeInTheDocument();

    show({ ...between, players: [] });

    expect(screen.getByText('No players')).toBeVisible();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('claims no winner, rather than no points, when the scorer has left', () => {
    renderHost(overRoom([player('b', 'Ben')]));
    expect(screen.getByText('No winner this time')).toBeVisible();
  });

  it('keeps the full name in the headings', () => {
    const name = '山田太郎さんのチームです山田太郎さんのチ';
    const players = [player('x', name)];
    const { show } = renderHost(lockedRoom(players, 'x'));
    const status = within(screen.getByRole('region', { name: 'Game status' }));
    expect(status.getByRole('heading', { name })).toBeVisible();

    show({
      ...between,
      players,
      lastJudgment: { playerId: 'x' as PlayerId, verdict: 'correct', points: 1 },
    });
    expect(status.getByRole('heading')).toHaveTextContent(`${name} answered correctly`);
  });
});
