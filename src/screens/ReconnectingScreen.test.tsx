import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReconnectingScreen } from './ReconnectingScreen';
import { createFakeSound } from '../app/fakeSound';

function renderReconnecting(
  props: Partial<Parameters<typeof ReconnectingScreen>[0]> & { readonly now?: () => number } = {},
) {
  const onRetry = vi.fn();
  const onLeave = vi.fn();
  const now = props.now ?? (() => 0);
  render(
    <ReconnectingScreen
      mute={createFakeSound().mute}
      reason="reconnecting"
      graceEndsAt={null}
      now={now}
      onRetry={onRetry}
      onLeave={onLeave}
      {...props}
    />,
  );
  return { onRetry, onLeave };
}

describe('ReconnectingScreen', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['reconnecting', 'Reconnecting', 'Trying to rejoin the room.'],
    ['hostAway', 'Host is away', 'The room is waiting for the host to come back.'],
    ['noConnection', 'No connection', 'Check your internet connection. Trying again.'],
    ['hostUnreachable', "Can't reach the host", 'The host did not answer. Trying again.'],
  ] as const)('says what is happening for %s', (reason, heading, message) => {
    renderReconnecting({ reason });

    expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it('shows the time left in whole seconds from the injected clock', () => {
    let time = 1_000;
    renderReconnecting({ reason: 'hostAway', graceEndsAt: 121_000, now: () => time });

    expect(screen.getByText('120 seconds left')).toBeInTheDocument();

    time = 2_000;
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByText('119 seconds left')).toBeInTheDocument();

    time = 2_500;
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByText('119 seconds left')).toBeInTheDocument();

    time = 3_000;
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByText('118 seconds left')).toBeInTheDocument();
  });

  it('shows no countdown when there is no deadline', () => {
    renderReconnecting({ graceEndsAt: null });

    expect(screen.queryByText(/seconds? left/)).not.toBeInTheDocument();
  });

  it('calls onRetry from Try again', () => {
    const { onRetry, onLeave } = renderReconnecting();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onLeave).not.toHaveBeenCalled();
  });

  it('calls onLeave from Leave', () => {
    const { onRetry, onLeave } = renderReconnecting();

    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));

    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });
});
