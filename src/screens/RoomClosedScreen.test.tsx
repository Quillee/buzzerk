import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RoomClosedScreen } from './RoomClosedScreen';
import { player } from './fakeStores';

function renderClosed(reason: Parameters<typeof RoomClosedScreen>[0]['reason']) {
  const onRetry = vi.fn();
  const onLeave = vi.fn();
  render(
    <RoomClosedScreen
      reason={reason}
      finalStandings={null}
      playerId={null}
      onRetry={onRetry}
      onLeave={onLeave}
    />,
  );
  return { onRetry, onLeave };
}

describe('RoomClosedScreen', () => {
  it.each([
    ['hostClosed', 'Room closed', 'The host closed the room.'],
    ['hostDidNotReturn', 'Room closed', 'The host did not come back.'],
    ['roomNotFound', 'Room not found', 'Check the code, or join another room.'],
    [
      'brokerUnreachable',
      "Can't reach the connection service",
      'Check your internet and try again.',
    ],
    ['hostUnreachable', "Can't reach the host", 'The host did not answer. Try again later.'],
  ] as const)('says what happened for %s', (reason, heading, message) => {
    renderClosed(reason);

    expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it('shows the generic closed message without a reason', () => {
    renderClosed(null);

    expect(screen.getByRole('heading', { level: 1, name: 'Room closed' })).toBeInTheDocument();
    expect(screen.getByText('The room has closed.')).toBeInTheDocument();
  });

  it('offers Try again when the host did not return', () => {
    renderClosed('hostDidNotReturn');

    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('calls onRetry from Try again', () => {
    const { onRetry, onLeave } = renderClosed('roomNotFound');

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onLeave).not.toHaveBeenCalled();
  });

  it('keeps the final standings', () => {
    const alice = player('a', 'Alice');
    render(
      <RoomClosedScreen
        reason="hostClosed"
        finalStandings={[{ playerId: alice.id, name: 'Alice', score: 2 }]}
        playerId={alice.id}
        onRetry={vi.fn()}
        onLeave={vi.fn()}
      />,
    );

    expect(screen.getByRole('list', { name: 'Final standings' })).toBeInTheDocument();
  });
});
