import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PlayerList } from './PlayerList';
import { awayPlayer, player } from './fakeStores';

describe('PlayerList', () => {
  it('lists the players in order under a Players label', () => {
    render(<PlayerList players={[player('a', 'Alice'), player('b', 'Bob')]} />);

    const list = screen.getByRole('list', { name: 'Players' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['Alice', 'Bob']);
  });

  it('marks only the highlighted player as you', () => {
    const bob = player('b', 'Bob');
    render(<PlayerList players={[player('a', 'Alice'), bob]} highlightId={bob.id} />);

    expect(screen.getByText('Bob (you)')).toBeInTheDocument();
    expect(screen.getByText('Alice')).toBeInTheDocument();
  });

  it('shows an empty message when there are no players', () => {
    render(<PlayerList players={[]} />);

    expect(screen.getByText('No players yet')).toBeInTheDocument();
  });

  it('renders a hostile name as text', () => {
    const { container } = render(<PlayerList players={[player('a', '<img src=x>')]} />);

    expect(screen.getByText('<img src=x>')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  it('marks away players with the word away and dims them', () => {
    render(<PlayerList players={[player('a', 'Alice'), awayPlayer('b', 'Bob')]} />);

    const bob = screen.getByText('Bob').closest('li');
    expect(bob).toHaveTextContent('Bobaway');
    expect(bob).toHaveClass('player-list__item--away');
    expect(screen.getByText('Alice').closest('li')).not.toHaveClass('player-list__item--away');
  });

  it('offers Remove for away players only when a remove action is given', () => {
    render(
      <PlayerList players={[player('a', 'Alice'), awayPlayer('b', 'Bob')]} onRemove={vi.fn()} />,
    );

    const removes = screen.getAllByRole('button', { name: /Remove/ });
    expect(removes).toHaveLength(1);
    expect(removes[0]).toHaveAccessibleName('Remove Bob');
  });

  it('asks before removing and removes only after the yes', () => {
    const onRemove = vi.fn();
    render(<PlayerList players={[awayPlayer('b', 'Bob', 4)]} onRemove={onRemove} />);

    fireEvent.click(screen.getByRole('button', { name: 'Remove Bob' }));

    expect(onRemove).not.toHaveBeenCalled();
    const question = screen.getByRole('group', { name: 'Remove Bob?' });
    expect(question).toHaveTextContent('Remove Bob? This deletes their score.');
    expect(screen.queryByRole('button', { name: 'Remove Bob' })).not.toBeInTheDocument();
    fireEvent.click(within(question).getByRole('button', { name: 'Yes, remove Bob' }));
    expect(onRemove).toHaveBeenCalledExactlyOnceWith('b');
  });

  it('does nothing on cancel and brings the Remove button back with focus', () => {
    const onRemove = vi.fn();
    render(<PlayerList players={[awayPlayer('b', 'Bob')]} onRemove={onRemove} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Bob' }));
    expect(screen.getByRole('button', { name: 'Cancel removing Bob' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel removing Bob' }));

    expect(onRemove).not.toHaveBeenCalled();
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Bob' })).toHaveFocus();
  });

  it('closes the question on Escape without removing', () => {
    const onRemove = vi.fn();
    render(<PlayerList players={[awayPlayer('b', 'Bob')]} onRemove={onRemove} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Bob' }));

    fireEvent.keyDown(screen.getByRole('group', { name: 'Remove Bob?' }), { key: 'Escape' });

    expect(onRemove).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Remove Bob' })).toBeInTheDocument();
  });

  it('shows no Remove button without a remove action', () => {
    render(<PlayerList players={[awayPlayer('b', 'Bob')]} />);

    expect(screen.queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
  });
});
