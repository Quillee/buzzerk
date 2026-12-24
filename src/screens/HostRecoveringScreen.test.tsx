import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { RoomCode } from '../domain/types';
import { HostRecoveringScreen } from './HostRecoveringScreen';

const code = 'ABCD' as RoomCode;

describe('HostRecoveringScreen', () => {
  it('says it is getting the room back and offers nothing to press while it retries', () => {
    render(
      <HostRecoveringScreen
        code={code}
        timedOut={false}
        onTryAgain={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Getting your room back' })).toBeVisible();
    expect(screen.getByText(/Waiting for room ABCD to come free/)).toBeVisible();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('offers Try again and Start a new room once the time is up', async () => {
    const user = userEvent.setup();
    const onTryAgain = vi.fn();
    const onStartNew = vi.fn();
    render(
      <HostRecoveringScreen code={code} timedOut onTryAgain={onTryAgain} onStartNew={onStartNew} />,
    );

    expect(screen.getByText('Room ABCD is still not free.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await user.click(screen.getByRole('button', { name: 'Start a new room' }));

    expect(onTryAgain).toHaveBeenCalledTimes(1);
    expect(onStartNew).toHaveBeenCalledTimes(1);
  });
});
