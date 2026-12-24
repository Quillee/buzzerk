import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SeatLostScreen } from './SeatLostScreen';

function renderSeatLost(reason: Parameters<typeof SeatLostScreen>[0]['reason']) {
  const onLeave = vi.fn();
  render(<SeatLostScreen reason={reason} onLeave={onLeave} />);
  return { onLeave };
}

describe('SeatLostScreen', () => {
  it.each([
    [
      'seatGone',
      'Your seat is gone',
      'The host removed your place in this room. Join again to play.',
    ],
    [
      'replaced',
      'Playing in another tab',
      "You're playing in another tab. Use that one, or leave this page.",
    ],
    [
      'proofFailed',
      'Could not prove your seat',
      'This device could not confirm your place in the room. Join again to play.',
    ],
    [
      'insecurePage',
      'This page is not secure',
      'Open the game over HTTPS to get your place back. Join again to play.',
    ],
  ] as const)('says what happened for %s', (reason, heading, message) => {
    renderSeatLost(reason);

    expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it('offers only Leave, which calls onLeave', () => {
    const { onLeave } = renderSeatLost('seatGone');

    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));

    expect(onLeave).toHaveBeenCalledTimes(1);
  });
});
