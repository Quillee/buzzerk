import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Barred, Judgment, PlayerId, RoomState } from '../domain/types';
import {
  armedRoom,
  createFakeHostStore,
  idleRoom,
  lockedRoom,
  awayPlayer,
  overRoom,
  player,
} from './fakeStores';
import { CONFIRM_EXPIRES_MS } from './GuardedButton';
import { HostScreen } from './HostScreen';
import { ScreenFocusProvider } from './ScreenHeading';
import { DOUBLE_CLICK_SETTLE_MS, PRESS_SETTLE_MS } from './usePressGuard';
import { createFakeSound } from '../app/fakeSound';

const ada = player('a', 'Ada', 2);
const ben = player('b', 'Ben', 1);
const cat = player('c', 'Cat');
const everyone = [ada, ben, cat];

const judged = (id: string, verdict: Judgment['verdict']): Judgment => ({
  playerId: id as PlayerId,
  verdict,
  points: verdict === 'correct' ? 1 : 0,
});
const barred = (id: string, reason: Barred['reason']): Barred => ({
  playerId: id as PlayerId,
  reason,
});
const withBase = (room: RoomState, base: Partial<RoomState>): RoomState =>
  ({ ...room, ...base }) as RoomState;
const between = (base: Partial<RoomState> = {}, players = everyone): RoomState =>
  withBase(idleRoom(players), { started: true, opening: 1, ...base });

const afterCorrect = between({ lastJudgment: judged('a', 'correct') });
const reopened = withBase(armedRoom(everyone), {
  opening: 2,
  barred: [barred('a', 'incorrect')],
  lastJudgment: judged('a', 'incorrect'),
});

function renderHost(room: RoomState) {
  const store = createFakeHostStore({ status: 'open', room });
  const utils = render(
    <ScreenFocusProvider>
      <HostScreen
        sound={createFakeSound()}
        store={store}
        joinUrl="https://example.test/join"
        onRestart={vi.fn()}
      />
    </ScreenFocusProvider>,
  );
  const show = (next: RoomState) => {
    act(() => store.setState({ room: next }));
  };
  return { store, actions: store.getState(), show, ...utils };
}

const button = (name: string) => screen.getByRole('button', { name });
const buttonNames = () =>
  screen
    .getAllByRole('button')
    .filter((element) => element.closest('.host-controls') !== null)
    .map((element) => element.textContent);
const status = () => screen.getByRole('region', { name: 'Game status' });
const wait = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};
const release = (element: HTMLElement) => fireEvent.click(element, { detail: 1 });

function press(element: HTMLElement, holdMs = 0) {
  fireEvent.pointerDown(element);
  wait(holdMs);
  release(element);
}

function liveRegion(container: HTMLElement): HTMLElement {
  const region = container.querySelector<HTMLElement>('[aria-live="polite"]');
  if (region === null) throw new Error('No live region');
  return region;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('host phases', () => {
  it.each([
    ['lobby', idleRoom(everyone), ['Arm buzzer', 'Close room']],
    ['first opening', armedRoom(everyone), ['End question']],
    ['re-opening', reopened, ['End question', 'Undo']],
    ['locked', lockedRoom(everyone, 'a'), ['Correct', 'Incorrect', 'End question']],
    ['after a judgment', afterCorrect, ['Arm buzzer', 'Undo', 'End game', 'Close room']],
    ['after no judgment', between(), ['Arm buzzer', 'End game', 'Close room']],
    ['over', overRoom(everyone), ['Play again', 'Close room']],
  ])('offers only the controls of the %s phase and keeps the room code', (_, room, names) => {
    renderHost(room);

    expect(buttonNames()).toEqual(names);
    expect(screen.getByRole('img', { name: 'Room code A B C D' })).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(document.title).toBe('Room ABCD · Buzzerk');
  });

  it.each([
    [afterCorrect, 'Ada answered correctly +1 point'],
    [between({ lastJudgment: judged('c', 'incorrect') }), 'Cat answered incorrectly Nobody'],
    [between(), 'Question ended'],
    [reopened, 'Buzzer is open Ada answered incorrectly'],
    [idleRoom(everyone), 'Lobby is open'],
  ])('says what happened last (%#)', (room, text) => {
    renderHost(room);

    expect(status()).toHaveTextContent(text);
  });

  it.each([
    [1, 'Ada answered correctly +1 point'],
    [2, 'Ada answered correctly +2 points'],
    [3, 'Ada answered correctly +3 points'],
  ])('says a correct judgment gave %i point(s) on the shared display', (points, text) => {
    renderHost(between({ lastJudgment: { playerId: ada.id, verdict: 'correct', points } }));

    expect(status()).toHaveTextContent(text);
  });

  it('gives no points text on the shared display after a wrong answer', () => {
    renderHost(between({ lastJudgment: judged('c', 'incorrect') }));

    expect(status()).toHaveTextContent('Cat answered incorrectly Nobody else can buzz');
    expect(status().textContent).not.toMatch(/[+]\d|points?/);
  });

  it.each([
    ['lockOutAndReopen', 'Lock out and re-open: a wrong answer locks that player out.'],
    ['wrongEndsQuestion', 'Wrong answer ends the question: nobody else gets a turn.'],
  ] as const)('shows the %s rule on the shared display', (rebuzzRule, text) => {
    const { show } = renderHost(withBase(idleRoom(everyone), { settings: { rebuzzRule } }));
    expect(screen.getByText(text)).toBeVisible();

    show(withBase(armedRoom(everyone), { settings: { rebuzzRule } }));
    expect(screen.getByText(text)).toBeVisible();
  });

  it.each([
    [[ada, ben, cat], 'Ada wins'],
    [[ada, player('b', 'Ben', 2), cat], 'Ada and Ben win'],
    [[player('a', 'Ada'), cat], 'No winner this time'],
  ])('names the winners (%#)', (players, text) => {
    renderHost(overRoom(players));

    expect(within(status()).getByRole('heading', { name: 'Game over' })).toBeVisible();
    expect(status()).toHaveTextContent(new RegExp(`${text}$`));
  });

  it('takes the final standings from the frozen copy', () => {
    renderHost(withBase(overRoom(everyone), { players: [cat] }));

    const rows = within(screen.getByRole('list', { name: 'Final standings' })).getAllByRole(
      'listitem',
    );
    expect(rows.map((row) => row.textContent)).toEqual([
      '1Ada2 points',
      '2Ben1 point',
      '3Cat0 points',
    ]);
  });

  it('shows the scores in every phase after the lobby', () => {
    const { show } = renderHost(armedRoom(everyone));
    for (const room of [lockedRoom(everyone, 'a'), afterCorrect]) {
      show(room);
      expect(screen.getByRole('list', { name: 'Standings' })).toHaveTextContent(
        '1Ada2 points2Ben1 point3Cat0 points',
      );
    }
  });

  it('marks barred players only while a question runs', () => {
    const bars = [barred('a', 'incorrect'), barred('c', 'joinedLate')];
    const { show } = renderHost(withBase(armedRoom(everyone), { barred: bars }));

    expect(screen.getByText('Locked out')).toBeVisible();
    expect(screen.getByText('Sitting out')).toBeVisible();
    show(withBase(lockedRoom(everyone, 'b'), { barred: bars }));
    expect(screen.getByText('Locked out')).toBeVisible();

    for (const room of [between({ barred: bars }), overRoom(everyone)]) {
      show(withBase(room, { barred: bars }));
      expect(screen.queryByText('Locked out')).not.toBeInTheDocument();
      expect(screen.queryByText('Sitting out')).not.toBeInTheDocument();
    }
  });

  it('does not change at all when somebody presses', () => {
    const { container, show } = renderHost(reopened);
    const before = container.innerHTML;

    show(withBase(armedRoom(everyone, ['b', 'c']), { ...reopened, ...pressedBy('b', 'c') }));

    expect(container.innerHTML).toBe(before);
  });
});

const pressedBy = (...ids: readonly string[]): Partial<RoomState> => ({
  candidates: ids.map((id) => ({ playerId: id as PlayerId, correctedAt: 5 })),
});

describe('host actions', () => {
  it.each([
    [idleRoom(everyone), 'Arm buzzer', 'arm'],
    [armedRoom(everyone), 'End question', 'endQuestion'],
    [lockedRoom(everyone, 'a'), 'End question', 'endQuestion'],
    [overRoom(everyone), 'Play again', 'startNewGame'],
    [overRoom(everyone), 'Close room', 'closeRoom'],
  ] as const)('runs one action for one press (%#)', (room, name, action) => {
    const { actions } = renderHost(room);

    press(button(name));

    expect(actions[action]).toHaveBeenCalledTimes(1);
  });

  it('judges and undoes with the opening that is shown', () => {
    const { actions, show } = renderHost(withBase(lockedRoom(everyone, 'a'), { opening: 4 }));

    press(button('Correct'));
    press(button('Incorrect'));
    expect(vi.mocked(actions.judge).mock.calls).toEqual([
      [4, 'correct', 1],
      [4, 'incorrect'],
    ]);

    show(withBase(reopened, { opening: 5 }));
    wait(PRESS_SETTLE_MS);
    press(button('Undo'));
    expect(actions.undoJudgment).toHaveBeenCalledExactlyOnceWith(5);

    show(withBase(lockedRoom(everyone, 'a'), { opening: 5 }));
    wait(PRESS_SETTLE_MS);
    press(button('Correct'));
    expect(actions.judge).toHaveBeenLastCalledWith(5, 'correct', 1);
  });

  it('sends the opening on screen when the room has moved on without a render', () => {
    const { store, actions } = renderHost(lockedRoom(everyone, 'a'));
    const incorrect = button('Incorrect');

    // Calling the store outside act leaves the old buttons on the page for this press.
    act(() => {
      store.setState({ room: withBase(lockedRoom(everyone, 'b'), { opening: 2 }) });
      incorrect.click();
    });

    expect(vi.mocked(actions.judge).mock.calls).toEqual([[1, 'incorrect']]);
  });
});

describe('press guard', () => {
  it('counts a press only when it both starts and ends after the guard', () => {
    const { actions, show } = renderHost(armedRoom(everyone));
    show(lockedRoom(everyone, 'a'));

    wait(PRESS_SETTLE_MS - 1);
    fireEvent.click(button('Correct'));
    press(button('Correct'));
    press(button('Correct'), 50);
    expect(actions.judge).not.toHaveBeenCalled();

    press(button('Correct'));
    expect(actions.judge).toHaveBeenCalledTimes(1);
  });

  it('restarts when only the opening changes', () => {
    const { actions, show } = renderHost(lockedRoom(everyone, 'a'));
    const old = button('Incorrect');
    show(withBase(lockedRoom(everyone, 'b'), { opening: 2 }));

    expect(button('Incorrect')).not.toBe(old);
    press(button('Incorrect'));
    expect(actions.judge).not.toHaveBeenCalled();
  });

  it('is not restarted by a player joining', () => {
    const { actions, show } = renderHost(lockedRoom([ada], 'a'));
    show(lockedRoom(everyone, 'a'));

    press(button('Correct'));

    expect(actions.judge).toHaveBeenCalledTimes(1);
  });

  it('ignores a second press on Incorrect when the next buzz locks between the two', () => {
    const { actions, show } = renderHost(lockedRoom(everyone, 'a'));
    press(button('Incorrect'));
    show(reopened);
    wait(200);
    show(withBase(lockedRoom(everyone, 'b'), { opening: 2 }));

    press(button('Incorrect'), 100);

    expect(vi.mocked(actions.judge).mock.calls).toEqual([[1, 'incorrect']]);
  });

  it.each(['End question', 'Correct', 'Incorrect'])(
    'ignores a touch that starts on End question and ends on %s after the lock',
    (name) => {
      const { actions, show } = renderHost(armedRoom(everyone));
      fireEvent.pointerDown(button('End question'));
      show(lockedRoom(everyone, 'a'));
      wait(PRESS_SETTLE_MS * 2);

      release(button(name));
      expect(actions.judge).not.toHaveBeenCalled();
      expect(actions.endQuestion).not.toHaveBeenCalled();

      press(button(name));
      expect(
        vi.mocked(actions.judge).mock.calls.length +
          vi.mocked(actions.endQuestion).mock.calls.length,
      ).toBe(1);
    },
  );

  it('accepts assistive technology, which clicks without a press before it', () => {
    const { actions } = renderHost(lockedRoom(everyone, 'a'));
    fireEvent.pointerDown(document.body);

    fireEvent.click(button('Correct'));

    expect(actions.judge).toHaveBeenCalledTimes(1);
  });

  it('forgets a touch that turned into a scroll', () => {
    const { actions } = renderHost(lockedRoom(everyone, 'a'));
    fireEvent.pointerDown(document.body);
    fireEvent.pointerCancel(document.body);

    release(button('Correct'));

    expect(actions.judge).toHaveBeenCalledTimes(1);
  });

  it('judges a press by its own start, not by an older one that never became a click', () => {
    const { actions, show } = renderHost(armedRoom(everyone));
    show(lockedRoom(everyone, 'a'));
    fireEvent.pointerDown(button('Correct'));
    wait(PRESS_SETTLE_MS);

    fireEvent.click(button('Correct'));

    expect(actions.judge).toHaveBeenCalledTimes(1);
  });

  it('forgets a press once it has clicked something', () => {
    const { actions } = renderHost(lockedRoom(everyone, 'a'));
    press(document.body);

    release(button('Correct'));

    expect(actions.judge).toHaveBeenCalledTimes(1);
  });

  it('ignores a key that went down during the guard and came up after it', () => {
    const { actions, show } = renderHost(armedRoom(everyone));
    show(lockedRoom(everyone, 'a'));
    fireEvent.keyDown(button('Correct'), { key: ' ' });
    wait(PRESS_SETTLE_MS);
    fireEvent.keyDown(button('Correct'), { key: ' ', repeat: true });
    fireEvent.click(button('Correct'));

    expect(actions.judge).not.toHaveBeenCalled();
  });

  it('stops a held Enter from clicking again, but not the first press', () => {
    renderHost(afterCorrect);

    expect(fireEvent.keyDown(button('End game'), { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(button('End game'), { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(button('End game'), { key: 'Tab', repeat: true })).toBe(true);
  });
});

describe('confirmation', () => {
  const cases = [
    ['End game', 'Press again to end game', 'endGame', afterCorrect],
    ['Close room', 'Press again to close room', 'closeRoom', afterCorrect],
    ['Close room', 'Press again to close room', 'closeRoom', idleRoom(everyone)],
  ] as const;

  it.each(cases)('asks in place before %s (%#)', (label, question, action, room) => {
    const { actions } = renderHost(room);
    const asked = button(label);
    press(asked);

    expect(button(question)).toBe(asked);
    expect(asked).toHaveClass('button--confirm');
    expect(
      within(asked.parentElement as HTMLElement).getByText(question, { selector: '[role]' }),
    ).toBeInTheDocument();
    expect(actions[action]).not.toHaveBeenCalled();

    wait(DOUBLE_CLICK_SETTLE_MS);
    press(asked);
    expect(actions[action]).toHaveBeenCalledTimes(1);
  });

  it.each(cases)('does not take a double click as a yes to %s (%#)', (label, _, action, room) => {
    const { actions } = renderHost(room);
    press(button(label));
    wait(DOUBLE_CLICK_SETTLE_MS - 1);

    press(screen.getByRole('button', { name: /^Press again/ }), 10);

    expect(actions[action]).not.toHaveBeenCalled();
  });

  it.each([
    [450, 0],
    [700, 1],
  ])('answers a second press after %i ms with %i confirmations', (gap, confirmations) => {
    const { actions } = renderHost(afterCorrect);
    press(button('End game'));
    wait(gap);

    press(button('Press again to end game'));

    expect(actions.endGame).toHaveBeenCalledTimes(confirmations);
  });

  it('keeps the shorter guard for the other buttons while it asks', () => {
    const { actions } = renderHost(afterCorrect);
    press(button('End game'));
    wait(PRESS_SETTLE_MS);

    press(button('Arm buzzer'));

    expect(actions.arm).toHaveBeenCalledTimes(1);
  });

  it('expires after a few seconds and not before', () => {
    const { actions } = renderHost(afterCorrect);
    press(button('End game'));
    wait(CONFIRM_EXPIRES_MS - 1);
    expect(button('Press again to end game')).toBeVisible();
    wait(1);

    press(button('End game'));

    expect(actions.endGame).not.toHaveBeenCalled();
    expect(button('Press again to end game')).toBeVisible();
  });

  it('expires when the phase changes and survives a player joining', () => {
    const { show } = renderHost(between({}, [ada]));
    press(button('Close room'));
    show(between());
    expect(button('Press again to close room')).toBeVisible();

    show(armedRoom(everyone));
    show(between({ opening: 2 }));

    expect(button('Close room')).toBeVisible();
  });
});

describe('focus', () => {
  it.each([
    ['Arm buzzer', idleRoom(everyone), armedRoom(everyone)],
    ['End question', armedRoom(everyone), lockedRoom(everyone, 'a')],
    ['Correct', lockedRoom(everyone, 'a'), afterCorrect],
    ['Incorrect', lockedRoom(everyone, 'a'), reopened],
    ['Undo', reopened, withBase(lockedRoom(everyone, 'a'), { opening: 2 })],
    ['End game', afterCorrect, overRoom(everyone)],
    ['Play again', overRoom(everyone), idleRoom(everyone)],
  ])('moves from %s to the status when its phase ends', (name, room, next) => {
    const { show } = renderHost(room);
    const old = button(name);
    old.focus();

    show(next);

    expect(old).not.toBeInTheDocument();
    expect(status()).toHaveFocus();
  });

  it('moves to the status when Undo disappears or Arm buzzer is disabled', () => {
    const { show } = renderHost(afterCorrect);
    button('Undo').focus();
    show(between({}, [ben]));
    expect(status()).toHaveFocus();

    button('Arm buzzer').focus();
    show(between({}, []));
    expect(status()).toHaveFocus();
  });

  it('stays where it is when a player joins, and is not taken when it was elsewhere', () => {
    const { show } = renderHost(between({}, [ada]));
    button('Arm buzzer').focus();
    show(between());
    expect(button('Arm buzzer')).toHaveFocus();

    button('Arm buzzer').blur();
    show(armedRoom(everyone));
    expect(document.body).toHaveFocus();
  });

  it('moves to the heading when the room closes', () => {
    const { store } = renderHost(overRoom(everyone));
    button('Close room').focus();

    act(() => store.setState({ status: 'closed' }));

    expect(screen.getByRole('heading', { name: 'Room closed' })).toHaveFocus();
  });
});

describe('announcements', () => {
  it('changes the live region once per phase or verdict and never for a player joining', async () => {
    const { container, show } = renderHost(idleRoom([ada, ben]));
    const region = liveRegion(container);
    const changes = vi.fn();
    const observer = new MutationObserver(changes);
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    const flush = async () => {
      await Promise.resolve();
      const { length } = changes.mock.calls;
      changes.mockClear();
      return length;
    };
    const twoPlayers = [ada, ben];
    const late = [barred('c', 'joinedLate')];
    const steps: readonly (readonly [RoomState, RoomState])[] = [
      [armedRoom(twoPlayers), withBase(armedRoom(everyone), { barred: late })],
      [lockedRoom(twoPlayers, 'a'), withBase(lockedRoom(everyone, 'a'), { barred: late })],
      [
        between({ lastJudgment: judged('a', 'correct') }, twoPlayers),
        between({ lastJudgment: judged('a', 'correct'), barred: late }),
      ],
      [overRoom(twoPlayers), withBase(overRoom(twoPlayers), { players: everyone })],
      [idleRoom(twoPlayers), idleRoom(everyone)],
    ];

    for (const [phase, joined] of steps) {
      show(phase);
      expect(await flush()).toBe(1);
      show(joined);
      expect(await flush()).toBe(0);
      expect(liveRegion(container)).toBe(region);
    }
    observer.disconnect();
  });
});

describe('away players during a game', () => {
  const away = [ada, awayPlayer('b', 'Ben', 1), cat];

  it('marks an away player in the standings and removes them after a confirmation', () => {
    const { actions } = renderHost(between({}, away));
    const standings = screen.getByRole('list', { name: 'Standings' });

    expect(within(standings).getByText('Away')).toBeVisible();
    press(button('Remove Ben'));
    expect(actions.removePlayer).not.toHaveBeenCalled();
    press(button('Yes, remove Ben'));

    expect(actions.removePlayer).toHaveBeenCalledExactlyOnceWith('b');
  });

  it('does nothing when the question is cancelled', () => {
    const { actions } = renderHost(between({}, away));

    press(button('Remove Ben'));
    press(button('Cancel removing Ben'));

    expect(actions.removePlayer).not.toHaveBeenCalled();
    expect(button('Remove Ben')).toBeVisible();
  });

  it('marks and offers removal while a question is open', () => {
    renderHost(armedRoom(away));

    expect(screen.getByText('Away')).toBeVisible();
    expect(button('Remove Ben')).toBeVisible();
  });

  it('keeps the question open when a player joins', () => {
    const { show } = renderHost(between({}, away));
    press(button('Remove Ben'));

    show(between({}, [...away, player('d', 'Dee')]));

    expect(button('Yes, remove Ben')).toBeVisible();
  });
});
