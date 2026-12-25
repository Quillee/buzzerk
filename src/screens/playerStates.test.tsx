import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Barred, Judgment, PlayerId, RoomState } from '../domain/types';
import {
  armedRoom,
  createFakePlayerStore,
  idleRoom,
  lockedRoom,
  overRoom,
  player,
} from './fakeStores';
import type { PlayerState } from '../session/playerStore';
import { PlayerScreen } from './PlayerScreen';
import { ScreenFocusProvider } from './ScreenHeading';
import { createFakeSound } from '../app/fakeSound';

const me = player('m', 'Mia', 2);
const ann = player('a', 'Ann', 1);
const bob = player('b', 'Bob', 0);
const all = [me, ann, bob];

const barred = (id: PlayerId, reason: Barred['reason']): Barred => ({ playerId: id, reason });
const judged = (id: PlayerId, verdict: Judgment['verdict'], points = 0): Judgment => ({
  playerId: id,
  verdict,
  points,
});

function show(room: RoomState, data: Parameters<typeof createFakePlayerStore>[0] = {}) {
  const store = createFakePlayerStore({ status: 'connected', playerId: me.id, room, ...data });
  const utils = render(
    <ScreenFocusProvider>
      <PlayerScreen sound={createFakeSound()} store={store} />
    </ScreenFocusProvider>,
  );
  const update = (next: Partial<PlayerState>) => act(() => store.setState(next));
  return { store, update, ...utils };
}

const buzzer = () => screen.getByRole('button', { name: 'Buzz' });
const queryBuzzer = () => screen.queryByRole('button', { name: 'Buzz' });
const heading = () => screen.getByRole('heading', { level: 1 });
const standings = (name = 'Standings') => screen.getByRole('list', { name });

function liveRegion(container: HTMLElement): HTMLElement {
  const region = container.querySelector<HTMLElement>('[aria-live="assertive"]');
  if (region === null) throw new Error('no live region');
  return region;
}

const paragraphs = (container: HTMLElement) =>
  [...liveRegion(container).children].map((child) => child.textContent);

describe('player during a question', () => {
  it('shows the pressed mark at once and keeps sending taps until the host confirms', () => {
    const { store, update, container } = show(armedRoom(all), { pressedOpening: 1 });

    expect(paragraphs(container)).toEqual(['Buzzed! Checking who was first']);
    expect(buzzer()).toHaveClass('buzzer buzzer--pressed', { exact: true });
    expect(buzzer()).toHaveAttribute('aria-disabled', 'false');
    fireEvent.pointerDown(buzzer(), { button: 0 });
    expect(store.getState().buzz).toHaveBeenCalledTimes(1);

    update({ room: armedRoom(all, ['m']) });
    expect(buzzer()).toHaveAttribute('aria-disabled', 'true');
  });

  it('ignores a pressed mark left from another opening', () => {
    show(armedRoom(all), { pressedOpening: 0 });
    expect(buzzer()).toHaveClass('buzzer--armed');
  });

  it('flashes, shakes and slams for the winner', () => {
    const { container } = show(lockedRoom(all, 'm'));

    const flash = container.querySelector('.win-flash');
    expect(flash).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('main')).not.toContainElement(flash as HTMLElement);
    expect(screen.getByRole('heading', { level: 2 })).toHaveClass('won-title');
    expect(buzzer()).toHaveClass('buzzer buzzer--slam', { exact: true });
  });

  it('shows a rival without flash or motion', () => {
    const { container } = show(lockedRoom(all, 'a'));

    expect(paragraphs(container)).toEqual(['Ann buzzed first']);
    expect(buzzer()).toHaveClass('buzzer buzzer--locked', { exact: true });
    expect(container.querySelector('.win-flash')).toBeNull();
  });

  it('keeps the lockout while armed and while a rival is locked in', () => {
    const bars = [barred(me.id, 'incorrect')];
    const lastJudgment = judged(me.id, 'incorrect');
    const { update, container } = show({ ...armedRoom(all), barred: bars, lastJudgment });

    expect(paragraphs(container)).toEqual([
      'Locked out for this question',
      'Your answer was wrong',
    ]);
    expect(buzzer()).toHaveClass('buzzer buzzer--hazard', { exact: true });
    expect(buzzer()).toHaveAttribute('aria-disabled', 'true');

    update({ room: { ...lockedRoom(all, 'a'), barred: bars } });
    expect(paragraphs(container)).toEqual(['Locked out for this question', 'Ann buzzed first']);
    expect(buzzer()).toHaveClass('buzzer--hazard');
  });

  it('does not claim a wrong answer for a lockout once another player was judged', () => {
    const { container } = show({
      ...armedRoom(all),
      barred: [barred(me.id, 'incorrect'), barred(ann.id, 'incorrect')],
      lastJudgment: judged(ann.id, 'incorrect'),
    });
    expect(paragraphs(container)).toEqual(['Locked out for this question']);
  });

  it('tells a late joiner to wait for the next question, armed or locked', () => {
    const bars = [barred(me.id, 'joinedLate')];
    const { update, container } = show({ ...armedRoom(all), barred: bars });

    expect(paragraphs(container)).toEqual(["You're in from the next question"]);
    expect(buzzer()).toHaveClass('buzzer buzzer--late', { exact: true });

    update({ room: { ...lockedRoom(all, 'a'), barred: bars } });
    expect(paragraphs(container)).toEqual(["You're in from the next question", 'Ann buzzed first']);
    expect(buzzer()).toHaveClass('buzzer--late');
  });

  it('says who was wrong when the buzzer re-opens, and takes focus and presses again', () => {
    const { store, update, container } = show(lockedRoom(all, 'a'));
    heading().focus();

    update({
      room: {
        ...armedRoom(all),
        opening: 2,
        barred: [barred(ann.id, 'incorrect')],
        lastJudgment: judged(ann.id, 'incorrect'),
      },
      pressedOpening: null,
    });

    expect(paragraphs(container)).toEqual(['Buzzer is open', 'Ann answered incorrectly']);
    expect(buzzer()).toHaveFocus();
    fireEvent.keyDown(buzzer(), { key: 'Enter' });
    expect(store.getState().buzz).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['armed', armedRoom(all)],
    ['won', lockedRoom(all, 'm')],
    ['rival', lockedRoom(all, 'a')],
    ['locked out', { ...armedRoom(all), barred: [barred(me.id, 'incorrect')] }],
  ])('shows the own score outside the live region when %s', (_, room) => {
    const { container } = show(room);

    const score = screen.getByText('Your score: 2');
    expect(liveRegion(container)).not.toContainElement(score);
    expect(buzzer().compareDocumentPosition(score)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('keeps every element and announcement when a player joins', () => {
    const { update, container } = show(lockedRoom(all, 'm'));
    const parts = () => [
      container.querySelector('.win-flash'),
      screen.getByRole('heading', { level: 2 }),
      buzzer(),
      liveRegion(container),
    ];
    const before = parts();
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    observer.observe(liveRegion(container), {
      subtree: true,
      childList: true,
      characterData: true,
    });

    update({ room: lockedRoom([...all, player('z', 'Zed')], 'm') });

    parts().forEach((part, index) => expect(part).toBe(before[index]));
    expect([...changes, ...observer.takeRecords()]).toEqual([]);
    observer.disconnect();
  });
});

describe('player between questions', () => {
  const between = (lastJudgment: Judgment | null, extra: Partial<RoomState> = {}) =>
    ({ ...idleRoom(all), started: true, opening: 1, lastJudgment, ...extra }) as RoomState;

  it('says who was right and shows the standings with the own row marked', () => {
    const { container } = show(between(judged(ann.id, 'correct', 1)));

    expect(paragraphs(container)).toEqual(['Ann answered correctly: +1 point']);
    const rows = within(standings()).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      '1MiaYou2 points',
      '2Ann1 point',
      '3Bob0 points',
    ]);
    expect(screen.queryByRole('list', { name: 'Players' })).toBeNull();
    expect(screen.getByText('Your score: 2')).toBeVisible();
    expect(buzzer()).toHaveClass('buzzer buzzer--waiting', { exact: true });
    expect(buzzer()).toHaveAttribute('aria-disabled', 'true');
  });

  it.each([
    [judged(ann.id, 'incorrect'), ['Nobody got it']],
    [judged(me.id, 'incorrect'), ['Nobody got it', 'Your answer was wrong']],
    [null, ['Question ended', 'Waiting for the host']],
  ])('says what happened last for %o', (lastJudgment, expected) => {
    const { container } = show(between(lastJudgment));
    expect(paragraphs(container)).toEqual(expected);
  });

  it('shows no lockout left over from the finished question', () => {
    const { container } = show(
      between(judged(me.id, 'incorrect'), {
        barred: [barred(me.id, 'incorrect'), barred(ann.id, 'joinedLate')],
      }),
    );

    expect(screen.queryByText(/Locked out|Sitting out|next question/)).toBeNull();
    expect(buzzer()).toHaveClass('buzzer buzzer--waiting', { exact: true });
    expect(paragraphs(container)[0]).toBe('Nobody got it');
  });

  it('keeps the lobby list before the game starts', () => {
    show(idleRoom(all));
    expect(screen.getByRole('list', { name: 'Players' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Standings' })).toBeNull();
    expect(screen.queryByText(/Your score/)).toBeNull();
  });
});

describe('game over', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const rows = () => within(standings('Final standings')).getAllByRole('listitem');

  it.each([
    ['You win!', [me, ann]],
    ['You share the win', [me, player('a', 'Ann', 2)]],
    ['Ann wins', [player('m', 'Mia'), ann]],
    ['Ann and Bob win', [player('m', 'Mia'), ann, player('b', 'Bob', 1)]],
    [
      'Ann, Bob and Cid win',
      [player('m', 'Mia'), ann, player('b', 'Bob', 1), player('c', 'Cid', 1)],
    ],
    ['No winner this time', [player('m', 'Mia'), bob]],
  ])('names the result: %s', (text, players) => {
    show(overRoom(players));

    expect(screen.getByText(text)).toBeInTheDocument();
    expect(heading()).toHaveTextContent('Game over');
    expect(heading()).toHaveAccessibleDescription(text);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(document.title).toBe('Game over · Buzzerk');
    expect(rows()).toHaveLength(players.length);
    expect(queryBuzzer()).toBeNull();
  });

  it('takes focus on arrival but not again when a player joins', () => {
    const { update } = show(idleRoom(all));
    const over = overRoom(all);
    update({ room: over });
    expect(heading()).toHaveFocus();
    const row = rows()[0] as HTMLElement;
    heading().blur();

    update({ room: { ...over, players: [...all, player('z', 'Zed')] } });

    expect(document.body).toHaveFocus();
    expect(rows()[0]).toBe(row);
    expect(rows()).toHaveLength(all.length);
    expect(within(row).getByText('You')).toBeInTheDocument();
  });

  it.each([
    ['roomClosed', 'Room closed'],
    ['hostGone', 'Host disconnected'],
  ] as const)('keeps the final standings when %s', (status, title) => {
    const { update, store } = show(overRoom(all));

    update({ status });

    expect(heading()).toHaveTextContent(title);
    expect(heading()).toHaveFocus();
    expect(document.title).toBe(`${title} · Buzzerk`);
    expect(rows()).toHaveLength(3);
    expect(within(rows()[0] as HTMLElement).getByText('You')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(600));
    fireEvent.click(screen.getByRole('button', { name: 'Join another room' }));
    const leaves = status === 'roomClosed' ? store.getState().leave : store.getState().close;
    expect(leaves).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['roomClosed', 'Room closed'],
    ['hostGone', 'Host disconnected'],
  ] as const)('shows no standings when %s before the game ended', (status, title) => {
    show(lockedRoom(all, 'a'), { status });

    expect(heading()).toHaveTextContent(title);
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.getByRole('button', { name: 'Join another room' })).toBeInTheDocument();
  });
});
