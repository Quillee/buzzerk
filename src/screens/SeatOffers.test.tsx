import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PlayerId, RoomCode } from '../domain/types';
import type { SeatOffer } from '../recovery/savedSessions';
import { SeatOffers } from './SeatOffers';
import { ROOM_CODE } from './fakeStores';

const offer = (id: string, name: string): SeatOffer => ({
  code: ROOM_CODE,
  playerId: id as PlayerId,
  name,
  savedAt: 0,
});

describe('SeatOffers', () => {
  it('offers each saved seat by name', () => {
    render(
      <SeatOffers
        code={ROOM_CODE}
        offers={[offer('a', 'Ann'), offer('b', 'Ben')]}
        claimSeat={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Rejoin as Ann?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rejoin as Ben?' })).toBeInTheDocument();
  });

  it('claims the chosen seat for the room code', () => {
    const claimSeat = vi.fn();
    render(<SeatOffers code={ROOM_CODE} offers={[offer('b', 'Ben')]} claimSeat={claimSeat} />);

    fireEvent.click(screen.getByRole('button', { name: 'Rejoin as Ben?' }));

    expect(claimSeat).toHaveBeenCalledWith(ROOM_CODE, 'b');
  });

  it('renders nothing without offers', () => {
    const { container } = render(
      <SeatOffers code={'WXYZ' as RoomCode} offers={[]} claimSeat={vi.fn()} />,
    );

    expect(container).toBeEmptyDOMElement();
  });
});
