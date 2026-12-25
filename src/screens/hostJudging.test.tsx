import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wouldPassCap } from '../domain/judgment';
import { reduceRoom } from '../domain/reducer';
import {
  MAX_SCORE,
  MULTIPLIERS,
  type Judgment,
  type PlayerId,
  type RoomState,
} from '../domain/types';
import { armedRoom, createFakeHostStore, idleRoom, lockedRoom, player } from './fakeStores';
import { CONFIRM_EXPIRES_MS } from './GuardedButton';
import { HostScreen } from './HostScreen';
import { ScreenFocusProvider } from './ScreenHeading';
import { ScoreEditControl } from './ScoreEditControl';
import { DOUBLE_CLICK_SETTLE_MS, PRESS_SETTLE_MS } from './usePressGuard';
import { createFakeSound } from '../app/fakeSound';

const withBase = (room: RoomState, base: Partial<RoomState>): RoomState =>
  ({ ...room, ...base }) as RoomState;

const ada = player('a', 'Ada', 5);
const ben = player('b', 'Ben', 2);
const locked = (opening = 1, players = [ada, ben]) =>
  withBase(lockedRoom(players, 'a'), { opening });
const judgment = (verdict: Judgment['verdict'], points: number): Judgment => ({
  playerId: 'a' as PlayerId,
  verdict,
  points,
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
  return { actions: store.getState(), show, ...utils };
}

const wait = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};
const press = (element: HTMLElement) => {
  fireEvent.pointerDown(element);
  fireEvent.click(element, { detail: 1 });
};
const settledPress = (name: string | RegExp) => {
  wait(DOUBLE_CLICK_SETTLE_MS);
  press(screen.getByRole('button', { name }));
};
const chip = (name: string) => screen.getByRole('radio', { name });
const chooseChip = (name: string) => {
  fireEvent.click(chip(name));
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('multiplier chips', () => {
  it('shows 1x, 2x and 3x as a named radio group with 1x chosen, only while locked', () => {
    renderHost(locked());

    const group = screen.getByRole('radiogroup', { name: 'Points multiplier' });
    expect(within(group).getAllByRole('radio')).toHaveLength(3);
    expect(chip('1x')).toBeChecked();
    expect(chip('2x')).not.toBeChecked();
    expect(chip('3x')).not.toBeChecked();
  });

  it('puts the three chips in one radio group by sharing a name', () => {
    renderHost(locked());

    const names = MULTIPLIERS.map((value) => chip(`${value}x`).getAttribute('name'));
    expect(names[0]).toBeTruthy();
    expect(new Set(names).size).toBe(1);
  });

  it.each([
    ['armed', armedRoom([ada, ben])],
    ['idle between questions', withBase(idleRoom([ada, ben]), { started: true, opening: 1 })],
  ])('shows no chips while %s', (_, room) => {
    renderHost(room);

    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it.each([
    ['1x', 1],
    ['2x', 2],
    ['3x', 3],
  ])('sends the chosen %s to judge with Correct for the opening on screen', (name, multiplier) => {
    const { actions } = renderHost(locked(4));

    chooseChip(name);
    settledPress(multiplier === 1 ? 'Correct' : `Correct ${name}`);

    expect(actions.judge).toHaveBeenCalledExactlyOnceWith(4, 'correct', multiplier);
  });

  it('names the multiplier on Correct once it is above 1x', () => {
    renderHost(locked());

    expect(screen.getByRole('button', { name: 'Correct' })).toBeVisible();
    chooseChip('3x');
    expect(screen.getByRole('button', { name: 'Correct 3x' })).toBeVisible();
    chooseChip('1x');
    expect(screen.getByRole('button', { name: 'Correct' })).toBeVisible();
  });

  it('never gives a multiplier to Incorrect', () => {
    const { actions } = renderHost(locked());

    chooseChip('3x');
    settledPress('Incorrect');

    expect(actions.judge).toHaveBeenCalledExactlyOnceWith(1, 'incorrect');
  });

  it('does not count a chip press as a press on Correct', () => {
    const { actions } = renderHost(locked());

    wait(PRESS_SETTLE_MS);
    press(chip('2x'));

    expect(actions.judge).not.toHaveBeenCalled();
  });

  it('returns to 1x when the next question opens', () => {
    const { actions, show } = renderHost(locked(1));
    chooseChip('3x');

    show(withBase(armedRoom([ada, ben]), { opening: 2 }));
    show(locked(2));

    expect(chip('1x')).toBeChecked();
    settledPress('Correct');
    expect(actions.judge).toHaveBeenCalledExactlyOnceWith(2, 'correct', 1);
  });

  it('returns to 1x for a re-buzz after a wrong answer', () => {
    const { actions, show } = renderHost(locked(1));
    chooseChip('3x');

    show(
      withBase(armedRoom([ada, ben]), {
        opening: 2,
        barred: [{ playerId: 'a' as PlayerId, reason: 'incorrect' }],
        lastJudgment: judgment('incorrect', 0),
      }),
    );
    show(withBase(lockedRoom([ada, ben], 'b'), { opening: 2 }));

    expect(chip('1x')).toBeChecked();
    settledPress('Correct');
    expect(actions.judge).toHaveBeenCalledExactlyOnceWith(2, 'correct', 1);
  });

  it('returns to 1x when the same opening is locked again after an undo', () => {
    const { actions, show } = renderHost(locked(3));
    chooseChip('2x');

    show(
      withBase(idleRoom([player('a', 'Ada', 7), ben]), {
        started: true,
        opening: 3,
        lastJudgment: judgment('correct', 2),
      }),
    );
    show(withBase(idleRoom([ada, ben]), { started: true, opening: 3 }));
    show(locked(3));

    expect(chip('1x')).toBeChecked();
    settledPress('Correct');
    expect(actions.judge).toHaveBeenCalledExactlyOnceWith(3, 'correct', 1);
  });

  it('starts at 1x when the host screen is rebuilt on a restored locked room', () => {
    const first = renderHost(locked(3));
    chooseChip('3x');
    expect(chip('3x')).toBeChecked();
    first.unmount();

    const { actions } = renderHost(locked(3));

    expect(chip('1x')).toBeChecked();
    settledPress('Correct');
    expect(actions.judge).toHaveBeenCalledExactlyOnceWith(3, 'correct', 1);
  });

  it('starts at 1x for another winner on a new opening', () => {
    const { show } = renderHost(locked(2));
    chooseChip('2x');

    show(withBase(lockedRoom([ada, ben], 'b'), { opening: 3 }));

    expect(chip('1x')).toBeChecked();
  });
});

describe('score cap', () => {
  const nearCap = (score: number) => locked(1, [player('a', 'Ada', score), ben]);

  it.each([
    [MAX_SCORE - 3, '3x', false],
    [MAX_SCORE - 2, '3x', true],
    [MAX_SCORE - 1, '1x', false],
    [MAX_SCORE - 1, '2x', true],
    [MAX_SCORE, '1x', true],
  ])('with %i points, Correct at %s is disabled: %s', (score, name, isDisabled) => {
    renderHost(nearCap(score));

    chooseChip(name);

    expect(screen.getByRole('button', { name: /^Correct/ }).hasAttribute('disabled')).toBe(
      isDisabled,
    );
  });

  it('says why Correct is disabled and a lower chip clears it', () => {
    renderHost(nearCap(MAX_SCORE - 2));

    chooseChip('3x');

    const correct = screen.getByRole('button', { name: 'Correct 3x' });
    expect(correct).toBeDisabled();
    expect(correct).toHaveAccessibleDescription(/9999/);
    expect(screen.getByText(/9999/)).toBeVisible();
    chooseChip('2x');
    expect(screen.getByRole('button', { name: 'Correct 2x' })).toBeEnabled();
    expect(screen.queryByText(/9999/)).toBeNull();
  });

  it('announces the reason through a polite status when Correct becomes disabled', () => {
    renderHost(nearCap(MAX_SCORE - 2));
    const controls = chip('1x').closest<HTMLElement>('.host-controls');
    const status = within(controls as HTMLElement).getByRole('status');
    expect(status).toBeEmptyDOMElement();

    chooseChip('3x');

    expect(status).toHaveTextContent(/Scores stop at 9999/);
    chooseChip('2x');
    expect(status).toBeEmptyDOMElement();
  });

  it('shares the cap rule with the reducer for every multiplier', () => {
    expect(wouldPassCap(MAX_SCORE - 3, 3)).toBe(false);
    expect(wouldPassCap(MAX_SCORE - 2, 3)).toBe(true);
    expect(wouldPassCap(MAX_SCORE - 1, 2)).toBe(true);
    expect(wouldPassCap(MAX_SCORE, 1)).toBe(true);
  });

  it('does not judge a disabled Correct, and Incorrect still works', () => {
    const { actions } = renderHost(nearCap(MAX_SCORE));

    wait(DOUBLE_CLICK_SETTLE_MS);
    press(screen.getByRole('button', { name: 'Correct' }));
    expect(actions.judge).not.toHaveBeenCalled();
    settledPress('Incorrect');
    expect(actions.judge).toHaveBeenCalledExactlyOnceWith(1, 'incorrect');
  });

  it('agrees with the reducer at every score near the cap and every multiplier', () => {
    for (let score = MAX_SCORE - 4; score <= MAX_SCORE; score += 1) {
      for (const multiplier of MULTIPLIERS) {
        const room = withBase(lockedRoom([player('a', 'Ada', score), ben], 'a'), { opening: 1 });
        const judged = reduceRoom(room, {
          type: 'judged',
          opening: 1,
          verdict: 'correct',
          multiplier,
          at: 0,
        });
        const { unmount } = renderHost(room);
        chooseChip(`${multiplier}x`);
        const isDisabled = screen
          .getByRole('button', { name: /^Correct/ })
          .hasAttribute('disabled');
        unmount();
        expect(isDisabled, `${score} at ${multiplier}x`).toBe(judged === room);
      }
    }
  });
});

describe('score edit', () => {
  const started = (players = [ada, ben]) =>
    withBase(idleRoom(players), { started: true, opening: 1 });
  const editButton = (name: string) =>
    screen.getByRole('button', { name: new RegExp(`^${name}, \\d+ points?, edit score$`) });
  const field = () => screen.getByRole('textbox', { name: /score/i });

  it.each([
    ['between questions', started()],
    ['armed', armedRoom([ada, ben])],
    ['locked', locked()],
  ])('offers a score control for every player while %s', (_, room) => {
    renderHost(room);

    expect(editButton('Ada')).toHaveTextContent('5');
    expect(editButton('Ben')).toHaveTextContent('2');
  });

  it('names the player and the score on the score button', () => {
    renderHost(started());

    expect(screen.getByRole('button', { name: 'Ada, 5 points, edit score' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ben, 2 points, edit score' })).toBeVisible();
  });

  it('says point in the singular for one point', () => {
    renderHost(started([{ ...ada, score: 1 }, ben]));

    expect(screen.getByRole('button', { name: 'Ada, 1 point, edit score' })).toBeVisible();
  });

  it('offers no edit once the game is over', () => {
    renderHost({
      ...started(),
      phase: 'over',
      standings: [{ playerId: 'a' as PlayerId, name: 'Ada', score: 5 }],
    } as RoomState);

    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();
  });

  it('asks for a number and a confirm press, then sets the score', () => {
    const { actions } = renderHost(started());

    press(editButton('Ada'));
    fireEvent.change(field(), { target: { value: '12' } });
    expect(actions.editScore).not.toHaveBeenCalled();
    expect(screen.getByText(/cannot be undone/i)).toBeVisible();

    settledPress("Set Ada's score");

    expect(actions.editScore).toHaveBeenCalledExactlyOnceWith('a', 12);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('cancels without editing', () => {
    const { actions } = renderHost(started());

    press(editButton('Ada'));
    fireEvent.change(field(), { target: { value: '12' } });
    press(screen.getByRole('button', { name: "Cancel editing Ada's score" }));

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(editButton('Ada')).toBeVisible();
    wait(CONFIRM_EXPIRES_MS);
    expect(actions.editScore).not.toHaveBeenCalled();
  });

  it('cancels with Escape', () => {
    renderHost(started());

    press(editButton('Ada'));
    fireEvent.keyDown(field(), { key: 'Escape' });

    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('starts from the current score and ignores a confirm press made too soon', () => {
    const { actions } = renderHost(started());

    press(editButton('Ada'));
    expect(field()).toHaveValue('5');
    fireEvent.change(field(), { target: { value: '9' } });
    press(screen.getByRole('button', { name: "Set Ada's score" }));

    expect(actions.editScore).not.toHaveBeenCalled();
  });

  it.each(['', ' ', '-1', '1.5', '1e2', 'abc', '10000', '99999', '0x10', '+5', '٣'])(
    'refuses %j and says what is allowed',
    (value) => {
      const { actions } = renderHost(started());

      press(editButton('Ada'));
      fireEvent.change(field(), { target: { value } });
      settledPress("Set Ada's score");

      expect(actions.editScore).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent('whole number from 0 to 9999');
      expect(field()).toBeVisible();
    },
  );

  it.each([
    ['0', 0],
    ['9999', 9999],
    ['007', 7],
    [' 5', 5],
    ['5 ', 5],
    [' 12 ', 12],
  ])('accepts %j', (value, score) => {
    const { actions } = renderHost(started());

    press(editButton('Ada'));
    fireEvent.change(field(), { target: { value } });
    settledPress("Set Ada's score");

    expect(actions.editScore).toHaveBeenCalledExactlyOnceWith('a', score);
  });

  it('leaves the chip as it was when a score is edited during a question', () => {
    const { actions } = renderHost(locked());
    chooseChip('2x');

    press(editButton('Ben'));
    fireEvent.change(field(), { target: { value: '8' } });
    settledPress("Set Ben's score");

    expect(actions.editScore).toHaveBeenCalledExactlyOnceWith('b', 8);
    expect(chip('2x')).toBeChecked();
  });

  it('keeps the confirm press guarded for the double-click settle, not the short one', () => {
    const { actions } = renderHost(started());

    press(editButton('Ada'));
    fireEvent.change(field(), { target: { value: '9' } });
    wait(PRESS_SETTLE_MS + 50);
    press(screen.getByRole('button', { name: "Set Ada's score" }));
    expect(actions.editScore).not.toHaveBeenCalled();

    wait(DOUBLE_CLICK_SETTLE_MS - PRESS_SETTLE_MS);
    press(screen.getByRole('button', { name: "Set Ada's score" }));
    expect(actions.editScore).toHaveBeenCalledExactlyOnceWith('a', 9);
  });

  it('clears the refusal once the host types again', () => {
    renderHost(started());

    press(editButton('Ada'));
    fireEvent.change(field(), { target: { value: 'abc' } });
    settledPress("Set Ada's score");
    expect(screen.getByRole('alert')).toBeVisible();
    expect(field()).toBeInvalid();

    fireEvent.change(field(), { target: { value: '12' } });

    expect(screen.queryByRole('alert')).toBeNull();
    expect(field()).toBeValid();
  });

  describe('when the score changes while the editor is open', () => {
    const lastCorrect = judgment('correct', 1);

    it('closes after a Correct, says so and sends nothing stale', () => {
      const { actions, show } = renderHost(locked());
      press(editButton('Ada'));
      expect(field()).toHaveValue('5');

      show(
        withBase(idleRoom([player('a', 'Ada', 6), ben]), {
          started: true,
          opening: 1,
          lastJudgment: lastCorrect,
        }),
      );

      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.queryByRole('button', { name: "Set Ada's score" })).toBeNull();
      expect(screen.getByText(/^Score changed to/)).toHaveTextContent(
        'Score changed to 6. Edit again if needed.',
      );
      expect(editButton('Ada')).toHaveTextContent('6');
      expect(actions.editScore).not.toHaveBeenCalled();
    });

    it('shows the notice as visible text and drops it once the next question opens', () => {
      const { show } = renderHost(locked());
      press(editButton('Ada'));

      show(
        withBase(idleRoom([player('a', 'Ada', 6), ben]), {
          started: true,
          opening: 1,
          lastJudgment: lastCorrect,
        }),
      );

      const notice = screen.getByText('Score changed to 6. Edit again if needed.');
      expect(notice).toBeVisible();
      expect(notice).toHaveAttribute('role', 'status');
      expect(notice).not.toHaveClass('visually-hidden');

      show(withBase(armedRoom([player('a', 'Ada', 6), ben]), { opening: 2 }));

      expect(screen.queryByText(/Score changed/)).toBeNull();
    });

    it('closes after an undo and says so', () => {
      const { actions, show } = renderHost(
        withBase(idleRoom([player('a', 'Ada', 6), ben]), {
          started: true,
          opening: 1,
          lastJudgment: lastCorrect,
        }),
      );
      press(editButton('Ada'));
      expect(field()).toHaveValue('6');

      show(started());

      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.getByText(/^Score changed to/)).toHaveTextContent(
        'Score changed to 5. Edit again if needed.',
      );
      expect(actions.editScore).not.toHaveBeenCalled();
    });

    it('leaves another player editor open and clears the notice on the next edit', () => {
      const { show } = renderHost(locked());
      press(editButton('Ben'));

      show(
        withBase(idleRoom([player('a', 'Ada', 6), ben]), {
          started: true,
          opening: 1,
          lastJudgment: lastCorrect,
        }),
      );
      expect(field()).toHaveValue('2');

      show(started([player('a', 'Ada', 6), player('b', 'Ben', 3)]));
      expect(screen.getByText(/^Score changed to/)).toHaveTextContent('Score changed to 3');
      press(editButton('Ben'));
      expect(screen.queryByText(/Score changed/)).toBeNull();
    });
  });
});

describe('score edit keyboard', () => {
  it('keeps Escape inside the editor', () => {
    const outside = vi.fn();
    render(
      <div onKeyDown={outside}>
        <ScoreEditControl
          name="Ada"
          score={5}
          opening={1}
          guard={{ accepts: () => true, restart: vi.fn() }}
          onConfirm={vi.fn()}
        />
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ada, 5 points, edit score' }));

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(outside).not.toHaveBeenCalled();
  });
});

describe('score edit focus and notice', () => {
  const noGuard = { accepts: () => true, restart: vi.fn() };
  const editorBeside = (score: number) => (
    <>
      <ScoreEditControl name="Ada" score={score} opening={1} guard={noGuard} onConfirm={vi.fn()} />
      <button type="button">Outside</button>
    </>
  );
  const editButton = () => screen.getByRole('button', { name: 'Ada, 5 points, edit score' });

  it('returns focus to the score button when the score changes while focus is in the editor', () => {
    const { rerender } = render(editorBeside(5));
    fireEvent.click(editButton());
    expect(screen.getByRole('textbox')).toHaveFocus();

    rerender(editorBeside(6));

    expect(screen.getByRole('button', { name: 'Ada, 6 points, edit score' })).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('Score changed to 6.');
  });

  it('leaves focus where it is when the score changes while focus is outside the editor', () => {
    const { rerender } = render(editorBeside(5));
    fireEvent.click(editButton());
    const outside = screen.getByRole('button', { name: 'Outside' });
    act(() => outside.focus());

    rerender(editorBeside(6));

    expect(outside).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Ada, 6 points, edit score' })).not.toHaveFocus();
  });

  it('keeps the same notice region mounted across opening and closing the editor', () => {
    const { rerender } = render(editorBeside(5));
    const region = screen.getByRole('status');

    fireEvent.click(editButton());
    expect(screen.getByRole('status')).toBe(region);

    fireEvent.click(screen.getByRole('button', { name: "Cancel editing Ada's score" }));
    expect(screen.getByRole('status')).toBe(region);

    fireEvent.click(editButton());
    rerender(editorBeside(6));
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent('Score changed to 6. Edit again if needed.');
  });
});
