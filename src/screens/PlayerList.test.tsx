import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PlayerList } from './PlayerList';
import { player } from './fakeStores';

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
});
