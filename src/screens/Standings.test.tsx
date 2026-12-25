import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toStandings } from '../domain/ranking';
import type { Barred, PlayerId } from '../domain/types';
import { awayPlayer, player } from './fakeStores';
import { Standings } from './Standings';

const ann = player('a', 'Ann', 1);
const bob = player('b', 'Bob', 3);
const cid = player('c', 'Cid', 3);
const entries = toStandings([ann, bob, cid]);

const list = () => screen.getByRole('list', { name: 'Standings' });
const rows = () => within(list()).getAllByRole('listitem');

function rowOf(name: string): HTMLElement {
  const row = rows().find((item) => within(item).queryByText(name) !== null);
  if (row === undefined) throw new Error(`no row for ${name}`);
  return row;
}

describe('Standings', () => {
  it('lists ranked players under its accessible name', () => {
    render(<Standings label="Final standings" entries={entries} />);

    const items = within(screen.getByRole('list', { name: 'Final standings' })).getAllByRole(
      'listitem',
    );
    expect(items.map((item) => item.textContent)).toEqual([
      '1Bob3 points',
      '1Cid3 points',
      '3Ann1 point',
    ]);
  });

  it('uses the gallery markup', () => {
    render(<Standings label="Standings" entries={entries} />);

    expect(list().tagName).toBe('OL');
    expect(list()).toHaveClass('standings', { exact: true });
    const row = rowOf('Ann');
    expect(row).toHaveClass('standings__row', { exact: true });
    expect([...row.children].map((child) => child.className)).toEqual([
      'standings__rank',
      'standings__who',
      'standings__score',
    ]);
    expect(screen.getByText('Ann')).toHaveClass('standings__name', { exact: true });
  });

  it('reads each score once, with its unit', () => {
    render(<Standings label="Standings" entries={entries} />);

    for (const [name, text, unit] of [
      ['Bob', '3 points', 'points'],
      ['Ann', '1 point', 'point'],
    ] as const) {
      const hidden = within(rowOf(name)).getByText(unit);
      expect(hidden).toHaveClass('visually-hidden', { exact: true });
      expect(hidden.parentElement).toHaveClass('standings__score', { exact: true });
      expect(hidden.parentElement?.textContent).toBe(text);
    }
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('marks only the own row', () => {
    render(<Standings label="Standings" entries={entries} ownId={bob.id} />);

    expect(screen.getAllByText('You')).toHaveLength(1);
    expect(within(rowOf('Bob')).getByText('You')).toHaveClass('standings__mark', { exact: true });
    expect(rowOf('Bob')).toHaveClass('standings__row standings__row--own', { exact: true });
  });

  it('says in words who is locked out and who sits out', () => {
    const barred: readonly Barred[] = [
      { playerId: ann.id, reason: 'incorrect' },
      { playerId: cid.id, reason: 'joinedLate' },
      { playerId: 'gone' as PlayerId, reason: 'incorrect' },
    ];
    render(<Standings label="Standings" entries={entries} ownId={ann.id} barred={barred} />);

    const lockedOut = screen.getByText('Locked out');
    expect(rowOf('Ann')).toContainElement(lockedOut);
    expect(rowOf('Ann')).toContainElement(screen.getByText('You'));
    expect(lockedOut).toHaveClass('standings__mark standings__mark--barred', { exact: true });
    expect(rowOf('Cid')).toContainElement(screen.getByText('Sitting out'));
    expect(rowOf('Bob')).toHaveTextContent(/^1Bob3 points$/);
  });

  describe('presence', () => {
    const people = [ann, awayPlayer('b', 'Bob', 3), cid];

    it('marks an away player with the word away and dims the row', () => {
      render(<Standings label="Standings" entries={toStandings(people)} players={people} />);

      expect(rowOf('Bob')).toHaveTextContent('Away');
      expect(rowOf('Bob')).toHaveClass('standings__row--away');
      expect(rowOf('Cid')).not.toHaveTextContent('Away');
      expect(screen.queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
    });

    it('marks nobody without the players', () => {
      render(<Standings label="Standings" entries={toStandings(people)} />);

      expect(list()).not.toHaveTextContent('Away');
    });

    it('offers Remove on away rows only, and asks before removing', () => {
      const onRemove = vi.fn();
      render(
        <Standings
          label="Standings"
          entries={toStandings(people)}
          players={people}
          onRemove={onRemove}
        />,
      );

      expect(screen.getAllByRole('button', { name: /Remove/ })).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Remove Bob' }));
      expect(onRemove).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel removing Bob' }));
      expect(onRemove).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Remove Bob' }));
      fireEvent.click(screen.getByRole('button', { name: 'Yes, remove Bob' }));
      expect(onRemove).toHaveBeenCalledExactlyOnceWith('b');
    });
  });

  it('renders a hostile name as text', () => {
    const { container } = render(
      <Standings label="Standings" entries={toStandings([player('x', '<img src=x>')])} />,
    );
    expect(screen.getByText('<img src=x>')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  describe('keyboard scrolling', () => {
    const observers = new Set<() => void>();
    const resize = () => {
      act(() => {
        for (const notify of observers) notify();
      });
    };

    function stubLayout(contentHeight: number, visibleHeight: number) {
      vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(contentHeight);
      vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(visibleHeight);
    }

    function stubObserver() {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          readonly notify: () => void;
          constructor(callback: () => void) {
            this.notify = callback;
          }
          observe() {
            observers.add(this.notify);
          }
          disconnect() {
            observers.delete(this.notify);
          }
        },
      );
    }

    afterEach(() => {
      observers.clear();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('takes keyboard focus only while the list is cut off', () => {
      stubObserver();
      stubLayout(200, 200);
      render(<Standings label="Standings" entries={entries} />);
      resize();
      expect(list()).not.toHaveAttribute('tabindex');

      stubLayout(600, 200);
      resize();
      expect(list()).toHaveAttribute('tabindex', '0');

      stubLayout(200, 200);
      resize();
      expect(list()).not.toHaveAttribute('tabindex');
    });

    it('measures again when the entries change, and stops when removed', () => {
      stubObserver();
      stubLayout(200, 200);
      const { rerender, unmount } = render(<Standings label="Standings" entries={entries} />);
      const [first] = observers;
      rerender(<Standings label="Standings" entries={[...entries]} />);
      expect(observers.size).toBe(1);
      expect(observers.has(first ?? (() => undefined))).toBe(false);

      unmount();
      expect(observers.size).toBe(0);
    });
  });
});
